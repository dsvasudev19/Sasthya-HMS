import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { addStaff, staffToken } from "./helpers";
import { hospital, type Hospital } from "./moneyKit";

// Two people, one bed, one visit, one strip, one drawer. Each round starts both at the same moment; whoever comes second is told, and nothing is left half done.
let h: Hospital, nurse: string, pharm2: string, ward: string;
const beds = async () => (await h.call(h.adm, "GET", "/ipd/overview")).body.wards.find((w: { id: string }) => w.id === ward).beds as { id: string; code: string; status: string }[];
const free = async () => (await beds()).filter((b) => b.status === "AVAILABLE");
const admit = (patientId: string, bedId: string) => h.call(h.rec, "POST", "/ipd/admissions", { patientId, bedId, doctorId: h.T.doctor.id, reason: "Observation" });
const go = { type: "RECOVERED", summary: { diagnosis: "Settled" }, billLater: true };
const statuses = (rs: { status: number }[]) => rs.map((r) => r.status).sort();
const times = async (n: number, fn: (i: number) => Promise<void>) => { for (let i = 0; i < n; i++) await fn(i); };
/** Every occupied bed holds exactly one admitted patient, and every admitted patient lies in one occupied bed with one open stay. */
const bedsHold = async () => {
  const r = await h.raw(async (tx) => ({ beds: await tx.bed.findMany({ where: { status: "OCCUPIED" }, select: { id: true } }), inside: await tx.admission.findMany({ where: { status: "ADMITTED" }, include: { stays: { where: { toAt: null } } } }), open: await tx.bedStay.count({ where: { toAt: null } }) }));
  assert.deepEqual(r.inside.map((a) => a.bedId).sort(), r.beds.map((b) => b.id).sort(), "the beds marked occupied are the beds patients are in");
  for (const a of r.inside) assert.deepEqual(a.stays.map((s) => s.bedId), [a.bedId], "one open stay, in that bed");
  assert.equal(r.open, r.inside.length, "nobody who left is still charged for a bed");
};

before(async () => {
  h = await hospital("twopeople");
  nurse = await staffToken(h.app, (await addStaff(h.T, "NURSE", "Nisha Nurse")).phone);
  pharm2 = await staffToken(h.app, (await addStaff(h.T, "PHARMACIST", "Second Counter")).phone);
  ward = (await h.ok(h.call(h.adm, "POST", "/ipd/wards", { name: "General", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 60 }))).id;
  await h.shift(10_000); await h.shift(10_000, pharm2);
});
after(async () => { await h.done(); });

