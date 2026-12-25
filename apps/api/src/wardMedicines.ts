import { timingSafeEqual } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { safetyAcknowledgements } from "@hms/contracts";
import { readMedicine } from "@hms/clinical-safety";
import { sayWhen, slotsBetween, TIME } from "@hms/clinical-safety/doses";
import type { Medicine, MedicineDose, MedicineOrder, TenantTx } from "@hms/db";
import { getWardSettings, type WardSettings } from "@hms/db/ward";
import { hasPermission } from "./authz";
import { recordedAt } from "./deviceEntries";
import { staff } from "./guards";
import { requireAnswers, runCheck, snapshot, view, type Acknowledgements } from "./safety";
import { throttleKey } from "./throttle";
import { httpError } from "./util";

/**
 * Medicines for someone in a bed or in the emergency room: the order, checked like any prescription, and the record of every dose. Giving a dose never
 * makes a charge. What the pharmacy hands over is billed there, once, and shown here beside the order.
 */

export const ROUTES = ["By mouth", "IV", "IM", "Under the skin", "Under the tongue", "Inhaled", "Nebulised", "On the skin", "Eye", "Ear", "Nose", "Rectal", "Vaginal", "By feeding tube", "Other"] as const;
export const acknowledgements = safetyAcknowledgements;
const words = (min: number, max: number) => z.string().trim().min(min).max(max);
const base = { medicineId: z.string().uuid().optional(), name: words(2, 120), dose: words(1, 60), route: z.enum(ROUTES) };
export const orderInput = z.object({
  ...base, kind: z.enum(["REGULAR", "PRN", "ONCE", "INFUSION"]),
  times: z.array(z.string().regex(TIME, "Use a time like 08:00")).max(24).default([]), everyDays: z.number().int().min(1).max(90).default(1),
  startAt: z.coerce.date().optional(), days: z.number().int().min(1).max(365).optional(),
  prnReason: words(3, 120).optional(), prnMaxPerDay: z.number().int().min(1).max(48).optional(), prnGapMinutes: z.number().int().min(5).max(1440).optional(),
  instructions: words(1, 300).optional(), secondCheck: z.boolean().default(false),
}).superRefine((o, ctx) => {
  const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  if (o.kind === "REGULAR" && !o.times.length) bad("times", "Choose the times of day");
  if (new Set(o.times).size !== o.times.length) bad("times", "The same time is there twice");
  if (o.kind === "PRN" && !o.prnReason) bad("prnReason", "Say what it is for");
  if (o.kind === "PRN" && !o.prnMaxPerDay) bad("prnMaxPerDay", "Say how many in 24 hours at most");
});
export type OrderInput = z.infer<typeof orderInput>;
export const giveNowInput = z.object({ ...base, at: z.coerce.date().optional(), orderedBy: z.string().uuid().optional(), instructions: words(1, 300).optional(), overrides: acknowledgements, second: z.string().max(400).optional() });

type Place = { admissionId: string; erVisitId?: undefined; patientId: string } | { erVisitId: string; admissionId?: undefined; patientId: string | null };

/** The same check that stands before a prescription's signature, for one order. */
export async function checkOrder(tx: TenantTx, place: Place, o: { medicineId?: string; name: string }, replacesId?: string) {
  const medicine = o.medicineId ? await tx.medicine.findUnique({ where: { id: o.medicineId } }) : null;
  if (o.medicineId && !medicine) throw httpError(404, "That medicine is not in the pharmacy list");
  const result = await runCheck(tx, { stage: "PRESCRIBE", patientId: place.patientId, lines: [{ name: o.name, medicine }], exceptOrderIds: replacesId ? [replacesId] : [] });
  return { medicine, result };
}

const listed = (s: WardSettings, line: Parameters<typeof readMedicine>[0]) => {
  const ids = new Set(readMedicine(line).ingredients.map((i) => i.id)), name = [line.name, line.medicine?.name, line.medicine?.genericName].join(" ").toLowerCase();
  return s.secondCheckMedicines.some((m) => name.includes(m.toLowerCase()) || readMedicine({ name: m }).ingredients.some((i) => ids.has(i.id)));
};

