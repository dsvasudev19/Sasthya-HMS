import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { addStaff, admin, staffToken } from "./helpers";
import { hospital, type Hospital, type Res } from "./moneyKit";

/**
 * A crowded ten seconds around the same few patients: the desk, the ward, the emergency doctor, the theatre, two counters and the person joining double
 * records, all at once. Every request must be answered (done, or told why not), none may be ended by the database because two of them waited for each
 * other, and the beds and the bills must add up afterwards. The order in which rows are held is written down in src/locks.ts.
 */
let h: Hospital, nurse: string, ward: string, fee: string, theatre: string, med: string, test: string;
const locked = async () => Number((await admin.$queryRaw<{ n: bigint }[]>`SELECT deadlocks AS n FROM pg_stat_database WHERE datname = current_database()`)[0]!.n);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = (m = 0) => new Date(Date.now() + m * 60_000).toISOString();

before(async () => {
  h = await hospital("mixed");
  nurse = await staffToken(h.app, (await addStaff(h.T, "NURSE", "Nisha Nurse")).phone);
  ward = (await h.ok(h.call(h.adm, "POST", "/ipd/wards", { name: "General", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 40 }))).id;
  theatre = (await h.ok(h.call(h.adm, "POST", "/ot/theatres", { name: "Theatre 1" }))).id;
  fee = ((await h.call(h.adm, "GET", "/fee-items")).body as { id: string; pricePaise: number }[]).find((f) => f.pricePaise > 0)!.id;
  med = (await h.medicine("Mixed Tab", 1_000, 5_000)).id;
  test = (await h.ok(h.call(h.adm, "POST", "/lab/tests", { code: "MIX", name: "Mixed Test", pricePaise: 5_000 }))).id;
  await h.shift(0);
});
after(async () => { await h.done(); });