describe("one bed", () => {
  it("for two patients: one lies in it, the other is told", async () => {
    await times(4, async (i) => {
      const [b] = await free(), [p, q] = [await h.patient(`Bed One ${i}`), await h.patient(`Bed Two ${i}`)];
      assert.deepEqual(statuses(await Promise.all([admit(p.id, b!.id), admit(q.id, b!.id)])), [201, 409]);
    });
    await bedsHold();
  });
  it("marked free by the cleaner at the moment somebody is admitted to it stays occupied", async () => {
    await times(8, async (i) => {
      const [b] = await free(), p = await h.patient(`Clean Bed ${i}`);
      const [a] = await Promise.all([admit(p.id, b!.id), h.call(nurse, "PATCH", `/ipd/beds/${b!.id}`, { status: "AVAILABLE" }), h.call(nurse, "PATCH", `/ipd/beds/${b!.id}`, { status: "AVAILABLE" })]);
      assert.equal(a!.status, 201);
    });
    await bedsHold();
  });
  it("a patient moved by two people at once lies in one bed", async () => {
    await times(5, async (i) => {
      const [b, c, d] = await free(), p = await h.patient(`Moved ${i}`), a = await h.ok(admit(p.id, b!.id));
      const move = (bedId: string) => h.call(nurse, "POST", `/ipd/admissions/${a.id}/transfer`, { bedId, reason: "Nearer the desk" });
      const r = await Promise.all([move(c!.id), move(d!.id)]);
      assert.ok(r.every((x) => x.status === 200 || x.status === 409));
    });
    await bedsHold();
  });
  it("a patient moved while being discharged is gone, and leaves no bed taken", async () => {
    await times(5, async (i) => {
      const [b, c] = await free(), p = await h.patient(`Going ${i}`), a = await h.ok(admit(p.id, b!.id));
      const [out, moved] = await Promise.all([h.call(h.doc, "POST", `/ipd/admissions/${a.id}/discharge`, go), h.call(nurse, "POST", `/ipd/admissions/${a.id}/transfer`, { bedId: c!.id, reason: "Nearer the desk" })]);
      assert.equal(out!.status, 200); assert.ok([200, 409].includes(moved!.status));
    });
    await bedsHold();
  });
  it("two moves into each other's beds are refused, not stuck", async () => {
    const [b, c] = await free(), [p, q] = [await h.patient("Swap One"), await h.patient("Swap Two")], [x, y] = [await h.ok(admit(p.id, b!.id)), await h.ok(admit(q.id, c!.id))];
    assert.deepEqual(statuses(await Promise.all([h.call(nurse, "POST", `/ipd/admissions/${x.id}/transfer`, { bedId: c!.id, reason: "Swap beds" }), h.call(nurse, "POST", `/ipd/admissions/${y.id}/transfer`, { bedId: b!.id, reason: "Swap beds" })])), [409, 409]);
    await bedsHold();
  });
});

describe("one visit", () => {
  const visit = async (n: string) => { const p = await h.patient(n); return { p, a: await h.ok(h.call(h.rec, "POST", "/appointments", { patientId: p.id, scheduledAt: new Date().toISOString(), doctorId: h.T.doctor.id })) }; };
  const set = (id: string, status: string, token = h.rec) => h.call(token, "PATCH", `/appointments/${id}`, { status });
  const facts = (id: string) => h.raw(async (tx) => ({ status: (await tx.appointment.findUniqueOrThrow({ where: { id } })).status, bills: await tx.invoice.findMany({ where: { appointmentId: id }, select: { status: true } }) }));

  it("checked in at two desks has one bill, and the second desk is told", async () => {
    await times(4, async (i) => {
      const { a, p } = await visit(`Two Desks ${i}`), number = (await h.call(h.rec, "GET", `/patients/${p.id}`)).body.patientNo;
      const r = await Promise.all([set(a.id, "CHECKED_IN"), set(a.id, "CHECKED_IN", h.adm), h.call(h.rec, "POST", "/scan", { code: number, action: "CHECKIN" })]);
      assert.deepEqual(statuses(r.slice(0, 2)).filter((s) => s !== 409).length <= 1, true, JSON.stringify(r.map((x) => x.body)));
      assert.ok(r.every((x) => x.status < 500), JSON.stringify(r.map((x) => x.body)));
      const f = await facts(a.id); assert.equal(f.status, "CHECKED_IN"); assert.equal(f.bills.length, 1);
    });
  });
  it("cancelled while being checked in never keeps an open bill", async () => {
    await times(8, async (i) => {
      const { a } = await visit(`In Or Out ${i}`);
      const r = await Promise.all([set(a.id, "CHECKED_IN"), set(a.id, "CANCELLED", h.adm)]);
      assert.ok(r.every((x) => x.status === 200 || x.status === 409), JSON.stringify(r.map((x) => x.body)));
      const f = await facts(a.id), open = f.bills.filter((b) => b.status !== "VOID").length;
      assert.equal(open, f.status === "CANCELLED" ? 0 : 1, `${f.status} with ${JSON.stringify(f.bills)}`);
    });
  });
  it("cancelled at the desk while the doctor signs it is one or the other", async () => {
    await times(6, async (i) => {
      const { a } = await visit(`Sign Or Cancel ${i}`); await h.ok(set(a.id, "CHECKED_IN"), 200);
      await h.ok(h.call(h.doc, "PUT", `/appointments/${a.id}/consultation`, { diagnosis: "Viral fever", items: [] }), 200);
      const [signed, cancelled] = await Promise.all([h.call(h.doc, "POST", `/appointments/${a.id}/consultation/complete`, {}), set(a.id, "CANCELLED")]);
      assert.equal([signed, cancelled].filter((x) => x!.status === 200).length, 1, JSON.stringify([signed!.body, cancelled!.body]));
      const f = await facts(a.id); assert.equal(f.status, signed!.status === 200 ? "COMPLETED" : "CANCELLED");
      assert.equal(f.bills[0]!.status === "VOID", f.status === "CANCELLED");
    });
  });
  it("the same time with the same doctor goes to one of two callers", async () => {
    // Every day, all day: whenever this runs there is a free quarter of an hour tomorrow.
    const branchId = (await h.raw((tx) => tx.branch.findFirstOrThrow({}))).id;
    await h.ok(h.call(h.adm, "PUT", `/doctor-profiles/${h.T.doctor.id}`, { displayName: "Dr Test", specialty: "Medicine", slotMinutes: 15 }), 200);
    await h.ok(h.call(h.adm, "PUT", `/doctor-profiles/${h.T.doctor.id}/schedule`, { branchId, slots: Array.from({ length: 7 }, (_, weekday) => ({ weekday, startMinute: 540, endMinute: 720 })) }), 200);
    const day = new Date(Date.now() + 86_400_000 + 5.5 * 3_600_000).toISOString().slice(0, 10), [p, q] = [await h.patient("Slot One"), await h.patient("Slot Two")];
    for (const time of ["09:15", "09:30", "09:45"]) {
      const book = (patientId: string, token: string) => h.call(token, "POST", "/appointments", { patientId, doctorId: h.T.doctor.id, scheduledAt: `${day}T${time}:00+05:30` });
      assert.deepEqual(statuses(await Promise.all([book(p.id, h.rec), book(q.id, h.adm)])), [201, 409]);
    }
  });
});