/** Writes one order. `orderedBy` is the doctor; only a doctor may answer a red alert. */
export async function writeOrder(tx: TenantTx, req: FastifyRequest, place: Place, o: OrderInput, more: { overrides: Acknowledgements; orderedBy?: string; replacesId?: string }): Promise<MedicineOrder> {
  const { tid: tenantId, sub } = staff(req);
  const { medicine, result } = await checkOrder(tx, place, o, more.replacesId);
  if (!hasPermission(req, "clinical:write") && result.alerts.some((a) => a.level === "STOP")) throw httpError(409, "There is a red safety alert on this medicine. A doctor has to decide, and record it.", { code: "DOCTOR_NEEDED", ...view(result) });
  const answered = requireAnswers(result, more.overrides, "sign");
  const settings = await getWardSettings(tx, tenantId);
  const startAt = o.startAt ?? new Date();
  const order = await tx.medicineOrder.create({
    data: {
      tenantId, admissionId: place.admissionId, erVisitId: place.erVisitId, medicineId: medicine?.id, name: o.name, dose: o.dose, route: o.route, kind: o.kind, times: o.kind === "REGULAR" ? [...o.times].sort() : [], everyDays: o.kind === "REGULAR" ? o.everyDays : 1,
      startAt, stopAt: o.days && o.kind !== "ONCE" ? new Date(startAt.getTime() + o.days * 86_400_000) : null,
      ...(o.kind === "PRN" ? { prnReason: o.prnReason, prnMaxPerDay: o.prnMaxPerDay, prnGapMinutes: o.prnGapMinutes } : {}),
      instructions: o.instructions, secondCheck: o.secondCheck || settings.secondCheck === "ALL" || (settings.secondCheck === "LISTED" && listed(settings, { name: o.name, medicine })),
      safetyCheck: snapshot(result), replacesId: more.replacesId, orderedBy: more.orderedBy ?? sub, writtenBy: sub,
    },
  });
  if (answered.length) await tx.safetyOverride.createMany({ data: answered.map((r) => ({ ...r, tenantId, stage: "PRESCRIBE", patientId: place.patientId, medicineOrderId: order.id, createdBy: sub })) });
  await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: more.replacesId ? "medicine.order_change" : "medicine.order", entity: "medicine_order", entityId: order.id, meta: { ...(place.admissionId ? { admissionId: place.admissionId } : { erVisitId: place.erVisitId }), alerts: answered.length, stops: answered.filter((r) => r.level === "STOP").length } } });
  return order;
}

export async function stopOrder(tx: TenantTx, req: FastifyRequest, id: string, reason: string): Promise<void> {
  const done = await tx.medicineOrder.updateMany({ where: { id, stoppedAt: null }, data: { stoppedAt: new Date(), stoppedBy: staff(req).sub, stopReason: reason } });
  if (done.count !== 1) throw httpError(409, "This order has already been stopped");
  await tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action: "medicine.stop", entity: "medicine_order", entityId: id, meta: { reason } } });
}
/** Whatever was still running ends with the stay. */
export const stopAll = (tx: TenantTx, req: FastifyRequest, admissionId: string, reason: string) =>
  tx.medicineOrder.updateMany({ where: { admissionId, stoppedAt: null }, data: { stoppedAt: new Date(), stoppedBy: staff(req).sub, stopReason: reason } });

// ───────────── a second person at the bedside ─────────────

const SECOND_FOR_MS = 3 * 60_000;
const sign = (tenantId: string, ref: string, first: string, second: string, until: number) => throttleKey("second-check", tenantId, ref, first, second, String(until));
/** Proof that somebody else typed their own password for this order, this nurse and the next few minutes. */
export const secondToken = (tenantId: string, ref: string, first: string, second: string, now = Date.now()) => { const until = now + SECOND_FOR_MS; return `${second}.${until}.${sign(tenantId, ref, first, second, until)}`; };
export function readSecond(tenantId: string, ref: string, first: string, token: string | undefined, now = Date.now()): string | null {
  const [second, until, mac] = (token ?? "").split(".");
  if (!second || !until || !mac || Number(until) < now) return null;
  const good = Buffer.from(sign(tenantId, ref, first, second, Number(until))), given = Buffer.from(mac);
  return good.length === given.length && timingSafeEqual(good, given) ? second : null;
}

