import { videoService } from "../../src/tele";
import { gstinCheckCharacter } from "@hms/billing-core";
import { ConsoleProvider, deliverDue } from "@hms/notifications";
import { resetClock, setClock } from "./clock";
import { MEDICINES, MEENA, NORMAL, OFF, PEOPLE, PICTURES, phoneOf, RAMESH, STAFF, type Person, type Picture, type Role } from "./data";
import { clockTime, DAY, dice, MIN, openWorld, ymd, type Member, type World } from "./world";
import { story } from "./story";
import type { FileStore } from "../../src/storage";

// No PAN has the number 0000, so this GSTIN is well formed and belongs to nobody.
const NO_GSTIN = "27AAAAA0000A1Z";
export const DEMO_NAME = "Demo Hospital (made-up data)";
export interface Patient extends Person { id: string; since: number; last: number; picture: Picture; penicillin?: boolean; allergy?: string }
export interface Loaded { tenantId: string; branchId: string; name: string; now: number; staff: Member[]; counts: Record<string, number> }

/** The moment the demonstration is "now": the real time during a working day, otherwise the middle of the morning or the end of the afternoon. */
export const liveMoment = (real: number) => Math.min(Math.max(real, clockTime(real, 0, 10, 30)), clockTime(real, 0, 17, 0));

/**
 * Sixty days in a small hospital, the last thirty of them busy, ending in the middle of a working day. Everything is done through the API by the
 * person whose work it is, with the clock set to the moment it happened. `quiet` has fewer ordinary visits, for the test; the stories are the same.
 */
export async function loadDemo(o: { at?: number; store?: FileStore; password?: string; quiet?: boolean; log?: (line: string) => void } = {}): Promise<Loaded> {
  const now = liveMoment(o.at ?? Date.now()), log = o.log ?? (() => undefined), r = dice(20261224);
  const w = await openWorld({ start: clockTime(now, -190, 9), name: DEMO_NAME, store: o.store, password: o.password });
  try { return await build(w, now, r, log, o.quiet ?? false); } finally { await w.close(); resetClock(); }
}

type Plan = (at: number, run: () => Promise<unknown>) => void;
type Due = { id: string; duePaise: number; status: string };
export interface VisitOptions { doctor?: Role; picture?: Picture; tele?: boolean; items?: Picture["items"]; tests?: string[]; fixed?: Record<string, number>; text?: Partial<Pick<Picture, "reason" | "complaints" | "diagnosis" | "advice">>; vitals?: object; unpaid?: boolean; walkOut?: "NO_SHOW" | "CANCELLED"; stopAt?: "SCHEDULED" | "CHECKED_IN" | "VITALS" | "DRAFT"; arrives?: number; bookAt?: number; labStop?: LabStop; labSpeed?: number }
export type LabStop = "ORDERED" | "COLLECTED" | "RESULTED";
/** What the story needs from the builder. */
export interface Stage {
  w: World; now: number; r: ReturnType<typeof dice>; T: (d: number, hh: number, mm?: number) => number; on: (d: number) => string; plan: Plan; visit: (who: () => Patient, slot: number, v?: VisitOptions) => void;
  lab: (order: { id: string }, at: number, v?: { picture?: string; fixed?: Record<string, number>; stop?: LabStop; speed?: number }) => void; pay: (i: { id: string; duePaise: number }, method?: string) => Promise<unknown>; due: (invoiceId: string) => Promise<Due>; careful: (who: Role, url: string, body: object, field: "overrides" | "acknowledgements") => Promise<unknown>;
  byNo: (n: number) => Patient; backInTheQueue: (n: number) => void; take: (d: number, k: Role, hh: number, mm?: number) => number; weekdayNear: (d: number) => number; general: string[]; rooms: string[]; ot1: string; ot2: string; checkup: string; hernia: string; insurer: string; tpa: string; mill: string; supplier: string; second: string;
  fee: Record<string, string>; test: Record<string, string>; med: Record<string, { id: string; name: string; price: number }>; refOf: (m: string) => object; kamala: Patient; others: () => Patient[]; newcomer: (at: number) => Promise<Patient>; openTill: () => Promise<void>;
}

