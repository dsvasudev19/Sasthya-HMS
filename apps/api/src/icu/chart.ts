import type { FastifyRequest } from "fastify";
import { FIELD, mismatch, whyNot, WARD_FIELDS } from "@hms/clinical-safety/icu";
import type { Admission, BedStay, Patient, TenantTx } from "@hms/db";
import { recordedAt } from "../deviceEntries";
import { staff } from "../guards";
import { closedStay, saveReadings, vitals, withdrawNote } from "../observations";
import { httpError } from "../util";
import { settleLimits } from "./limits";
import { getIcuSettings } from "./settings";

export type IcuStay = Admission & { patient: Pick<Patient, "id" | "dateOfBirth" | "gender">; stays: BedStay[] };
export const minute = (d: Date) => new Date(Math.floor(d.getTime() / 60_000) * 60_000);
const clock = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** The time an entry is for, once it is certain that the patient was here then, and in intensive care if the entry belongs to that chart. */
export function timeFor(a: IcuStay, given: Date | undefined, o: { intensive: boolean } = { intensive: true }): Date {
  const at = recordedAt(given) ?? new Date();
  if (a.status !== "ADMITTED" && !(a.status === "DISCHARGED" && given && a.dischargedAt && at < a.dischargedAt)) throw closedStay();
  if (at < a.admittedAt && minute(a.admittedAt) > at) throw httpError(400, "The time on this entry is before the patient was admitted");
  if (o.intensive && !a.stays.some((s) => s.intensive && minute(s.fromAt) <= at && (!s.toAt || at < s.toAt))) throw httpError(409, "The patient was not in an intensive care bed at that time", { code: "NOT_IN_ICU" });
  return at;
}

const isWard = new Set(WARD_FIELDS);
type Values = Record<string, number | string>;
export interface Written { readings: Map<string, string>; noteId: string | null }
/**
 * Writes one set of values for one time. Pulse, cuff pressure, breathing, saturation and temperature go to the ward's observations, with their score and
 * alerts; the rest to the hourly chart. A value that is already there is never written over: the person is told whose it is and can correct it.
 */