// ───────────── doses ─────────────

export const doseInput = z.object({
  outcome: z.enum(["GIVEN", "WITHHELD", "REFUSED"]), dueAt: z.coerce.date().optional(), at: z.coerce.date().optional(), dose: words(1, 60).optional(), reason: words(3, 300).optional(), second: z.string().max(400).optional(),
}).refine((d) => d.outcome === "GIVEN" || !!d.reason, { message: "Say why the dose was not given", path: ["reason"] });
export type DoseInput = z.infer<typeof doseInput>;

/** The rows that count: the last word on each dose. */
export const inForce = <T extends Pick<MedicineDose, "id" | "correctsId">>(rows: T[]): T[] => { const replaced = new Set(rows.map((r) => r.correctsId)); return rows.filter((r) => !replaced.has(r.id)); };
const clock = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const nameOf = async (tx: TenantTx, id: string) => (await tx.identity.findUnique({ where: { id }, select: { fullName: true } }))?.fullName ?? "someone";

/** Refuses a medicine when an allergy against it was written down after it was ordered. */
export async function noNewAllergy(tx: TenantTx, patientId: string, o: MedicineOrder & { overrides: { alertKey: string }[]; medicine: Medicine | null }): Promise<void> {
  const answered = new Set(o.overrides.map((x) => x.alertKey));
  const r = await runCheck(tx, { stage: "PRESCRIBE", patientId, lines: [{ name: o.name, medicine: o.medicine }], exceptOrderIds: [o.id] });
  const fresh = r.alerts.filter((a) => a.kind === "ALLERGY" && a.level === "STOP" && !answered.has(a.key));
  if (fresh.length) throw httpError(409, `${fresh[0]!.title}. This was recorded after the medicine was ordered. Do not give it: tell the doctor.`, { code: "NEW_ALLERGY", alerts: fresh });
}