describe("one emergency patient", () => {
  it("registered by two people is there once", async () => {
    await times(4, async (i) => {
      const p = await h.patient(`Rushed In ${i}`), arrive = (token: string) => h.call(token, "POST", "/er/visits", { patientId: p.id, complaint: "Chest pain", triage: 2 });
      assert.deepEqual(statuses(await Promise.all([arrive(h.rec), arrive(nurse)])), [201, 409]);
    });
  });
  it("sent home by one doctor and referred by another at the same moment has one outcome and one bill", async () => {
    const fees = (await h.call(h.adm, "GET", "/fee-items")).body as { id: string; pricePaise: number }[], fee = fees.find((f) => f.pricePaise > 0)!;
    await times(5, async (i) => {
      const p = await h.patient(`Two Outcomes ${i}`), v = await h.ok(h.call(h.rec, "POST", "/er/visits", { patientId: p.id, complaint: "Cut hand", triage: 4 }));
      await h.ok(h.call(h.doc, "POST", `/er/visits/${v.id}/act`, { action: "see" }), 200);
      const act = (action: string) => h.call(h.doc, "POST", `/er/visits/${v.id}/act`, { action, charges: [{ feeItemId: fee.id, quantity: 1 }] });
      const r = await Promise.all([act("discharge"), act("refer")]);
      assert.deepEqual(statuses(r), [200, 409], JSON.stringify(r.map((x) => x.body)));
      assert.equal(await h.raw((tx) => tx.invoice.count({ where: { patientId: p.id } })), 1);
    });
  });
});