async function build(w: World, now: number, r: ReturnType<typeof dice>, log: (l: string) => void, quiet: boolean): Promise<Loaded> {
  const { send, staff, raw, tenantId, branchId } = w, T = (d: number, hh: number, mm = 0) => clockTime(now, d, hh, mm), on = (d: number) => ymd(now + d * DAY), weekday = (d: number) => new Date(`${on(d)}T00:00:00Z`).getUTCDay();
  const id = (k: Role) => staff[k].id, iso = (at: number) => new Date(at).toISOString();

  // ── what an administrator sets up ──
  await send("OWNER", "PUT", "/settings/profile", { legalName: DEMO_NAME, address: "1 Example Road, Demo Nagar. Not a real place", phone: "00000 00000", gstStatus: "REGISTERED", gstin: `${NO_GSTIN}${gstinCheckCharacter(NO_GSTIN)}`, stateCode: "27", hsnDigits: 4, upiVpa: "demo@invalid", drugLicence: "DEMO-LICENCE-0000", pharmacistName: staff.PRIYA.name, pharmacistRegNo: "DEMO-0000", cardTax: { taxCategory: "TAXABLE", gstPercent: 18, hsnSac: "" } });
  const week = (from: number, to: number) => [0, 1, 2, 3, 4, 5, 6].map((d) => ({ weekday: d, startMinute: from * 60, endMinute: to * 60 }));
  // Every weekday has hours, Sunday too, and from early to late, so that a free time is always near when the product is shown.
  for (const [k, specialty, qualification, fee] of [["DEV", "General medicine", "MBBS, MD (specimen)", 40_000], ["DIYA", "Children", "MBBS, DCH (specimen)", 45_000], ["SUREN", "General surgery", "MBBS, MS (specimen)", 50_000]] as const) {
    await send("ADMIN", "PUT", `/doctor-profiles/${id(k)}`, { displayName: staff[k].name, specialty, qualification, registrationNo: `DEMO-${k}`, feeInPersonPaise: fee, feeTelePaise: fee - 10_000, slotMinutes: 15 });
    await send("ADMIN", "PUT", `/doctor-profiles/${id(k)}/schedule`, { branchId, slots: week(8, 21) });
  }
  await send("ADMIN", "PUT", `/doctor-profiles/${id("ANIKA")}`, { displayName: staff.ANIKA.name, specialty: "Anaesthesia", qualification: "MBBS, MD (specimen)", registrationNo: "DEMO-ANIKA" });
  const list = async () => (await send("ADMIN", "GET", "/price-list")).items as { id: string; code: string }[];
  for (const [code, pricePaise] of [["ER_REGISTRATION", 10_000], ["ER_CONSULT", 50_000], ["OT_THEATRE", 600_000], ["OT_SURGEON", 1_200_000], ["OT_ANAESTHESIA", 400_000], ["IPD_VISIT", 50_000]] as const)
    await send("ADMIN", "PATCH", `/price-list/${(await list()).find((f) => f.code === code)!.id}`, { pricePaise, ...(code.startsWith("OT_") ? { taxCategory: "EXEMPT", sacCode: "999312" } : {}) });
  for (const [name, category, pricePaise] of [["Wound dressing", "PROCEDURE", 25_000], ["Injection given", "PROCEDURE", 5_000], ["Nebulisation", "PROCEDURE", 15_000], ["ECG", "PROCEDURE", 30_000], ["Nursing care, one day", "WARD", 40_000]] as const) await send("ADMIN", "POST", "/price-list", { name, category, pricePaise, taxCategory: "EXEMPT", sacCode: "999312" });
  const fee = Object.fromEntries((await list()).map((f) => [f.code, f.id])) as Record<string, string>;
  const test = Object.fromEntries(((await send("LATA", "GET", "/lab/tests")) as { id: string; code: string }[]).map((t) => [t.code, t.id])) as Record<string, string>;

  // ── a long-standing patient with diabetes: her figures over six months are what a doctor asks to see ──
  const patients: Patient[] = [], med: Record<string, { id: string; name: string; price: number }> = {};
  let openTill: { id: string } | null = null;
  const register = async (p: Person, at: number, extra: Partial<Patient> = {}): Promise<Patient> => {
    const { id: pid } = await send("RAVI", "POST", "/patients", { fullName: p.name, gender: p.gender, ageYears: p.age, phone: phoneOf(p.n), notDuplicate: true });
    await send("NISHA", "PUT", `/patients/${pid}/allergies`, extra.allergy ? { status: "RECORDED", allergies: [{ text: extra.allergy, reaction: extra.penicillin ? "Rash and swelling" : "Itching", severity: extra.penicillin ? "SEVERE" : "MILD" }], basedOn: [] } : { status: "NONE_KNOWN", allergies: [], basedOn: [] });
    const pictures = PICTURES.filter((x) => x.who === "any" || (x.who === "child") === p.child);
    const made: Patient = { ...p, id: pid, since: at, last: at, picture: r.pick(pictures), ...extra };
    patients.push(made);
    return made;
  };
  const method = () => { const x = r.next(); return x < 0.42 ? "CASH" : x < 0.84 ? "UPI" : "CARD"; };
  const refOf = (m: string) => (m === "CASH" ? {} : { reference: `DEMO${r.int(100000, 999999)}` });
  const pay = async (invoice: { id: string; duePaise: number }, m = method()) => invoice.duePaise > 0 && send("RAVI", "POST", `/invoices/${invoice.id}/payments`, { amountPaise: invoice.duePaise, method: m, ...refOf(m) });
  const due = async (invoiceId: string) => { const i = await raw((tx) => tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } })); return { id: i.id, duePaise: i.totalPaise - i.creditedPaise - i.paidPaise, status: i.status }; };
  const value = (code: string, picture?: string) => { const x = (picture && OFF[picture]?.[code]) || NORMAL[code]; return x ? r.between(...x) : null; };
  /** Enters every result of an order. A test without figures gets words. */
  const results = async (orderId: string, picture?: string, fixed: Record<string, number> = {}) => {
    const items = await raw((tx) => tx.labOrderItem.findMany({ where: { orderId }, include: { test: { select: { code: true } } } }));
    return send("LATA", "PUT", `/lab/orders/${orderId}/results`, { results: items.map((i) => { const v = fixed[i.test.code] ?? value(i.test.code, picture); return v === null ? { itemId: i.id, resultText: i.test.code === "URINE" ? "Nothing abnormal seen" : "Negative" } : { itemId: i.id, resultValue: v }; }) });
  };

  /** Signs or sells the way a careful person does: a question the safety check asks is answered. A medicine it stops never goes through here. */
  const careful = (who: Role, url: string, body: object, field: "overrides" | "acknowledgements") => send(who, "POST", url, body).catch((e: Error) => {
    const c = e.cause as { code?: string; alerts?: { key: string; level: string }[]; unresolved?: string[] } | undefined;
    if (c?.code !== "SAFETY_ALERTS" || c.alerts!.some((a) => a.level === "STOP")) throw e;
    return send(who, "POST", url, { ...body, [field]: c.unresolved!.map((key) => ({ key, reason: "Same medicine, the course goes on" })) });
  });

  // ── the day book: what happens when, done strictly in order ──
  const book: { at: number; seq: number; run: () => Promise<unknown> }[] = [];
  let seq = 0;
  const plan = (at: number, run: () => Promise<unknown>) => { book.push({ at, seq: seq++, run }); };
  const play = async (until: number) => {
    for (;;) {
      book.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = book[0];
      if (!next || next.at > until) return;
      book.shift();
      if (next.at > Date.now()) setClock(next.at);
      await next.run();
    }
  };

  /** The database notes when a patient arrives and is called by its own clock, which cannot be set: every wait would begin when this was loaded. */
  const noted = (visitId: string, ...what: ("checkedInAt" | "calledAt")[]) => raw((tx) => tx.appointment.update({ where: { id: visitId }, data: Object.fromEntries(what.map((k) => [k, new Date()])) }));
  /** One visit from booking to the medicine counter, spread over the time it takes. `slot` is the time booked. */
  const visit = (who: () => Patient, slot: number, v: VisitOptions = {}) => plan(v.bookAt ?? slot - 20 * MIN, async () => {
    const p = who(), x = { ...(v.picture ?? p.picture), ...v.text }, doctor = v.doctor ?? x.doctor, arrive = slot - (v.arrives ?? r.int(4, 14)) * MIN, start = slot + r.int(0, 6) * MIN, end = start + r.int(7, 13) * MIN;
    p.last = slot;
    const a = await send("RAVI", "POST", "/appointments", { patientId: p.id, doctorId: id(doctor), scheduledAt: iso(slot), channel: v.tele ? "TELE" : "IN_PERSON", reason: x.reason });
    if (v.stopAt === "SCHEDULED") return;
    if (v.walkOut) return plan(slot + (v.walkOut === "NO_SHOW" ? 40 : -10) * MIN, () => send("RAVI", "PATCH", `/appointments/${a.id}`, { status: v.walkOut }));
    let invoice: { id: string } | null = null;
    plan(arrive, async () => {
      if (!v.tele) invoice = (await send("RAVI", "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" })).invoice;
      if (!v.tele) await noted(a.id, "checkedInAt");
      if (invoice && !v.unpaid) { const d = await due(invoice.id); if (d.duePaise > 0) await pay(d); }
    });
    if (v.stopAt === "CHECKED_IN") return;
    const vitals = v.vitals ?? { ...(x.vitals.bp && !p.child ? { bpSystolic: x.vitals.bp[0] + r.int(-6, 6), bpDiastolic: x.vitals.bp[1] + r.int(-4, 4) } : {}), ...(x.vitals.temp ? { tempC: Number((x.vitals.temp + r.int(-3, 3) / 10).toFixed(1)) } : {}), pulse: (x.vitals.pulse ?? 78) + r.int(-5, 5), spo2: x.vitals.spo2 ?? r.int(97, 99), weightKg: p.child ? Number((8 + p.age * 2.4 + r.int(0, 10) / 10).toFixed(1)) : (p.gender === "MALE" ? 66 : 57) + (p.n % 14) };
    if (!v.tele) plan(arrive + 3 * MIN, () => send("NISHA", "PUT", `/appointments/${a.id}/vitals`, vitals));
    if (v.stopAt === "VITALS") return;
    plan(start, async () => { if (v.tele) await send(doctor, "POST", `/appointments/${a.id}/tele/start`, { by: videoService() === "NONE" ? "PHONE" : "VIDEO" }); await send(doctor, "PUT", `/appointments/${a.id}/consultation`, { complaints: x.complaints, ...(v.stopAt === "DRAFT" && v.text?.diagnosis ? { diagnosis: v.text.diagnosis } : {}) }); await noted(a.id, ...(v.tele ? ["checkedInAt" as const] : []), "calledAt"); });
    if (v.stopAt === "DRAFT") return;
    plan(end, async () => {
      const items = (v.items ?? x.items).filter(([k]) => med[k] && !(p.penicillin && k === "amox"));
      const back = x.follow && ymd(slot + x.follow * DAY);
      const c = await send(doctor, "PUT", `/appointments/${a.id}/consultation`, { diagnosis: x.diagnosis, advice: x.advice, ...(back ? { followUpOn: back } : {}), items: items.map(([k, dose, frequency, durationDays, quantity]) => ({ medicineId: med[k]!.id, name: med[k]!.name, dose, frequency, durationDays, quantity })) });
      const tests = v.tests ?? (x.tests && r.chance(0.55) ? x.tests : []);
      if (tests.length) lab(await send(doctor, "POST", `/appointments/${a.id}/lab-orders`, { testIds: tests.map((t) => test[t]) }), end + r.int(8, 20) * MIN, { picture: x.key, fixed: v.fixed, stop: v.labStop, speed: v.labSpeed });
      await careful(doctor, `/appointments/${a.id}/consultation/complete`, {}, "overrides");
      if (v.tele) { const inv = await raw((tx) => tx.invoice.findFirst({ where: { appointmentId: a.id } })); if (inv) await pay(await due(inv.id), "UPI"); }
      if (items.length && (v.items || r.chance(0.86))) plan(end + r.int(5, 16) * MIN, () => sell(items, { patient: p, consultationId: c.id }));
    });
  });

  /** An order from the counter's payment to the released report, or as far as it has come. */
  const lab = (order: { id: string; invoice?: { id: string } | null }, at: number, v: { picture?: string; fixed?: Record<string, number>; stop?: LabStop; speed?: number } = {}) => {
    const step = (m: number) => m * MIN * (v.speed ?? 1);
    plan(at, async () => { const inv = await raw((tx) => tx.labOrder.findUniqueOrThrow({ where: { id: order.id }, select: { invoiceId: true } })); if (inv.invoiceId) { const d = await due(inv.invoiceId); if (d.duePaise > 0) await pay(d); } });
    if (v.stop === "ORDERED") return;
    plan(at + step(6), () => send("LATA", "POST", `/lab/orders/${order.id}/collect`, { sampleBarcode: `DEMO${r.int(10_000_000, 99_999_999)}` }));
    if (v.stop === "COLLECTED") return;
    plan(at + step(55), () => results(order.id, v.picture, v.fixed));
    if (v.stop === "RESULTED") return;
    plan(at + step(75), () => send("PADMA", "POST", `/lab/orders/${order.id}/release`, {}));
  };

  /** A sale at the counter. Medicines that need a prescription are only sold on one. */
  const sell = async (items: Picture["items"], b: { patient?: Patient; consultationId?: string; name?: string; credit?: boolean }) => {
    if (!openTill) return;
    const total = items.reduce((s, [k, , , , qty]) => s + med[k]!.price * qty, 0), m = method();
    return careful("PRIYA", "/pos/sales", { ...(b.patient ? { patientId: b.patient.id } : { customerName: b.name ?? "Walk-in customer" }), consultationId: b.consultationId, items: items.map(([k, , , , qty]) => ({ medicineId: med[k]!.id, qty })), payments: b.credit ? [] : [{ method: m, amountPaise: total, ...refOf(m) }] }, "acknowledgements");
  };

  const DIABETES: Picture = { key: "diabetes", who: "adult", doctor: "DEV", reason: "Diabetes follow-up", complaints: "Here for a check. No low sugars. Feet are fine.", diagnosis: "Type 2 diabetes", advice: "Fixed meal times, a walk after dinner, feet checked every evening.", items: [["metf", "1 tablet", "Twice a day, after food", 30, 60], ["glim", "1 tablet", "Before breakfast", 30, 30]], follow: 30, vitals: { bp: [138, 86], pulse: 80 } };
  const kamala = await (async () => { setClock(T(-188, 10)); return register(PEOPLE[0]!, Date.now(), { picture: DIABETES }); })();
  await send("DEV", "PUT", `/patients/${kamala.id}/clinical-profile`, { bloodGroup: "B+", chronicConditions: ["Type 2 diabetes", "Hypertension"] });
  const course: [day: number, hba1c: number, fbs: number, weight: number, bp: number][] = [[-187, 9.4, 212, 74.5, 156], [-126, 8.6, 178, 73.2, 148], [-64, 7.9, 152, 71.8, 142], [-3, 7.1, 131, 70.4, 134]];
  const weekdayNear = (d: number) => (weekday(d) === 0 ? d - 1 : d);
  const slots = new Map<string, Set<number>>();
  /** Keeps a quarter of an hour of a doctor for something that is planned by hand. */
  const take = (d: number, k: Role, hh: number, mm = 0) => { const key = `${d}:${k}`; slots.set(key, (slots.get(key) ?? new Set()).add(hh * 4 + mm / 15)); return T(d, hh, mm); };
  for (const [d, HBA1C, FBS, weightKg, bp] of course) visit(() => kamala, take(weekdayNear(d), "DEV", 10, 15), { tests: ["HBA1C", "FBS", "CREAT"], fixed: { HBA1C, FBS, CREAT: 1 }, vitals: { bpSystolic: bp, bpDiastolic: Math.round(bp * 0.6), pulse: 80, spo2: 98, weightKg } });

  // ── the pharmacy opens two months ago ──
  const START = -62;
  await play(T(START, 8));
  setClock(T(START, 8, 5));
  const expiry = (months: number, d: number) => on(d + (months > 0 ? months * 30 : 21));
  for (const m of MEDICINES) {
    const made = await send("PRIYA", "POST", "/medicines", { name: m.name, genericName: m.generic, strength: m.strength, form: m.form ?? "TABLET", unitLabel: m.unit ?? "tablet", packSize: m.pack, packLabel: m.packLabel ?? "strip", pricePaise: m.price, reorderLevel: m.reorder, taxCategory: "TAXABLE", gstPercent: 5, hsnCode: "3004", rack: m.rack, manufacturer: "Example Pharma (demo)", ...(m.h ? { scheduleClass: m.h } : {}) });
    med[m.key] = { id: made.id, name: m.name, price: m.price };
    if (m.months > 0) await send("PRIYA", "POST", "/pharmacy/receipts", { medicineId: made.id, batchNo: `DM${String(made.id).slice(-4).toUpperCase()}A`, expiryDate: expiry(m.months, 0), qty: m.qty, costPaise: Math.round(m.price * 0.68) });
  }
  const supplier = (await send("PRIYA", "POST", "/suppliers", { name: "Example Medical Agency (demo)", phone: phoneOf(90001), address: "2 Example Road, Demo Nagar" })).id;
  const second = (await send("PRIYA", "POST", "/suppliers", { name: "Sample Distributors (demo)", phone: phoneOf(90002) })).id;
  log("Set-up done: doctors, price list, laboratory, pharmacy.");

  // ── payers and companies ──
  const insurer = (await send("ADMIN", "POST", "/insurance/payers", { name: "Example Health Insurance (demo)", kind: "INSURER", creditDays: 30, queryDays: 3 })).id;
  const tpa = (await send("ADMIN", "POST", "/insurance/payers", { name: "Sample TPA (demo)", kind: "TPA", creditDays: 21, queryDays: 2 })).id;
  await send("ADMIN", "PATCH", `/insurance/payers/${insurer}`, { checklist: [{ label: "Insurance card", stage: "PREAUTH", required: true }, { label: "Discharge summary", stage: "CLAIM", required: false }, { label: "Final bill", stage: "CLAIM", required: false }] });
  const mill = (await send("ADMIN", "POST", "/companies", { name: "Udaharan Mills (demo company)", creditDays: 30, companyPercent: 80, contractFrom: on(START), contractTo: on(300), creditLimitPaise: 30_000_000, contactName: "Accounts desk", address: "3 Example Road, Demo Nagar", coversDependants: true })).id;
  await send("ADMIN", "PUT", `/companies/${mill}/rates`, { rates: [{ lineKind: "CONSULTATION", discountPercent: 10 }, { feeItemId: fee["S_ECG"], fixedPaise: 25_000 }] });

  // ── wards, theatres, packages ──
  const wardOf = async (name: string, kind: string, dailyRatePaise: number, bedCount: number, bedPrefix: string) => { const ward = await send("ADMIN", "POST", "/ipd/wards", { name, kind, dailyRatePaise, bedCount, bedPrefix }); return raw(async (tx) => (await tx.bed.findMany({ where: { wardId: ward.id }, orderBy: { code: "asc" } })).map((b) => b.id)); };
  const general = await wardOf("General ward", "GENERAL", 150_000, 8, "G"), rooms = await wardOf("Private rooms", "PRIVATE", 350_000, 3, "P");
  const ot1 = (await send("ADMIN", "POST", "/ot/theatres", { name: "Theatre 1" })).id, ot2 = (await send("ADMIN", "POST", "/ot/theatres", { name: "Theatre 2, minor" })).id;
  const checkup = (await send("ADMIN", "POST", "/packages", { code: "CHECK-40", name: "Health check, 40 and above", kind: "CHECKUP", pricePaise: 79_900, taxCategory: "EXEMPT", sacCode: "999312", validDays: 30, items: [...["HB", "FBS", "CHOL", "CREAT", "TSH"].map((t) => ({ kind: "LAB_TEST", labTestId: test[t] })), { kind: "FEE", feeItemId: fee["S_ECG"] }] })).id;
  const hernia = (await send("ADMIN", "POST", "/packages", { code: "HERNIA", name: "Hernia repair, 3 days", kind: "PROCEDURE", pricePaise: 3_200_000, taxCategory: "EXEMPT", sacCode: "999312", validDays: 60, cancelFeePercent: 5, items: [{ kind: "FEE", feeItemId: fee["OT_THEATRE"] }, { kind: "FEE", feeItemId: fee["OT_SURGEON"] }, { kind: "FEE", feeItemId: fee["OT_ANAESTHESIA"] }, { kind: "ROOM_DAY", wardKind: "GENERAL", quantity: 3 }, { kind: "MEDICINE", limitPaise: 200_000 }] })).id;

  // ── people who come through the door ──
  const ALLERGIC: Record<number, Partial<Patient>> = { 2: { allergy: "Penicillin", penicillin: true }, 21: { allergy: "Penicillin", penicillin: true }, [RAMESH]: { allergy: "Penicillin", penicillin: true }, 33: { allergy: "Sulfa" }, 49: { allergy: "Peanut" } };
  // Grown-ups and children take turns at the door, about three to one.
  const adults = PEOPLE.slice(1).filter((p) => !p.child), children = PEOPLE.filter((p) => p.child), waitingToCome: Person[] = [];
  while (adults.length || children.length) waitingToCome.push(...adults.splice(0, 3), ...children.splice(0, 1));
  /** Those with a part of their own later on: patients in beds, in the emergency department, or in today's queue. */
  const keep = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 16, 17, 20, 22, 23, 13, 14, 18, 19, 26, 28, 34, 47, 50, 55, RAMESH, MEENA]);
  const byNo = (n: number) => { const p = patients.find((x) => x.n === n); if (!p) throw new Error(`Patient ${n} has not been registered yet`); return p; };
  const comeIn = (n: number, at: number) => plan(at, async () => { const i = waitingToCome.findIndex((p) => p.n === n); if (i >= 0) await register(waitingToCome.splice(i, 1)[0]!, at, ALLERGIC[n]); });
  [...keep].forEach((n, i) => comeIn(n, T(START + 1 + (i % 3), 12, 3 * (i % 19))));

  // ── an ordinary day ──
  /** The next free quarter of an hour of a doctor on a day, kept apart from what else is planned there. */
  const slot = (d: number, k: Role, from: number, to: number) => { const key = `${d}:${k}`, used = slots.get(key) ?? new Set<number>(); slots.set(key, used); for (let t = 0; t < 60; t++) { const q = r.int(from, to - 1); if (!used.has(q)) { used.add(q); return T(d, Math.floor(q / 4), (q % 4) * 15); } } return null; };
  const day = (d: number, visits: number, busy: boolean) => {
    plan(T(d, 8, 40), async () => {
      const today = [...Array(visits)].map((_, i) => {
        return { i, fresh: r.chance(quiet ? 0.4 : busy ? 0.13 : 0.12) };
      });
      for (const { fresh: wanted, i } of today) {
        const rested = patients.filter((x) => x !== kamala && !keep.has(x.n) && x.last < T(d - 4, 0));
        const fresh = (wanted || (!busy && !rested.length)) && waitingToCome.filter((x) => !keep.has(x.n)).length > 4; // the last few come today
        let p: Patient | undefined;
        if (fresh) { const next = waitingToCome.findIndex((x) => !keep.has(x.n)), who = waitingToCome.splice(next, 1)[0]!; p = await register(who, Date.now(), ALLERGIC[who.n]); }
        else p = rested.length ? r.pick(rested) : undefined;
        if (!p) continue;
        p.last = T(d, 9);
        // People come back for the same thing for a while, then for something else.
        if (!fresh && r.chance(0.5)) p.picture = r.pick(PICTURES.filter((x) => (x.who === "child") === p!.child));
        const at = slot(d, p.picture.doctor, 38, 70);
        if (!at) continue;
        const q = p, luck = r.next();
        visit(() => q, at, luck < 0.05 ? { walkOut: "NO_SHOW" } : luck < 0.08 ? { walkOut: "CANCELLED" } : luck < 0.13 ? { unpaid: true } : i === 0 && busy && r.chance(0.2) ? { tele: true } : {});
      }
    });
    plan(T(d, 8, 50), async () => { openTill = await send("PRIYA", "POST", "/pos/shifts/open", { openingCashPaise: 200_000 }); });
    if (busy) for (let i = 0; i < r.int(1, 3); i++) plan(T(d, r.int(10, 18), r.int(0, 59)), () => sell([r.pick([["para", "", "", 0, 10], ["cet", "", "", 0, 10], ["ors", "", "", 0, 4], ["calam", "", "", 0, 1]] as Picture["items"])], {}));
    plan(T(d, 20, 10), async () => {
      const s = await send("PRIYA", "GET", "/pos/shift");
      if (s.shift) await send("PRIYA", "POST", `/pos/shifts/${s.shift.id}/close`, { countedCashPaise: s.expectedCashPaise - (d % 11 === 0 ? 5_000 : 0), ...(d % 11 === 0 ? { notes: "Fifty rupees short, change given twice" } : {}) });
      openTill = null;
    });
    plan(T(d, 20, 30), async () => {
      await dates();
      const c = await send("ADMIN", "GET", `/billing/collections?date=${on(d)}`), cash = c.byMethod.CASH ?? 0;
      await send("ADMIN", "POST", "/billing/closings", { date: on(d), countedCashPaise: Math.max(0, cash - (d % 11 === 0 ? 5_000 : 0)), openShiftsOk: true, ...(d % 11 === 0 ? { notes: "Fifty rupees short at the pharmacy" } : {}) });
    });
  };
  /** Which day money counts for is filled in by the database from its own clock, which cannot be set. Put right before anything is added up. */
  const dates = () => raw(async (tx) => {
    for (const [table, at, col] of [["payments", "received_at", "business_date"], ["refunds", "created_at", "business_date"], ["patient_advances", "created_at", "business_date"], ["advance_refunds", "created_at", "business_date"], ["admission_charges", "created_at", "charged_on"]] as const)
      await tx.$executeRawUnsafe(`UPDATE hms.${table} SET ${col} = (${at} AT TIME ZONE 'Asia/Kolkata')::date WHERE tenant_id = '${tenantId}'::uuid AND ${col} <> (${at} AT TIME ZONE 'Asia/Kolkata')::date`);
    // Written by a trigger, so only its own clock is on it: what came in since the last evening belongs to the day being built.
    await tx.$executeRaw`UPDATE hms.payer_share_moves SET date = ${new Date(Date.now() + 19_800_000).toISOString().slice(0, 10)}::date WHERE tenant_id = ${tenantId}::uuid AND date = (now() AT TIME ZONE 'Asia/Kolkata')::date`;
  });
  for (let d = START + 1; d < 0; d++) { const busy = d >= -30, sunday = weekday(d) === 0; day(d, sunday ? 0 : quiet ? r.int(1, busy ? 3 : 2) : busy ? r.int(5, 7) + Math.floor((d + 30) / 12) : r.int(4, 5), busy && !sunday); }

  story({
    w, now, r, T, on, plan, visit, lab, pay, due, careful, backInTheQueue: (n) => { keep.delete(n); }, byNo, take, weekdayNear, general, rooms, ot1, ot2, checkup, hernia, insurer, tpa, mill, supplier, second, fee, test, med, refOf, kamala, others: () => patients.filter((p) => p !== kamala && !keep.has(p.n)),
    newcomer: async (at) => { const i = waitingToCome.findIndex((x) => !keep.has(x.n)), who = waitingToCome.splice(i, 1)[0]!; return register(who, at, ALLERGIC[who.n]); }, openTill: async () => { openTill = await send("PRIYA", "POST", "/pos/shifts/open", { openingCashPaise: 200_000 }); },
  });
  for (let d = START + 1; d < 0; d += 10) { await play(T(d + 10, 0) - 1 < T(0, 0) ? T(d + 10, 0) - 1 : T(0, 0) - 1); log(`  up to ${on(Math.min(d + 9, -1))}`); }
  await play(now);
  book.length = 0; // a report due in an hour is still in the laboratory
  // The counter's morning is counted and closed: whoever shows the pharmacy opens the next shift.
  const till = await send("PRIYA", "GET", "/pos/shift");
  if (till.shift) await send("PRIYA", "POST", `/pos/shifts/${till.shift.id}/close`, { countedCashPaise: till.expectedCashPaise, notes: "Morning shift, handed over" });
  await dates();
  setClock(now);
  // The desk's question to the administrator runs out after two hours. In a demonstration it waits for a month.
  await raw((tx) => tx.discountApproval.updateMany({ where: { status: "PENDING" }, data: { expiresAt: new Date(now + 30 * DAY) } }));
  // The messages that a real hospital would have sent are marked as not sent.
  await deliverDue(w.db, new ConsoleProvider(), new Date(), 500, [tenantId]);
  const counts = await raw(async (tx) => ({ patients: await tx.patient.count(), visits: await tx.appointment.count(), bills: await tx.invoice.count(), payments: await tx.payment.count(), "laboratory orders": await tx.labOrder.count(), "medicine sales": await tx.dispense.count(), admissions: await tx.admission.count(), claims: await tx.claim.count(), papers: await tx.patientDocument.count() }));
  return { tenantId, branchId, name: DEMO_NAME, now, staff: STAFF.map((s) => staff[s.key]), counts };
}