describe("many different things at once around the same patients", () => {
  it("are all answered, and beds and bills hold", async () => {
    const before = await locked(), free = await h.raw((tx) => tx.bed.findMany({ where: { wardId: ward }, orderBy: { code: "asc" } }));
    for (let round = 0; round < 6; round++) {
      const [p, twin] = [await h.patient(`Busy Person ${round}`), await h.patient(`Busy Person ${round} again`)], beds = free.slice(round * 4, round * 4 + 4).map((b) => b.id);
      const visit = async (id: string) => (await h.ok(h.call(h.rec, "POST", "/appointments", { patientId: id, scheduledAt: now(1), doctorId: h.T.doctor.id }))).id as string;
      const [a, b, c] = [await visit(p.id), await visit(p.id), await visit(twin.id)];
      await h.ok(h.call(h.rec, "PATCH", `/appointments/${b}`, { status: "CHECKED_IN" }), 200);
      await h.ok(h.call(h.doc, "PUT", `/appointments/${b}/consultation`, { diagnosis: "Fever", items: [] }), 200);
      const er = (await h.ok(h.call(h.rec, "POST", "/er/visits", { patientId: twin.id, complaint: "Fall", triage: 3 }))).id, nobody = (await h.ok(h.call(h.rec, "POST", "/er/visits", { patientLabel: "Unknown", complaint: "Fall", triage: 3 }))).id;
      await h.ok(h.call(h.doc, "POST", `/er/visits/${er}/act`, { action: "see" }), 200);
      const stay = (await h.ok(h.call(h.rec, "POST", "/ipd/admissions", { patientId: p.id, bedId: beds[0], doctorId: h.T.doctor.id, reason: "Watch" }))).id;
      const start = new Date(Date.now() + (round + 1) * 3 * 3_600_000), op = (await h.ok(h.call(h.adm, "POST", "/ot/surgeries", { theatreId: theatre, patientId: p.id, admissionId: stay, procedure: "Dressing", surgeonId: h.T.doctor.id, start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString() }))).id;
      await h.ok(h.call(h.adm, "POST", `/ot/surgeries/${op}/act`, { action: "start", checklistReason: "Emergency" }), 200);
      const bill = await h.bill(p.id, 500), dep = await h.deposit(p.id, 300);
      const one = [{ feeItemId: fee, quantity: 1 }];

      const requests: [string, () => Promise<Res>][] = [
        ["check in", () => h.call(h.rec, "PATCH", `/appointments/${a}`, { status: "CHECKED_IN" })],
        ["cancel", () => h.call(h.adm, "PATCH", `/appointments/${a}`, { status: "CANCELLED" })],
        ["sign", () => h.call(h.doc, "POST", `/appointments/${b}/consultation/complete`, {})],
        ["check in the other record", () => h.call(h.rec, "PATCH", `/appointments/${c}`, { status: "CHECKED_IN" })],
        ["join the records", () => h.call(h.owner, "POST", `/patients/${p.id}/merge`, { retiredId: twin.id, reason: "Same person, registered twice" })],
        ["send home from emergency", () => h.call(h.doc, "POST", `/er/visits/${er}/act`, { action: "discharge", charges: one })],
        ["charge in emergency", () => h.call(nurse, "POST", `/er/visits/${er}/charges`, { items: [{ description: "Dressing", unitPaise: 5_000 }] })],
        ["say who the unknown patient is", () => h.call(h.rec, "PATCH", `/er/visits/${nobody}`, { patientId: twin.id })],
        ["move to another bed", () => h.call(nurse, "POST", `/ipd/admissions/${stay}/transfer`, { bedId: beds[1], reason: "Nearer the desk" })],
        ["finish the operation", () => h.call(h.adm, "POST", `/ot/surgeries/${op}/act`, { action: "complete", outcome: "Done", charges: one })],
        ["charge the stay", () => h.call(h.adm, "POST", `/ipd/admissions/${stay}/charges`, { items: one })],
        ["discharge and bill", () => h.call(h.adm, "POST", `/ipd/admissions/${stay}/discharge`, { type: "RECOVERED", summary: { diagnosis: "Better" }, theatreUnbilledOk: true })],
        ["clean the bed", () => h.call(nurse, "PATCH", `/ipd/beds/${beds[1]}`, { status: "AVAILABLE" })],
        ["pay a bill", () => h.call(h.rec, "POST", `/invoices/${bill.id}/payments`, { method: "UPI", amountPaise: 20_000 })],
        ["give back a deposit", () => h.call(h.adm, "POST", `/advances/${dep.id}/refunds`, { method: "CASH", amountPaise: 10_000, reason: "Going home" })],
        ["write down an allergy", () => h.call(nurse, "PUT", `/patients/${p.id}/allergies`, { status: "RECORDED", allergies: [{ text: "Dust" }], basedOn: [] })],
        ["order a test", () => h.call(h.adm, "POST", "/lab/orders", { patientId: p.id, testIds: [test] })],
        ["sell at the counter", () => h.call(h.pharm, "POST", "/pos/sales", { patientId: p.id, items: [{ medicineId: med, qty: 1 }], payments: [{ method: "CASH", amountPaise: 1_000 }] })],
      ];
      // A different order every round, a few milliseconds apart, so that they meet in different places.
      const order = requests.map((r, i) => [((i + 1) * (round * 2 + 5)) % 19, r] as const).sort((x, y) => x[0] - y[0]).map(([, r]) => r);
      const answers = await Promise.all(order.map(async ([what, go], i) => { await wait(i * (round % 3) * 4); return [what, await go()] as const; }));
      for (const [what, r] of answers) { assert.ok(r.status < 500, `${what}: ${r.status} ${JSON.stringify(r.body)}`); assert.notEqual(r.body?.code, "COLLIDED", what); }
      const done = new Map(answers.map(([w, r]) => [w, r.status < 300]));
      for (const w of ["sign", "discharge and bill", "send home from emergency", "pay a bill"]) assert.ok(done.get(w), `${w}: ${JSON.stringify(answers.find(([x]) => x === w)![1].body)}`);
    }
    await wait(600); // the database counts these with a short delay
    assert.equal(await locked() - before, 0, "no two requests ever waited for each other");

    const r = await h.raw(async (tx) => ({ taken: await tx.bed.count({ where: { status: "OCCUPIED" } }), open: await tx.bedStay.count({ where: { toAt: null } }), inside: await tx.admission.count({ where: { status: "ADMITTED" } }), bills: await tx.invoice.findMany({ include: { payments: true } }), offs: await tx.appointment.findMany({ where: { status: "CANCELLED" }, include: { invoice: true } }) }));
    assert.deepEqual([r.taken, r.open, r.inside], [0, 0, 0], "everyone has gone home, and no bed is still held");
    for (const i of r.bills) assert.equal(i.payments.filter((x) => x.kind !== "REFUND").reduce((n, x) => n + x.amountPaise, 0), i.paidPaise, `${i.invoiceNo} adds up`);
    for (const x of r.offs) assert.equal(x.invoice?.status ?? "VOID", "VOID");
    await h.ledgerHolds();
  });

  it("joining two records waits for the check-in that is under way, and the other way round", async () => {
    const merge = (p: string, twin: string) => () => h.call(h.owner, "POST", `/patients/${p}/merge`, { retiredId: twin, reason: "Same person, registered twice" });
    for (const joinFirst of [false, true]) {
      const [p, twin] = [await h.patient(`Joined ${joinFirst}`), await h.patient(`Joined ${joinFirst} again`)];
      const a = (await h.ok(h.call(h.rec, "POST", "/appointments", { patientId: twin.id, scheduledAt: now(1), doctorId: h.T.doctor.id }))).id, before = await locked();
      const checkIn = () => h.call(h.rec, "PATCH", `/appointments/${a}`, { status: "CHECKED_IN" }), started: Promise<Res>[] = [];
      // The visit is held from outside until both are waiting, so that they always meet in the same place.
      await admin.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${h.T.tenantId}, true)`;
        await tx.$queryRaw`SELECT id FROM hms.appointments WHERE id = ${a}::uuid FOR UPDATE`;
        for (const go of joinFirst ? [merge(p.id, twin.id), checkIn] : [checkIn, merge(p.id, twin.id)]) { started.push(go()); await wait(350); }
      }, { timeout: 20_000 });
      const r = await Promise.all(started); assert.deepEqual(r.map((x) => x.status), [200, 200], JSON.stringify(r.map((x) => x.body)));
      await wait(600); assert.equal(await locked() - before, 0);
      const v = await h.raw((tx) => tx.appointment.findUniqueOrThrow({ where: { id: a }, include: { invoice: true } }));
      assert.deepEqual([v.patientId, v.status], [p.id, "CHECKED_IN"]); if (v.invoice) assert.equal(v.invoice.patientId, p.id);
    }
  });
});
