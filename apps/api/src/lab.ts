import { labFlagFor, type LabFlagName, type LabLimits, type LabResultRow, type PaymentMethod } from "@hms/contracts";
import { nextSeq, Prisma, type TenantTx } from "@hms/db";
import { olderSql, type Before } from "./older";
import { labSupervisors } from "@hms/db/lab";
import { enqueuePush } from "@hms/db/push";
import { createInvoice, type BranchRef } from "./billing";
import { activeAdmission } from "./charges";
import { istYear } from "./guards";
import { lockPatientMoney } from "./money";
import { cover, recordUse, type Covered } from "./packages";
import { httpError } from "./util";

type Num = { toNumber(): number } | number | null | undefined;
const n = (v: Num) => (v === null || v === undefined ? null : typeof v === "number" ? v : v.toNumber());

export type Flag = LabFlagName;
export const isCritical = (f: string | null | undefined) => f === "CRITICAL_LOW" || f === "CRITICAL_HIGH";
export interface Limits { refLow: Num; refHigh: Num; critLow: Num; critHigh: Num }

export const flagFor = (value: number, t: Limits): Flag | null => labFlagFor(value, limitsOf(t));

const BEYOND = /^([<>≤≥]=?)\s*(\d+(?:\.\d+)?)$/;
/** An analyser that runs out of scale prints "> 600". Judged by the number it did print, because the real value is at least that far out. */
export function flagForText(text: string | null, t: Limits): Flag | null {
  const m = BEYOND.exec(text?.trim() ?? "");
  if (!m) return null;
  const v = Number(m[2]), high = m[1]!.startsWith(">") || m[1]!.startsWith("≥");
  const [cl, rl, rh, ch] = [n(t.critLow), n(t.refLow), n(t.refHigh), n(t.critHigh)];
  if (high) return ch !== null && v >= ch ? "CRITICAL_HIGH" : rh !== null && v >= rh ? "HIGH" : null;
  return cl !== null && v <= cl ? "CRITICAL_LOW" : rl !== null && v <= rl ? "LOW" : null;
}

export const rangeText = (t: { refLow: Num; refHigh: Num }) => {
  const [lo, hi] = [n(t.refLow), n(t.refHigh)];
  if (lo !== null && hi !== null) return `${lo} - ${hi}`;
  if (hi !== null) return `up to ${hi}`;
  if (lo !== null) return `from ${lo}`;
  return null;
};
export const limitsOf = (t: Limits): Required<LabLimits> => ({ refLow: n(t.refLow), refHigh: n(t.refHigh), critLow: n(t.critLow), critHigh: n(t.critHigh) });

// ───────────── ranges by sex and age ─────────────

export interface Band extends Limits { sex: string | null; ageUnit: string; ageFrom: number | null; ageTo: number | null }
const UNIT_WORD: Record<string, string> = { DAYS: "days", MONTHS: "months", YEARS: "years" };

/** Completed days, months or years on a date, counted on the calendar. Both dates are read as calendar days. */
export function ageIn(unit: string, dob: Date, on: Date): number {
  if (unit === "DAYS") return Math.floor((Date.UTC(on.getUTCFullYear(), on.getUTCMonth(), on.getUTCDate()) - Date.UTC(dob.getUTCFullYear(), dob.getUTCMonth(), dob.getUTCDate())) / 86_400_000);
  const months = (on.getUTCFullYear() - dob.getUTCFullYear()) * 12 + on.getUTCMonth() - dob.getUTCMonth() - (on.getUTCDate() < dob.getUTCDate() ? 1 : 0);
  return unit === "MONTHS" ? months : Math.floor(months / 12);
}

export function bandLabel(b: Band): string {
  const u = UNIT_WORD[b.ageUnit] ?? "years";
  const age = b.ageFrom !== null && b.ageTo !== null ? `${b.ageFrom} to ${b.ageTo} ${u}` : b.ageFrom !== null ? `${b.ageFrom} ${u} and over` : b.ageTo !== null ? `up to ${b.ageTo} ${u}` : null;
  return [b.sex ? b.sex.charAt(0) + b.sex.slice(1).toLowerCase() : null, age].filter(Boolean).join(", ") || "All patients";
}