describe("one strip, one drawer", () => {
  it("the last strip goes to one counter, and the ledger holds", async () => {
    const p = await h.patient("Last Strip"), m = await h.medicine("Last Strip Tab", 1_000, 10);
    const sell = (token: string) => h.call(token, "POST", "/pos/sales", { patientId: p.id, items: [{ medicineId: m.id, qty: 10 }], payments: [{ method: "CASH", amountPaise: 10_000 }] });
    assert.deepEqual(statuses(await Promise.all([sell(h.pharm), sell(pharm2), sell(h.pharm)])), [201, 409, 409]);
    await h.ledgerHolds();
  });
  it("two different medicines sold by two counters in the opposite order do not block each other", async () => {
    const p = await h.patient("Crossed"), [m, n] = [await h.medicine("Alpha Tab", 100, 200), await h.medicine("Beta Tab", 100, 200)];
    await h.raw((tx) => tx.medicine.update({ where: { id: n.id }, data: { genericName: "Cetirizine" } })); // two of one ingredient would need a reason
    const sell = (token: string, ids: string[]) => h.call(token, "POST", "/pos/sales", { patientId: p.id, items: ids.map((medicineId) => ({ medicineId, qty: 1 })), payments: [] });
    const r = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? sell(h.pharm, [m.id, n.id]) : sell(pharm2, [n.id, m.id]))));
    assert.deepEqual([...new Set(statuses(r))], [201], JSON.stringify(r.find((x) => x.status !== 201)?.body));
    await h.ledgerHolds();
  });
  it("tablets handed back at two counters are taken back once", async () => {
    const p = await h.patient("Back Twice"), m = await h.medicine("Back Tab", 1_000, 10);
    const s = await h.ok(h.call(h.pharm, "POST", "/pos/sales", { patientId: p.id, items: [{ medicineId: m.id, qty: 6 }], payments: [{ method: "CASH", amountPaise: 6_000 }] }));
    const [line] = (await h.call(h.pharm, "GET", `/pos/sales/${s.saleId}`)).body.lines as { id: string }[];
    const back = (token: string) => h.call(token, "POST", "/pos/returns", { dispenseId: s.saleId, items: [{ dispenseLineId: line!.id, qty: 6 }], reason: "Doctor changed it", refundMethod: "CASH" });
    const r = await Promise.all([back(h.pharm), back(pharm2)]);
    assert.equal(r.filter((x) => x.status === 201).length, 1, JSON.stringify(r.map((x) => x.body)));
    assert.ok(r.every((x) => x.status < 500));
    await h.ledgerHolds();
    assert.equal((await h.call(h.pharm, "GET", `/medicines/${m.id}/batches`)).body.batches[0].qtyOnHand, 10);
  });
  it("a drawer counted while a sale lands in it either expects the money or the sale is refused", async () => {
    const seller = await addStaff(h.T, "PHARMACIST", "Closing Time"), token = await staffToken(h.app, seller.phone), p = await h.patient("Closing Sale"), m = await h.medicine("Close Tab", 1_000, 50);
    await times(4, async () => {
      const shift = await h.shift(0, token);
      const [closed, sale] = await Promise.all([h.call(token, "POST", `/pos/shifts/${shift.id}/close`, { countedCashPaise: 1_000 }), h.call(token, "POST", "/pos/sales", { patientId: p.id, items: [{ medicineId: m.id, qty: 1 }], payments: [{ method: "CASH", amountPaise: 1_000 }] })]);
      assert.equal(closed!.status, 200); assert.ok([201, 409].includes(sale!.status), JSON.stringify(sale!.body));
      assert.equal(closed!.body.expectedCashPaise, sale!.status === 201 ? 1_000 : 0);
    });
  });
  it("the day closed by two people is closed once", async () => {
    const date = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const close = (token: string) => h.call(token, "POST", "/billing/closings", { date, countedCashPaise: 0, openShiftsOk: true, notes: "Two managers at the counter" });
    assert.deepEqual(statuses(await Promise.all([close(h.adm), close(h.owner)])), [201, 409]);
  });
});