/** Records one dose. Everything that could make it wrong is looked at again with the order held still, so two people pressing at once cannot both give it. */
export async function recordDose(tx: TenantTx, req: FastifyRequest, orderId: string, d: DoseInput, place: { patientId: string | null; closedAt: Date | null }): Promise<MedicineDose> {
  const { tid: tenantId, sub } = staff(req);
  await tx.$queryRaw`SELECT id FROM hms.medicine_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
  const o = await tx.medicineOrder.findUniqueOrThrow({ where: { id: orderId }, include: { doses: true, overrides: { select: { alertKey: true } }, medicine: true } });
  const at = recordedAt(d.at) ?? new Date(), settings = await getWardSettings(tx, tenantId);
  if (place.closedAt && at >= place.closedAt) throw httpError(409, "This admission is closed");
  if (o.stoppedAt && at >= o.stoppedAt) throw httpError(409, "The doctor has stopped this medicine. Do not give it.", { code: "ORDER_STOPPED" });
  if (o.stopAt && at >= o.stopAt) throw httpError(409, "This course is finished. Ask the doctor before giving more.", { code: "ORDER_ENDED" });
  if (o.kind !== "ONCE" && d.outcome === "GIVEN" && at < new Date(o.startAt.getTime() - 60_000)) throw httpError(409, "This medicine has not started yet");
  if (o.kind === "INFUSION") throw httpError(409, "This is a running infusion. Its rates are recorded on the intensive care chart.", { code: "IS_INFUSION" });
  const live = inForce(o.doses);
  const dueAt = o.kind === "ONCE" ? o.startAt : o.kind === "REGULAR" ? d.dueAt : undefined;
  let again: MedicineDose | undefined;
  if (o.kind !== "PRN") {
    if (!dueAt || slotsBetween(o, dueAt, dueAt).length !== 1) throw httpError(400, "Choose which dose this is: there is none at that time");
    const have = live.find((x) => x.dueAt?.getTime() === dueAt.getTime());
    if (have && have.outcome !== "NOT_DONE") throw httpError(409, `${await nameOf(tx, have.recordedBy)} already recorded this dose as ${have.outcome.toLowerCase()} at ${clock(have.at)}`, { code: "DOSE_RECORDED" });
    again = have;
    const early = Math.round((dueAt.getTime() - at.getTime()) / 60_000);
    if (d.outcome === "GIVEN" && o.kind === "REGULAR" && early > settings.doseLateMinutes && !d.reason) throw httpError(409, `This dose is not due until ${clock(dueAt)}. Say why it is given early.`, { code: "TOO_EARLY" });
  } else if (d.outcome === "GIVEN") {
    const given = live.filter((x) => x.outcome === "GIVEN").sort((a, b) => b.at.getTime() - a.at.getTime());
    const near = (ms: number) => given.filter((x) => Math.abs(x.at.getTime() - at.getTime()) < ms);
    const day = near(86_400_000), gap = o.prnGapMinutes ? near(o.prnGapMinutes * 60_000)[0] : undefined;
    if (gap) throw httpError(409, `The last dose was at ${clock(gap.at)}. The order says at least ${o.prnGapMinutes} minutes apart.`, { code: "PRN_GAP", nextAt: new Date(gap.at.getTime() + o.prnGapMinutes! * 60_000) });
    if (day.length >= o.prnMaxPerDay!) throw httpError(409, `${day.length} ${day.length === 1 ? "dose has" : "doses have"} been given in 24 hours, which is the most this order allows. Ask the doctor.`, { code: "PRN_LIMIT", nextAt: new Date(day.at(-1)!.at.getTime() + 86_400_000) });
  }
  let secondBy: string | null = null;
  if (d.outcome === "GIVEN") {
    if (o.secondCheck && !(secondBy = readSecond(tenantId, o.erVisitId ?? orderId, sub, d.second))) throw httpError(409, "A second person has to check this dose before it is given", { code: "SECOND_CHECK" });
    // An allergy written down after the medicine was ordered must reach the person holding the syringe.
    if (place.patientId) await noNewAllergy(tx, place.patientId, o);
  }
  const row = await tx.medicineDose.create({ data: { tenantId, orderId, dueAt: dueAt ?? null, outcome: d.outcome, at, dose: d.dose ?? (d.outcome === "GIVEN" ? o.dose : null), reason: d.reason, recordedBy: sub, secondBy, ...(again ? { correctsId: again.id, correctionReason: "Recorded again" } : {}) } })
    .catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "Someone has just recorded this dose", { code: "DOSE_RECORDED" }) : e; });
  await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: `medicine.${d.outcome.toLowerCase()}`, entity: "medicine_order", entityId: orderId, meta: { dueAt, at, ...(secondBy ? { secondBy } : {}) } } });
  return row;
}

export const correctDoseInput = z.object({ outcome: z.enum(["GIVEN", "WITHHELD", "REFUSED", "NOT_DONE"]), at: z.coerce.date().optional(), dose: words(1, 60).optional(), reason: words(3, 300).optional(), why: words(3, 300) })
  .refine((d) => d.outcome === "GIVEN" || d.outcome === "NOT_DONE" || !!d.reason, { message: "Say why the dose was not given", path: ["reason"] });

// ───────────── what is due ─────────────

export interface DueDose { orderId: string; admissionId: string | null; name: string; dose: string; route: string; dueAt: Date; state: "NEXT" | "DUE" | "LATE"; secondCheck: boolean; instructions: string | null }
const LOOK_BACK = 24 * 3_600_000;
/** Doses nobody has answered for: the last 24 hours, and what comes in the next `aheadMinutes`. */
export async function dueDoses(tx: TenantTx, tenantId: string, admissionIds: string[], aheadMinutes = 60, now = new Date()): Promise<DueDose[]> {
  if (!admissionIds.length) return [];
  const settings = await getWardSettings(tx, tenantId), from = new Date(now.getTime() - LOOK_BACK), to = new Date(now.getTime() + aheadMinutes * 60_000);
  const orders = await tx.medicineOrder.findMany({ where: { admissionId: { in: admissionIds }, kind: { not: "PRN" }, OR: [{ stoppedAt: null }, { stoppedAt: { gt: from } }], startAt: { lte: to } }, include: { doses: { where: { dueAt: { gte: from } } } } });
  return orders.flatMap((o) => {
    const answered = new Set(inForce(o.doses).filter((d) => d.outcome !== "NOT_DONE").map((d) => d.dueAt!.getTime()));
    return slotsBetween(o, from, to).filter((s) => !answered.has(s.getTime())).map((dueAt) => ({ orderId: o.id, admissionId: o.admissionId, name: o.name, dose: o.dose, route: o.route, dueAt, secondCheck: o.secondCheck, instructions: o.instructions, state: (dueAt > now ? "NEXT" : now.getTime() - dueAt.getTime() > settings.doseLateMinutes * 60_000 ? "LATE" : "DUE") as DueDose["state"] }));
  }).sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
}

type Full = MedicineOrder & { doses: MedicineDose[]; overrides?: { title: string; level: string; reason: string | null }[] };
/** The chart: each order in words, its slots in the window, and what was recorded in each. */
export function chartOf(orders: Full[], from: Date, to: Date, names: Map<string, string | null>, settings: WardSettings, now = new Date()) {
  const by = (id: string | null) => (id ? names.get(id) ?? null : null);
  return orders.map((o) => {
    const live = inForce(o.doses), was = new Map(o.doses.map((d) => [d.id, d]));
    const row = (d: MedicineDose) => ({ id: d.id, dueAt: d.dueAt, outcome: d.outcome, at: d.at, dose: d.dose, reason: d.reason, by: by(d.recordedBy), second: by(d.secondBy), corrected: d.correctsId ? { why: d.correctionReason, was: was.get(d.correctsId)?.outcome ?? null, wasAt: was.get(d.correctsId)?.at ?? null, wasBy: by(was.get(d.correctsId)?.recordedBy ?? null) } : null });
    const slots = slotsBetween(o, from, to).map((dueAt) => { const d = live.find((x) => x.dueAt?.getTime() === dueAt.getTime()); return { dueAt, dose: d ? row(d) : null, state: d && d.outcome !== "NOT_DONE" ? "DONE" : dueAt > now ? "NEXT" : now.getTime() - dueAt.getTime() > settings.doseLateMinutes * 60_000 ? "LATE" : "DUE" }; });
    const given = live.filter((d) => d.outcome === "GIVEN").sort((a, b) => b.at.getTime() - a.at.getTime());
    const lastDay = given.filter((d) => now.getTime() - d.at.getTime() < 86_400_000);
    const next = o.kind === "PRN" ? Math.max(0, o.prnGapMinutes && given[0] ? given[0].at.getTime() + o.prnGapMinutes * 60_000 : 0, lastDay.length >= (o.prnMaxPerDay ?? 0) ? (lastDay.at(-1)?.at.getTime() ?? 0) + 86_400_000 : 0) : 0;
    return {
      id: o.id, medicineId: o.medicineId, name: o.name, dose: o.dose, route: o.route, kind: o.kind, times: o.times, everyDays: o.everyDays, when: sayWhen(o), startAt: o.startAt, stopAt: o.stopAt, prnReason: o.prnReason, prnMaxPerDay: o.prnMaxPerDay, prnGapMinutes: o.prnGapMinutes, instructions: o.instructions, secondCheck: o.secondCheck,
      orderedBy: by(o.orderedBy), writtenBy: o.writtenBy === o.orderedBy ? null : by(o.writtenBy), createdAt: o.createdAt, replacesId: o.replacesId,
      stopped: o.stoppedAt ? { at: o.stoppedAt, by: by(o.stoppedBy), reason: o.stopReason } : null, active: !o.stoppedAt && !(o.stopAt && o.stopAt <= now) && !(o.kind === "ONCE" && live.some((d) => d.outcome !== "NOT_DONE")),
      overrides: o.overrides ?? [], slots, doses: live.filter((d) => d.at >= from || (d.dueAt && d.dueAt >= from)).sort((a, b) => b.at.getTime() - a.at.getTime()).map(row),
      lastGiven: given[0] ? { at: given[0].at, by: by(given[0].recordedBy) } : null, givenInDay: lastDay.length, nextAllowedAt: next > now.getTime() ? new Date(next) : null,
    };
  });
}
export const peopleIn = (orders: Full[]) => orders.flatMap((o) => [o.orderedBy, o.writtenBy, o.stoppedBy, ...o.doses.flatMap((d) => [d.recordedBy, d.secondBy])]);
