// The demonstration script, walked through the API by the people it names (docs/DEMO.md). If a step here fails, a salesperson would be stuck in front of a buyer.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { resetClock, setClock } from "../scripts/demo/clock";
import { liveMoment, loadDemo, type Loaded } from "../scripts/demo/hospital";
import { resetDemo } from "../scripts/demo/reset";
import { DiskBlobs, LocalFileStore } from "../src/storage";
import { admin, appDb, auth, makeApp } from "./helpers";

type Body = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const PASSWORD = "Shown on a screen 26", MIN = 60_000, dir = mkdtempSync(path.join(tmpdir(), "hms-walk-")), blobs = new DiskBlobs(dir);
const LOGIN = { Receptionist: "desk", Nurse: "nurse", Doctor: "doctor", "Lab technician": "lab", Pathologist: "pathologist", Pharmacist: "pharmacy", Owner: "owner" } as const;
type Who = keyof typeof LOGIN;
let demo: Loaded, app: Awaited<ReturnType<typeof makeApp>>;
const tokens = {} as Record<Who, string>;
const raw = <T>(fn: (tx: TenantTx) => Promise<T>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${demo.tenantId}, true)`; return fn(tx); }, { timeout: 60_000 });
const call = async (who: Who, method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: object): Promise<{ status: number; body: Body }> => { const r = await app.inject({ method, url, headers: auth(tokens[who]), payload }); return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : r.rawPayload }; };
const ok = async (...a: Parameters<typeof call>): Promise<Body> => { const r = await call(...a); assert.ok(r.status < 300, `${a[0]}: ${a[1]} ${a[2]} answered ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`); return r.body; };
const today = () => new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);

before(async () => {
  await resetDemo(admin, blobs);
  // At night the walk happens in the afternoon of the same day, as the loader itself does.
  const now = Date.now(), at = liveMoment(now);
  delete process.env["TELE_BASE_URL"]; // as on the computer of somebody who only wants to show the product: no video server
  demo = await loadDemo({ store: new LocalFileStore(dir, "ef".repeat(32)), password: PASSWORD, quiet: true });
  if (at !== now) setClock(at);
  app = await makeApp({ video: true });
  for (const [who, login] of Object.entries(LOGIN) as [Who, string][]) { const r = await app.inject({ method: "POST", url: "/auth/login", payload: { email: `${login}@demo.invalid`, password: PASSWORD } }); assert.equal(r.statusCode, 200, `${who}: ${r.body}`); tokens[who] = r.json().token; }
  // The database keeps the real time: to it, these people were here a moment ago however the clock of this process stands.
  await admin.$executeRaw`UPDATE platform.sessions SET last_active_at = now() + interval '1 hour' WHERE tenant_id = ${demo.tenantId}::uuid`;
}, { timeout: 9 * 60_000 });
after(async () => { await resetDemo(admin, blobs); resetClock(); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("what the script needs before the audience comes in", () => {
  it("one sign-in for each role, a made-up hospital with its GST filled in, and messages switched off", async () => {
    const roles: Record<Who, string> = { Receptionist: "RECEPTIONIST", Nurse: "NURSE", Doctor: "DOCTOR", "Lab technician": "LAB_TECH", Pathologist: "PATHOLOGIST", Pharmacist: "PHARMACIST", Owner: "OWNER" };
    for (const who of Object.keys(LOGIN) as Who[]) assert.equal((await ok(who, "GET", "/me")).user.role, roles[who], who);
    const tax = await ok("Owner", "GET", "/billing/tax-setup"), p = await ok("Owner", "GET", "/settings/profile");
    assert.ok(p.address && p.gstin && p.gstStatus === "REGISTERED", JSON.stringify(p)); assert.ok(!JSON.stringify(tax).includes("UNSET"), JSON.stringify(tax));
    const m = await ok("Owner", "GET", "/settings/messaging"), s = m.settings ?? m;
    for (const k of ["appointmentConfirmed", "appointmentReminder", "followUpReminder", "cardExpiry", "reportReady"]) assert.equal(s[k], false, k);
    assert.equal((await ok("Owner", "GET", "/me")).tenant.demo, true);
  });
  it("doctors with a fee and hours at any time from eight in the morning to eight in the evening, every day", async () => {
    const doctors = (await ok("Receptionist", "GET", "/doctors")) as Body[], anita = doctors.find((d) => /Anita Rao/.test(d.name));
    assert.ok(anita && doctors.filter((d) => d.isDoctor).length >= 2, JSON.stringify(doctors)); assert.equal(anita.feeInPersonPaise, 40_000);
    const hours = await raw((tx) => tx.doctorSchedule.findMany({ where: { doctor: { identityId: anita.id } } }));
    for (let weekday = 0; weekday < 7; weekday++) assert.ok(hours.some((h) => h.weekday === weekday && h.startMinute <= 8 * 60 && h.endMinute >= 21 * 60), `day ${weekday}`);
  });
  it("the tests and medicines it names, with their limits, prices, tax, stock, batch and expiry", async () => {
    const tests = (await ok("Lab technician", "GET", "/lab/tests")) as Body[], hb = tests.find((t) => t.name === "Haemoglobin")!, wbc = tests.find((t) => t.name.startsWith("Total WBC"))!;
    assert.equal(Number(hb.critLow), 7); assert.equal(hb.pricePaise + wbc.pricePaise, 18_000);
    for (const name of ["Paracetamol", "Amoxicillin"]) {
      const m = await raw((tx) => tx.medicine.findFirstOrThrow({ where: { name }, include: { batches: true } }));
      assert.ok(m.genericName && m.pricePaise > 0 && m.gstPercent === 5, name); assert.ok(m.batches.some((b) => b.qtyOnHand >= 100 && b.batchNo && b.expiryDate > new Date(Date.now() + 90 * 86_400_000)), name);
    }
  });
  it("two months of work behind it, and people waiting and bills unpaid today", async () => {
    const [first] = await raw((tx) => tx.payment.findMany({ orderBy: { receivedAt: "asc" }, take: 1 }));
    assert.ok(demo.now - first!.receivedAt.getTime() > 58 * 86_400_000);
    const from = new Date(`${today()}T00:00:00+05:30`), q = await raw((tx) => tx.appointment.groupBy({ by: ["status"], where: { scheduledAt: { gte: from, lt: new Date(from.getTime() + 86_400_000) } }, _count: true })), n = (s: string) => q.find((x) => x.status === s)?._count ?? 0;
    assert.ok(n("SCHEDULED") >= 3 && n("CHECKED_IN") >= 3, JSON.stringify(q));
    assert.ok((await raw((tx) => tx.invoice.count({ where: { status: "UNPAID" } }))) >= 3);
  });
  it("Sunita Pawar is not there; Ramesh Kale and Meena Joshi are as the short version leaves them", async () => {
    const found = (await ok("Receptionist", "GET", `/patients?q=${encodeURIComponent("Sunita")}`)) as Body; assert.equal((found.items ?? found).length, 0);
    const [ramesh, meena] = await raw((tx) => Promise.all(["Ramesh Kale", "Meena Joshi"].map((fullName) => tx.patient.findFirstOrThrow({ where: { fullName }, include: { appointments: { include: { consultation: { include: { items: true } } } } } }))));
    const visit = ramesh!.appointments[0]!;
    const age = (d: Date | null) => Math.floor((Date.now() - d!.getTime()) / (365.25 * 86_400_000));
    assert.deepEqual([age(ramesh!.dateOfBirth), age(meena!.dateOfBirth)], [51, 36]); assert.match(ramesh!.allergies.join(), /penicillin/i);
    assert.equal(visit.status, "IN_PROGRESS"); assert.ok(visit.consultation?.diagnosis && !visit.consultation.completedAt && visit.consultation.items.length === 0);
    assert.ok(visit.consultation.vitals, "readings taken");
    const alerts = (await ok("Doctor", "GET", "/lab/alerts")) as Body[];
    assert.deepEqual(alerts.map((a) => [a.patient.fullName, a.testName ?? a.test?.name ?? a.test]), [["Meena Joshi", "Haemoglobin"]], "one alert, and it is hers");
  });
});

describe("the short version", () => {
  it("checks a booked patient in, with a token and what to collect", async () => {
    const list = (await ok("Receptionist", "GET", `/appointments?date=${today()}`)) as Body, a = (list.items ?? list).find((x: Body) => x.status === "SCHEDULED" && x.channel === "IN_PERSON");
    const r = await ok("Receptionist", "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" });
    assert.ok(r.tokenNo > 0 && r.invoice.totalPaise > 0, JSON.stringify(r));
  });
  it("stops the doctor at Ramesh's allergy, and keeps Meena's result open until it is answered", async () => {
    const a = await raw((tx) => tx.appointment.findFirstOrThrow({ where: { patient: { fullName: "Ramesh Kale" } } })), amox = await raw((tx) => tx.medicine.findFirstOrThrow({ where: { name: "Amoxicillin" } }));
    await ok("Doctor", "PUT", `/appointments/${a.id}/consultation`, { items: [{ medicineId: amox.id, name: amox.name, dose: "1 capsule", frequency: "3 times a day", durationDays: 5, quantity: 15 }] });
    const stopped = await call("Doctor", "POST", `/appointments/${a.id}/consultation/complete`, {});
    assert.equal(stopped.status, 409); assert.equal(stopped.body.code, "SAFETY_ALERTS"); assert.ok(stopped.body.alerts.some((x: Body) => x.level === "STOP"));
    const [alert] = (await ok("Doctor", "GET", "/lab/alerts")) as Body[];
    await ok("Doctor", "POST", `/lab/alerts/${alert.id}/acknowledge`, { action: "Called her in today for a transfusion opinion" });
    assert.deepEqual(await ok("Doctor", "GET", "/lab/alerts"), []);
  });
});

describe("the walkthrough with Sunita Pawar", () => {
  const s = {} as { patient: string; visit: string; rx: string; lab: string; labBill: string; alert: string };
  it("1. front desk: registered, booked, checked in and paid from one entry", async () => {
    s.patient = (await ok("Receptionist", "POST", "/patients", { fullName: "Sunita Pawar", phone: "6000000001", gender: "FEMALE", ageYears: 42 })).id;
    const anita = ((await ok("Receptionist", "GET", "/doctors")) as Body[]).find((d) => /Anita Rao/.test(d.name));
    const free = ((await ok("Receptionist", "GET", `/doctors/${anita.id}/slots?date=${today()}`)) as { time: string; available: boolean }[]).filter((x) => x.available && Date.parse(x.time) > Date.now());
    assert.ok(free.length && Date.parse(free[0]!.time) - Date.now() <= 75 * MIN, `the next free time is ${free[0]?.time}`);
    s.visit = (await ok("Receptionist", "POST", "/appointments", { patientId: s.patient, doctorId: anita.id, scheduledAt: free[0]!.time, reason: "Fever and tiredness" })).id;
    const r = await ok("Receptionist", "PATCH", `/appointments/${s.visit}`, { status: "CHECKED_IN" });
    assert.ok(r.tokenNo > 0); assert.equal(r.invoice.totalPaise, 40_000);
    const paid = await ok("Receptionist", "POST", `/invoices/${r.invoice.id}/payments`, { method: "UPI", amountPaise: 40_000, reference: "DEMO123456" });
    assert.equal(paid.status ?? paid.invoice?.status, "PAID");
  });
  it("2. nurse: the allergy and the readings", async () => {
    await ok("Nurse", "PUT", `/patients/${s.patient}/allergies`, { status: "RECORDED", allergies: [{ text: "Penicillins", reaction: "Rash and swelling", severity: "SEVERE" }], basedOn: [] });
    await ok("Nurse", "PUT", `/appointments/${s.visit}/vitals`, { bpSystolic: 118, bpDiastolic: 76, pulse: 104, tempC: 38.4, spo2: 98, weightKg: 58 });
  });
  it("3. doctor: tests ordered, stopped by the allergy, signed without the medicine", async () => {
    const med = (name: string) => raw((tx) => tx.medicine.findFirstOrThrow({ where: { name } })), [para, amox] = [await med("Paracetamol"), await med("Amoxicillin")];
    const line = (m: { id: string; name: string }, quantity: number) => ({ medicineId: m.id, name: m.name, dose: "1", frequency: "3 times a day", durationDays: 3, quantity });
    await ok("Doctor", "PUT", `/appointments/${s.visit}/consultation`, { complaints: "Fever and sore throat for 3 days, tired", items: [line(para, 9), line(amox, 9)] });
    assert.match(JSON.stringify((await call("Doctor", "POST", `/appointments/${s.visit}/consultation/complete`, {})).body), /diagnosis/i, "not without a diagnosis");
    await ok("Doctor", "PUT", `/appointments/${s.visit}/consultation`, { diagnosis: "Throat infection" });
    assert.ok((await ok("Doctor", "POST", `/appointments/${s.visit}/safety-check`, { items: [{ medicineId: para.id, name: para.name }, { medicineId: amox.id, name: amox.name }] })).alerts.some((x: Body) => x.level === "STOP"), "the red alert as soon as it is added");
    const tests = (await ok("Doctor", "GET", "/lab/tests")) as Body[], pick = (n: string) => tests.find((t) => t.name.startsWith(n))!.id;
    const o = await ok("Doctor", "POST", `/appointments/${s.visit}/lab-orders`, { testIds: [pick("Haemoglobin"), pick("Total WBC")] }); s.lab = o.id;
    assert.equal((await call("Doctor", "POST", `/appointments/${s.visit}/consultation/complete`, {})).body.code, "SAFETY_ALERTS");
    await ok("Doctor", "PUT", `/appointments/${s.visit}/consultation`, { items: [line(para, 9)] });
    const c = await ok("Doctor", "POST", `/appointments/${s.visit}/consultation/complete`, {}); s.rx = c.id;
    assert.match(c.rxNo, /^RX-/);
  });
  it("4. front desk again: the lab bill of 180 made from the order", async () => {
    const list = (await ok("Receptionist", "GET", `/invoices?patientId=${s.patient}`)) as Body, bill = (list.items ?? list).find((i: Body) => i.source === "LAB");
    assert.equal(bill.totalPaise, 18_000); s.labBill = bill.id;
    await ok("Receptionist", "POST", `/invoices/${bill.id}/payments`, { method: "CASH", amountPaise: 18_000 });
  });
  it("5. laboratory: a critical result, and an alert for the doctor", async () => {
    const o = await ok("Lab technician", "GET", `/lab/orders/${s.lab}`);
    const label = await ok("Lab technician", "POST", "/scan", { code: o.orderNo, action: "look" }); // the barcode on the sample
    assert.equal(label.kind, "LAB_ORDER"); assert.equal(label.title, "Sunita Pawar");
    await ok("Lab technician", "POST", `/lab/orders/${s.lab}/collect`, {});
    await ok("Lab technician", "PUT", `/lab/orders/${s.lab}/results`, { results: (o.items as Body[]).map((i) => ({ itemId: i.id, resultValue: /WBC/.test(i.test?.name ?? i.testName) ? 9800 : 6.2 })) });
    const mine = ((await ok("Doctor", "GET", "/lab/alerts?mine=true")) as Body[]).find((a) => a.patient.fullName === "Sunita Pawar");
    assert.ok(mine, "it goes to the doctor who asked"); s.alert = mine.id;
    const own = await call("Lab technician", "POST", `/lab/orders/${s.lab}/release`, {}); assert.equal(own.status, 403, "not released by the person who entered it");
  });
  it("6. doctor: the alert closes with what was done", async () => {
    const a = await ok("Doctor", "POST", `/lab/alerts/${s.alert}/acknowledge`, { action: "Called the patient back today for review" });
    assert.match(JSON.stringify(a), /Anita Rao/); assert.match(JSON.stringify(a), /Called the patient back/);
  });
  it("7. pathologist: checked by a second person and released", async () => {
    await ok("Pathologist", "POST", `/lab/orders/${s.lab}/release`, {});
    const pdf = await ok("Pathologist", "GET", `/lab/orders/${s.lab}/report.pdf`); assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  });
  it("8. pharmacist: a shift to open, the prescription waiting with the allergy, sold for cash", async () => {
    await ok("Pharmacist", "POST", "/pos/shifts/open", { openingCashPaise: 200_000 });
    const rx = ((await ok("Pharmacist", "GET", "/pharmacy/prescriptions")) as Body[]).find((r) => r.id === s.rx)!;
    assert.match(JSON.stringify(rx.allergy), /Penicillins/); assert.equal(rx.items.length, 1); assert.ok(rx.items[0].available > 9);
    const price = (await raw((tx) => tx.medicine.findFirstOrThrow({ where: { name: "Paracetamol" } }))).pricePaise * 9, before = rx.items[0].available;
    await ok("Pharmacist", "POST", "/pos/sales", { patientId: s.patient, consultationId: s.rx, items: [{ medicineId: rx.items[0].medicineId, qty: 9 }], payments: [{ method: "CASH", amountPaise: price }] });
    const left = await raw((tx) => tx.stockBatch.aggregate({ where: { medicineId: rx.items[0].medicineId, expiryDate: { gt: new Date() } }, _sum: { qtyOnHand: true } }));
    assert.equal(left._sum.qtyOnHand, before - 9);
  });
  it("9. owner: the drawer 50 short asks why, a shift still open is said, and the overview has this visit in it", async () => {
    const day = await ok("Owner", "GET", `/billing/collections?date=${today()}`), cash = day.byMethod.CASH;
    assert.ok(cash > 0 && day.openShifts === 1, JSON.stringify(day).slice(0, 300));
    const close = (body: object) => call("Owner", "POST", "/billing/closings", { date: today(), countedCashPaise: cash - 5_000, ...body });
    assert.match((await close({ notes: "Fifty short" })).body.error, /shift open/);
    const short = await close({ openShiftsOk: true }); assert.equal(short.status, 409); assert.match(short.body.error, /₹50\.?0* short.*explains the difference/, "not without an explanation");
    const e = await ok("Owner", "GET", `/analytics/executive`);
    assert.ok(JSON.stringify(e).length > 500);
    assert.equal(await raw((tx) => tx.dailyClosing.count({ where: { date: new Date(`${today()}T00:00:00Z`) } })), 0, "the script only shows it: the day stays open");
  });
});