/**
 * The limits one patient's result is judged by. A band made for the patient's sex wins over one for anybody, then the finest age unit.
 * A band that needs a sex or an age the record does not hold is never guessed at: the test's general limits are used and the label says so.
 * A band without its own critical limits keeps the test's, so filling in a range can never switch a critical alert off.
 */
export function limitsFor(test: Limits & { ranges?: Band[] }, patient: { gender: string | null; dateOfBirth: Date | null }, on = new Date()): Required<LabLimits> & { rangeLabel: string | null } {
  const general = limitsOf(test);
  const bands = test.ranges ?? [];
  if (bands.length === 0) return { ...general, rangeLabel: null };
  const today = new Date(on.getTime() + 5.5 * 3600_000); // the Indian calendar day
  const fits = bands.filter((b) => {
    if (b.sex && b.sex !== patient.gender) return false;
    if (b.ageFrom === null && b.ageTo === null) return true;
    if (!patient.dateOfBirth) return false;
    const age = ageIn(b.ageUnit, patient.dateOfBirth, today);
    return age >= 0 && (b.ageFrom === null || age >= b.ageFrom) && (b.ageTo === null || age <= b.ageTo);
  });
  const order = ["DAYS", "MONTHS", "YEARS"];
  const noAge = (b: Band) => (b.ageFrom === null && b.ageTo === null ? 1 : 0);
  const best = fits.sort((a, b) => Number(!!b.sex) - Number(!!a.sex) || noAge(a) - noAge(b) || order.indexOf(a.ageUnit) - order.indexOf(b.ageUnit))[0];
  if (!best) {
    const missing = (!patient.gender && bands.some((b) => b.sex)) || (!patient.dateOfBirth && bands.some((b) => b.ageFrom !== null || b.ageTo !== null));
    return { ...general, rangeLabel: missing ? "General range: sex or age not recorded" : "General range" };
  }
  const own = limitsOf(best);
  return { refLow: own.refLow, refHigh: own.refHigh, critLow: own.critLow ?? general.critLow, critHigh: own.critHigh ?? general.critHigh, rangeLabel: bandLabel(best) };
}

export const orderInclude = {
  items: { orderBy: { testName: "asc" as const }, include: { test: { select: { turnaroundHours: true, sampleType: true } } } },
  patient: { select: { id: true, fullName: true, patientNo: true, phone: true, dateOfBirth: true, dobEstimated: true, gender: true } },
  invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true } },
  versions: { orderBy: { version: "asc" as const }, select: { version: true, reason: true, verification: true, issuedAt: true, issuedBy: true } },
} as const;

/**
 * Creates a lab order with its bill. The price and the limits of each test are copied onto the order. For someone in a bed the tests go on the
 * running inpatient charges instead, to be settled with the rest of the stay, so a result never waits for a separate payment.
 */