export async function writeValues(tx: TenantTx, req: FastifyRequest, a: IcuStay, when: Date, values: Values): Promise<Written> {
  const { tid: tenantId, sub } = staff(req), at = minute(when), fields = Object.keys(values), { sedation } = await getIcuSettings(tx, tenantId);
  const wrong = fields.flatMap((f) => { const message = whyNot(f, values[f]!); return message ? [{ field: f, message }] : []; });
  if (values["sedation"] !== undefined) { const s = Number(values["sedation"]); if (!sedation) wrong.push({ field: "sedation", message: "This hospital has not named its sedation scale yet" }); else if (s < sedation.low || s > sedation.high) wrong.push({ field: "sedation", message: `${sedation.name} goes from ${sedation.low} to ${sedation.high}` }); }
  const pair = mismatch(values);
  if (pair) wrong.push(pair);
  if (wrong.length) throw httpError(400, wrong[0]!.message, { code: "CHECK_VALUES", fields: wrong });

  const own = fields.filter((f) => !isWard.has(f)), ward = fields.filter((f) => isWard.has(f));
  const have = await tx.icuReading.findMany({ where: { admissionId: a.id, at, field: { in: own }, correctedBy: { is: null } } });
  const set = ward.length ? (await tx.admissionNote.findMany({ where: { admissionId: a.id, kind: "VITALS", withdrawn: false, correctedBy: { is: null }, OR: [{ recordedAt: { gte: at, lt: new Date(at.getTime() + 60_000) } }, { recordedAt: null, createdAt: { gte: at, lt: new Date(at.getTime() + 60_000) } }] }, orderBy: { createdAt: "desc" }, take: 1 }))[0] : undefined;
  const there = (set?.vitals ?? {}) as Values, taken = [...have.filter((r) => !r.withdrawn).map((r) => ({ field: r.field, by: r.recordedBy })), ...ward.filter((f) => there[f] !== undefined).map((f) => ({ field: f, by: set!.authorId }))];
  if (taken.length) {
    const who = new Map((await tx.identity.findMany({ where: { id: { in: taken.map((t) => t.by) } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
    throw httpError(409, `${taken.map((t) => FIELD.get(t.field)!.label).join(", ")} for ${clock(at)} ${taken.length > 1 ? "are" : "is"} already written down, by ${who.get(taken[0]!.by) ?? "a colleague"}. Correct what is there, or choose another time.`, { code: "ALREADY_THERE", fields: taken.map((t) => ({ field: t.field, message: "Already written down for this time" })) });
  }
  const out: Written = { readings: new Map(), noteId: null };
  for (const field of own) {
    const v = values[field]!, was = have.find((r) => r.field === field);
    const row = await tx.icuReading.create({ data: { tenantId, admissionId: a.id, field, ...(FIELD.get(field)!.choices ? { choice: String(v) } : { value: v as number }), at, recordedBy: sub, ...(was ? { correctsId: was.id, reason: "Entered again" } : {}) } })
      .catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "Somebody has just written this down. Look at the chart again.", { code: "ALREADY_THERE" }) : e; });
    out.readings.set(field, row.id);
  }
  if (ward.length) {
    const more = Object.fromEntries(ward.map((f) => [f, FIELD.get(f)!.choices ? String(values[f]) : values[f]]));
    // More than room air is oxygen; the early-warning score has to know.
    const fio2 = values["fio2"] as number | undefined, oxygen = there["oxygen"] === undefined && fio2 !== undefined ? { oxygen: fio2 > 21 } : {};
    const note = await saveReadings(tx, req, a, { vitals: vitals.parse({ ...there, ...oxygen, ...more }), at: set ? set.recordedAt ?? set.createdAt : at, ...(set ? { correctsId: set.id, reason: "More readings for this time" } : {}) });
    out.noteId = note.id;
  } else await settleLimits(tx, a);
  return out;
}

/** Corrects one value, or takes it out. Both entries stay. */
export async function correctValue(tx: TenantTx, req: FastifyRequest, a: IcuStay, o: { source: "ICU" | "WARD"; id: string; field: string; value: number | string | null; reason: string }): Promise<void> {
  if (a.billStatus === "BILLED" || (a.dischargedAt && Date.now() - a.dischargedAt.getTime() > 30 * 86_400_000)) throw httpError(409, "This stay is finished, so its chart can no longer be corrected");
  const no = o.value === null ? null : whyNot(o.field, o.value);
  if (no) throw httpError(400, no, { code: "CHECK_VALUES", fields: [{ field: o.field, message: no }] });
  const again = () => httpError(409, "Somebody has already corrected this. Look at the newest value.", { code: "ALREADY_CORRECTED" });
  if (o.source === "WARD") {
    const n = await tx.admissionNote.findFirst({ where: { id: o.id, admissionId: a.id, kind: "VITALS" }, include: { correctedBy: { select: { id: true } } } }), had = (n?.vitals ?? {}) as Values;
    if (!n || had[o.field] === undefined || !isWard.has(o.field)) throw httpError(404, "Entry not found");
    if (n.correctedBy) throw again();
    const { [o.field]: _old, ...rest } = had, next = o.value === null ? rest : { ...rest, [o.field]: o.value };
    if (!Object.keys(next).some((k) => k !== "oxygen")) await withdrawNote(tx, req, a, n, o.reason);
    else {
      const ok = vitals.safeParse(next);
      if (!ok.success) throw httpError(400, ok.error.issues[0]!.message, { code: "CHECK_VALUES" });
      await saveReadings(tx, req, a, { vitals: ok.data, at: n.recordedAt ?? n.createdAt, correctsId: n.id, reason: o.reason });
    }
    return;
  }
  const r = await tx.icuReading.findFirst({ where: { id: o.id, admissionId: a.id, field: o.field, withdrawn: false }, include: { correctedBy: { select: { id: true } } } });
  if (!r) throw httpError(404, "Entry not found");
  if (r.correctedBy) throw again();
  await tx.icuReading.create({ data: { tenantId: a.tenantId, admissionId: a.id, field: r.field, at: r.at, recordedBy: staff(req).sub, correctsId: r.id, reason: o.reason, ...(o.value === null ? { withdrawn: true } : FIELD.get(r.field)!.choices ? { choice: String(o.value) } : { value: o.value as number }) } })
    .catch((e) => { throw (e as { code?: string }).code === "P2002" ? again() : e; });
  await settleLimits(tx, a, [r.id]);
}