export async function createLabOrder(
  tx: TenantTx,
  o: { tenantId: string; prefix: string; branch: BranchRef; patientId: string; consultationId?: string; testIds: string[]; orderedBy?: string; payment?: { method: PaymentMethod }; sampleBarcode?: string; clinicalNotes?: string },
) {
  const ids = [...new Set(o.testIds)];
  const tests = await tx.labTest.findMany({ where: { id: { in: ids }, active: true }, include: { ranges: { where: { active: true } } } });
  if (tests.length !== ids.length) throw httpError(404, "One or more tests were not found");
  const patient = await tx.patient.findUniqueOrThrow({ where: { id: o.patientId }, select: { gender: true, dateOfBirth: true } });

  await lockPatientMoney(tx, o.tenantId, o.patientId); // before the packages are looked at
  // Tests the patient's package includes cost nothing here; the package's own bill carries them. Any other test is billed as usual.
  const included = new Map<string, Covered>();
  for (const id of [...ids].sort()) { const [c] = await cover(tx, { patientId: o.patientId, branchId: o.branch.id, kind: "LAB_TEST", ref: id, quantity: 1 }); if (c) included.set(id, c); }

  const year = istYear();
  const seq = await nextSeq(tx, o.tenantId, `lab:${year}`);
  const admission = o.payment ? null : await activeAdmission(tx, o.patientId);
  const invoice = admission ? null : await createInvoice(tx, {
    tenantId: o.tenantId, tenantPrefix: o.prefix, branch: o.branch, patientId: o.patientId, source: "LAB", createdBy: o.orderedBy, payment: o.payment,
    lines: tests.map((t) => ({ kind: "LAB" as const, description: included.has(t.id) ? `${t.name} (in package ${included.get(t.id)!.saleNo})` : t.name, quantity: 1, unitPaise: included.has(t.id) ? 0 : t.pricePaise })),
  });
  const order = await tx.labOrder.create({
    data: { tenantId: o.tenantId, branchId: o.branch.id, orderNo: `LAB-${year}-${String(seq).padStart(5, "0")}`, patientId: o.patientId, consultationId: o.consultationId, invoiceId: invoice?.id, orderedBy: o.orderedBy, sampleBarcode: o.sampleBarcode, clinicalNotes: o.clinicalNotes },
  });
  await tx.labOrderItem.createMany({
    data: tests.map((t) => {
      const limits = limitsFor(t, patient);
      return { tenantId: o.tenantId, orderId: order.id, testId: t.id, testName: t.name, method: t.method, unit: t.unit, refRange: rangeText(limits), ...limits, pricePaise: t.pricePaise };
    }),
  });
  if (admission) {
    const items = await tx.labOrderItem.findMany({ where: { orderId: order.id }, select: { id: true, testId: true, testName: true, pricePaise: true } });
    const by = o.orderedBy ?? (await tx.admission.findUniqueOrThrow({ where: { id: admission.id }, select: { createdBy: true } })).createdBy;
    const pack = (i: (typeof items)[number]) => included.get(i.testId ?? "")?.saleNo;
    await tx.admissionCharge.createMany({ data: items.map((i) => ({ tenantId: o.tenantId, admissionId: admission.id, sourceType: "LAB", sourceId: i.id, description: `Lab: ${i.testName} (${pack(i) ? `in package ${pack(i)}` : order.orderNo})`, unitPaise: pack(i) ? 0 : i.pricePaise, createdBy: by })) });
  }
  if (included.size) await recordUse(tx, o.tenantId, o.orderedBy ?? [...included.values()][0]!.soldBy, [...included.values()], { labOrderId: order.id, admissionId: admission?.id });
  return tx.labOrder.findUniqueOrThrow({ where: { id: order.id }, include: orderInclude });
}

/** Marks the sample as taken. The order must be locked, so of two people scanning the same tube only one collects it. */
export async function collectSample(tx: TenantTx, o: { tenantId: string; order: LockedOrder; by: string; sampleBarcode?: string; via?: string }) {
  if (o.order.status !== "ORDERED") throw httpError(409, `Order is already ${o.order.status.toLowerCase()}`);
  // The number on the tube says whose blood it is. This order's own label may be on it; another order's, or a tube in use for someone else, may not.
  const tube = o.sampleBarcode && o.sampleBarcode.toUpperCase() !== o.order.orderNo.toUpperCase() ? o.sampleBarcode : undefined;
  if (tube) {
    const [other] = await tx.$queryRaw<{ order_no: string }[]>`SELECT order_no FROM hms.lab_orders WHERE tenant_id = ${o.tenantId}::uuid AND id <> ${o.order.id}::uuid AND (order_no = upper(${tube}) OR (upper(sample_barcode) = upper(${tube}) AND status IN ('COLLECTED', 'RESULTED') AND patient_id <> ${o.order.patientId}::uuid)) LIMIT 1`;
    if (other) throw httpError(409, `That tube belongs to order ${other.order_no}. Check the label and use the right tube.`, { code: "TUBE_IN_USE" });
  }
  await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: o.by, action: "lab.collect", entity: "lab_order", entityId: o.order.id, meta: { via: o.via ?? "lab", sampleBarcode: tube ?? o.order.sampleBarcode } } });
  return tx.labOrder.update({ where: { id: o.order.id }, data: { status: "COLLECTED", collectedAt: new Date(), sampleBarcode: tube ?? o.order.sampleBarcode }, include: orderInclude });
}

// ───────────── results ─────────────

/**
 * Takes the order for this transaction, so two people acting on it at once go one after the other and the second sees what the
 * first did. Not found covers another hospital's order and another branch's alike.
 */
export async function lockOrder(tx: TenantTx, id: string, branchIds: string[]) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.lab_orders WHERE id = ${id}::uuid AND branch_id = ANY(${branchIds}::uuid[]) FOR UPDATE`;
  if (rows.length === 0) throw httpError(404, "Order not found");
  return tx.labOrder.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { testName: "asc" } }, invoice: true } });
}
export type LockedOrder = Awaited<ReturnType<typeof lockOrder>>;

export const isStaffDoctor = async (tx: TenantTx, tenantId: string, id: string) =>
  (await tx.tenantMembership.count({ where: { tenantId, identityId: id, role: "DOCTOR" } })) > 0 || (await tx.doctorProfile.count({ where: { identityId: id, active: true } })) > 0;

/** Who has to hear about a result: the doctor who ordered it and, for an inpatient, the doctor the patient is under now. */
export async function responsibleDoctors(tx: TenantTx, tenantId: string, order: { patientId: string; consultationId: string | null; orderedBy: string | null }) {
  const onStaff = async (id: string | null | undefined) => (id && (await tx.tenantMembership.count({ where: { tenantId, identityId: id, pausedAt: null } })) > 0 ? id : null); // not someone on leave, who will not see it
  let doctorId: string | null = null;
  if (order.consultationId) {
    const c = await tx.consultation.findUnique({ where: { id: order.consultationId }, select: { doctorId: true, appointment: { select: { doctorId: true } } } });
    doctorId = (await onStaff(c?.doctorId)) ?? (await onStaff(c?.appointment.doctorId));
  }
  // An order typed in at the desk names whoever typed it, who is only responsible if they are a doctor.
  if (!doctorId && order.orderedBy && (await isStaffDoctor(tx, tenantId, order.orderedBy))) doctorId = await onStaff(order.orderedBy);
  const adm = await tx.admission.findFirst({ where: { patientId: order.patientId, status: "ADMITTED" }, orderBy: { admittedAt: "desc" }, select: { doctorId: true } });
  return { doctorId, admissionDoctorId: await onStaff(adm?.doctorId) };
}

type Kind = "ENTRY" | "CORRECTION" | "AMENDMENT" | "WITHDRAWN";
type Item = LockedOrder["items"][number];
export const hasResult = (i: { resultValue: unknown; resultText: string | null }) => i.resultValue !== null || i.resultText !== null;
interface NewValue { resultValue: number | null; resultText: string | null; notes: string | null }

/** Writes one value: the history row, then the item, then whatever alerts follow from it. The order must be locked. */
async function writeRevision(tx: TenantTx, o: { tenantId: string; order: LockedOrder; item: Item; value: NewValue; kind: Kind; by: string; reason?: string; reportVersion?: number }) {
  const { tenantId, order, item, value } = o;
  const limits = limitsOf(item);
  const flag = value.resultValue === null ? flagForText(value.resultText, limits) : flagFor(value.resultValue, limits);
  const refRange = rangeText(limits) ?? item.refRange;
  const revision = item.revision + 1;
  const now = new Date();
  await tx.labResultRevision.create({
    data: {
      tenantId, orderId: order.id, itemId: item.id, revision, kind: o.kind, ...value, flag, unit: item.unit, refRange, ...limits, rangeLabel: item.rangeLabel,
      reason: o.reason ?? null, reportVersion: o.reportVersion ?? null, enteredBy: o.by, enteredAt: now,
    },
  });
  const cleared = o.kind === "WITHDRAWN";
  const updated = await tx.labOrderItem.updateMany({
    where: { id: item.id, revision: item.revision },
    data: { ...value, flag, refRange, revision, resultedBy: cleared ? null : o.by, resultedAt: cleared ? null : now },
  });
  if (updated.count !== 1) throw httpError(409, "Someone else changed this result at the same moment. Open the order again.", { code: "RESULT_CHANGED" });

  const sameValue = n(item.resultValue) === value.resultValue && item.resultText === value.resultText;
  if (sameValue) return; // only the note changed: whatever alert is open still says the right thing

  // Alerts on the old value close, but stay on record. One that was already acknowledged keeps its acknowledgement.
  const waiting = await tx.labResultAlert.findMany({ where: { itemId: item.id, status: "OPEN" }, orderBy: { revision: "asc" } });
  const closing = { supersededAt: now, supersededByRevision: revision };
  await tx.labResultAlert.updateMany({ where: { itemId: item.id, status: "OPEN" }, data: { status: "SUPERSEDED", ...closing } });
  await tx.labResultAlert.updateMany({ where: { itemId: item.id, status: "ACKNOWLEDGED", supersededAt: null }, data: closing });

  // What the doctor last had reason to believe: the value an unseen change started from, or the one just replaced.
  const unseenChange = waiting.find((a) => a.kind === "CHANGED");
  const previousRevision = unseenChange?.previousRevision ?? (hasResult(item) ? item.revision : null);
  const flagMoved = item.flag !== flag || item.flag === null || flag === null; // free text cannot be compared by a rule, so a change to it always counts
  const kind = isCritical(flag) ? "CRITICAL" : isCritical(item.flag) || unseenChange || (o.kind === "AMENDMENT" && flagMoved) ? "CHANGED" : null;
  if (!kind) return;
  const doctors = await responsibleDoctors(tx, tenantId, order);
  const alert = await tx.labResultAlert.create({
    data: { tenantId, branchId: order.branchId, patientId: order.patientId, orderId: order.id, itemId: item.id, revision, previousRevision, kind, raisedBy: o.by, raisedAt: now, ...doctors },
  });
  // Rings the phone of the doctor it belongs to, or of the laboratory's supervisors when the order names none. The screens show it whether or not this arrives.
  const told = [doctors.doctorId, doctors.admissionDoctorId].filter(Boolean);
  if (kind === "CRITICAL") await enqueuePush(tx, { tenantId, identityIds: told.length ? told : await labSupervisors(tx, tenantId, order.branchId), app: "staff", kind: "LAB_CRITICAL", title: "Critical lab result", body: "A result needs you now. Open the app to see it.", data: { screen: "lab-alerts", alertId: alert.id }, urgent: true, dedupeKey: `lab-critical:${alert.id}`, expiresAt: new Date(now.getTime() + 12 * 3_600_000) });
}

const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/;
/** "1,50,000", "5.1 mmol/L" and "> 600 mg/dL" as the number or the limit they are, without the commas and the test's own unit. */
const bare = (text: string, unit: string | null) => {
  let t = text.trim();
  if (unit && t.toLowerCase().endsWith(unit.trim().toLowerCase())) t = t.slice(0, -unit.trim().length).trim();
  return /^[<>≤≥]?=?\s*[+-]?\d{1,3}(,\d{2,3})+(\.\d+)?$/.test(t) ? t.replace(/,/g, "") : t;
};

/** One row as typed, made unambiguous: a number or words, never both. */
function readValue(r: LabResultRow, item: Item): NewValue {
  const typed = r.resultText || undefined;
  const hasLimits = Object.values(limitsOf(item)).some((v) => v !== null), plain = typed && hasLimits ? bare(typed, item.unit) : typed;
  const text = plain && (PLAIN_NUMBER.test(plain) || BEYOND.test(plain)) ? plain : typed;
  if (r.resultValue === undefined && text === undefined) throw httpError(400, `Enter a result for ${item.testName}`);
  if (r.resultValue !== undefined && text !== undefined) throw httpError(400, `Give ${item.testName} as a number or as words, not both. Put a comment in the notes.`);
  const notes = r.notes || null;
  // A number typed as text on a test that has limits would escape the critical check, so it is read as the number it is.
  if (text !== undefined && hasLimits && PLAIN_NUMBER.test(text)) {
    const v = Number(text);
    if (Number(v.toFixed(3)) !== v || Math.abs(v) > 999_999_999) throw httpError(400, `Use at most 3 decimal places for ${item.testName}`);
    return { resultValue: v, resultText: null, notes };
  }
  return { resultValue: r.resultValue ?? null, resultText: text ?? null, notes };
}

const shown = (i: Item) => `${i.resultValue !== null ? n(i.resultValue) : i.resultText ?? ""}${i.unit ? ` ${i.unit}` : ""}`;

/**
 * Saves results. A value that is already there is only replaced by someone who saw it (expectedRevision) and says why.
 * Sending the same value again changes nothing. Returns the items that changed.
 */
export async function saveResults(tx: TenantTx, o: { tenantId: string; order: LockedOrder; rows: LabResultRow[]; by: string; reason?: string; amendVersion?: number }): Promise<Item[]> {
  if (new Set(o.rows.map((r) => r.itemId)).size !== o.rows.length) throw httpError(400, "The same test is listed twice");
  const changed: Item[] = [];
  for (const r of o.rows) {
    const item = o.order.items.find((i) => i.id === r.itemId);
    if (!item) throw httpError(404, "Test not found in this order");
    const value = readValue(r, item);
    const had = hasResult(item);
    if (had && n(item.resultValue) === value.resultValue && item.resultText === value.resultText && (r.notes === undefined || item.notes === value.notes)) continue;
    if (r.expectedRevision !== undefined ? r.expectedRevision !== item.revision : had) {
      throw httpError(409, had ? `${item.testName} already has the result ${shown(item)}, entered after you opened this order. Check it before changing it.` : `${item.testName} changed after you opened this order. Open it again.`, { code: "RESULT_CHANGED", itemId: item.id, revision: item.revision });
    }
    const reason = (r.reason || o.reason)?.trim();
    if (had && (!reason || reason.length < 3)) throw httpError(400, `Say why the result of ${item.testName} is being changed`, { code: "REASON_REQUIRED", itemId: item.id });
    await writeRevision(tx, { tenantId: o.tenantId, order: o.order, item, value, kind: o.amendVersion ? "AMENDMENT" : had ? "CORRECTION" : "ENTRY", by: o.by, reason: had || o.amendVersion ? reason : undefined, reportVersion: o.amendVersion });
    changed.push(item);
  }
  return changed;
}

/** Takes back every value read from a sample that turned out to be unusable. The values stay in the history. */
export async function withdrawResults(tx: TenantTx, o: { tenantId: string; order: LockedOrder; by: string; reason: string }) {
  for (const item of o.order.items.filter(hasResult)) await writeRevision(tx, { ...o, item, value: { resultValue: null, resultText: null, notes: null }, kind: "WITHDRAWN", reason: `Sample rejected: ${o.reason}` });
}

/** Orders that still need something done, newest first. The statuses are written into the query itself, because the small index on open orders is used only then. */
export async function openLabOrders(tx: TenantTx, branchIds: string[], statuses: ("ORDERED" | "COLLECTED" | "RESULTED")[], o: { limit: number; before?: Before; oldestFirst?: boolean }): Promise<{ id: string }[]> {
  // Branch by branch, so that the index gives them already in order and the reading stops at the limit. Asked for in one go, the database cannot tell how few
  // are open (it may not look at the statuses of a table with row-level security) and reads every order there ever was.
  const order = (t: Prisma.Sql) => (o.oldestFirst ? Prisma.sql`${t}.created_at` : Prisma.sql`${t}.created_at DESC, ${t}.id DESC`);
  return tx.$queryRaw`SELECT f.id FROM unnest(${branchIds}::uuid[]) AS b(id) CROSS JOIN LATERAL (
      SELECT l.id, l.created_at FROM hms.lab_orders l WHERE l.status IN ('ORDERED', 'COLLECTED', 'RESULTED') AND l.status::text = ANY (${statuses}::text[]) AND l.branch_id = b.id AND ${olderSql(o.before, Prisma.sql`l`)}
      ORDER BY ${order(Prisma.sql`l`)} LIMIT ${o.limit}) f
    ORDER BY ${order(Prisma.sql`f`)} LIMIT ${o.limit}`;
}
