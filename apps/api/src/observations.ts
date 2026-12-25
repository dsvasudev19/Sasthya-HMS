import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { ageOn, news2, RESPONSE, whyNoScore, type Level, type News2, type NoScore, type Observations, type Spo2Scale } from "@hms/clinical-safety/news2";
import type { Admission, AdmissionNote, DeteriorationAlert, ObservationPlan, Patient, TenantTx } from "@hms/db";
import { getWardSettings, remindersDue, tellWard, type OwnRange, type WardSettings } from "@hms/db/ward";
import { staff } from "./guards";
import { settleLimits, type Crossed } from "./icu/limits";
import { httpError } from "./util";

/**
 * Observations on the ward: what a set of readings scores, when the next set is due, and who has to come. Readings are only ever added; a mistake is
 * corrected by another entry. The score is worked out here, never on a phone or in a browser, and it supports the people at the bedside: it decides nothing.
 */

/** What a person can have, and what is plainly a slip of the finger. The limits catch typing mistakes; they say nothing about what is healthy. */
export const vitals = z.object({
  temperatureC: z.number().min(30).max(45).optional(), pulse: z.number().int().min(20).max(250).optional(), systolic: z.number().int().min(40).max(300).optional(),
  diastolic: z.number().int().min(20).max(200).optional(), spo2: z.number().int().min(50).max(100).optional(), respRate: z.number().int().min(4).max(80).optional(), painScore: z.number().int().min(0).max(10).optional(),
  /** Breathing extra oxygen when the saturation was read; how much is for the record only. */
  oxygen: z.boolean().optional(), oxygenLitres: z.number().min(0.1).max(80).optional(),
  acvpu: z.enum(["A", "C", "V", "P", "U"]).optional(), glucose: z.number().int().min(10).max(1000).optional(),
}).refine((v) => Object.values(v).some((x) => x !== undefined), "Enter at least one reading")
  .refine((v) => v.systolic === undefined || v.diastolic === undefined || v.systolic > v.diastolic, { message: "The upper pressure must be higher than the lower one", path: ["systolic"] })
  .refine((v) => v.oxygenLitres === undefined || v.oxygen === true, { message: "Say that the patient is on oxygen", path: ["oxygen"] });
export type Vitals = z.infer<typeof vitals>;

/** Kept with the readings, exactly as it was shown. */
export interface StoredScore extends Pick<News2, "scale" | "total" | "atLeast" | "level" | "points" | "missing"> {
  why: NoScore | null;
  /** Readings outside the hospital's own ranges, for people the score is not for. */
  outside: { reading: OwnRange["reading"]; side: "LOW" | "HIGH" }[];
}
export type Plan = Pick<ObservationPlan, "spo2Scale" | "pregnant" | "intervalMinutes" | "intervalLevel" | "reason" | "setBy" | "createdAt"> | null;

const NOTHING = { points: {}, missing: [], total: null, atLeast: 0, level: 0 as Level };
const monthsOld = (born: Date, on: Date) => (on.getUTCFullYear() - born.getUTCFullYear()) * 12 + on.getUTCMonth() - born.getUTCMonth() - (on.getUTCDate() < born.getUTCDate() ? 1 : 0);

export function scoreOf(v: Observations & { diastolic?: number }, p: { dateOfBirth: Date | null; gender: string | null }, plan: Plan, s: WardSettings, at: Date): StoredScore {
  const scale = (plan?.spo2Scale === 2 ? 2 : 1) as Spo2Scale, why = whyNoScore({ ...p, pregnant: plan?.pregnant ?? null }, at);
  if (why !== "UNDER_16" && why !== "PREGNANT") return { ...news2(v, scale), ...(why ? { total: null } : {}), why, outside: [] };
  const months = p.dateOfBirth ? monthsOld(p.dateOfBirth, at) : null;
  const outside = s.ranges.filter((r) => (r.group === "PREGNANCY" ? why === "PREGNANT" : why === "UNDER_16" && months !== null && months >= (r.fromMonths ?? 0) && months < (r.toMonths ?? 192))).flatMap((r): StoredScore["outside"] => {
    const n = v[r.reading];
    return n === undefined ? [] : r.low !== undefined && n < r.low ? [{ reading: r.reading, side: "LOW" }] : r.high !== undefined && n > r.high ? [{ reading: r.reading, side: "HIGH" }] : [];
  });
  return { ...NOTHING, scale, why, outside };
}

/** A set that leaves nothing to chase: every reading of the score is there, or the score does not apply to this patient. */
const isComplete = (s: StoredScore | null) => !s || (s.missing.length === 0 && s.why !== "ASK_PREGNANCY" && s.why !== "AGE_UNKNOWN");
const gapFor = (score: StoredScore | null, s: WardSettings) => {
  const e = s.everyMinutes;
  if (!score || score.why === "UNDER_16" || score.why === "PREGNANT") return e.unscored;
  return [e.none, e.low, e.urgent, e.urgent, e.high][score.level]!;
};

export interface Seen { at: Date; score: StoredScore | null }
export interface Due { dueAt: Date; state: "OK" | "DUE" | "LATE"; everyMinutes: number | null; continuous: boolean; /** The interval came from a doctor's plan. */ planned: boolean; why: "NEVER" | "INCOMPLETE" | null }
/**
 * When the next set is due: counted from the last complete one. An incomplete set does not buy time, but one that already scores high shortens the wait.
 * A doctor's interval holds only while the patient is no worse than when it was chosen.
 */
export function nextDue(o: { admittedAt: Date; latest: Seen | null; complete: Seen | null; plan: Plan; settings: WardSettings }, now = new Date()): Due {
  const state = (d: Date) => (d > now ? "OK" : now.getTime() - d.getTime() > o.settings.lateAfterMinutes * 60_000 ? "LATE" : "DUE") as Due["state"];
  if (!o.latest) return { dueAt: o.admittedAt, state: state(o.admittedAt), everyMinutes: null, continuous: false, planned: false, why: "NEVER" };
  const level = o.latest.score?.level ?? 0;
  const planned = !!o.plan?.intervalMinutes && level <= (o.plan.intervalLevel ?? 0);
  const every = planned ? o.plan!.intervalMinutes! : gapFor(o.latest.score, o.settings);
  const from = (s: Seen, m: number) => new Date(s.at.getTime() + m * 60_000);
  const continuous = level === 4;
  if (o.complete && o.complete.at.getTime() === o.latest.at.getTime()) { const dueAt = from(o.latest, every); return { dueAt, state: state(dueAt), everyMinutes: every, continuous, planned, why: null }; }
  const byComplete = o.complete ? from(o.complete, planned ? every : gapFor(o.complete.score, o.settings)) : o.latest.at;
  const byLatest = from(o.latest, every);
  const dueAt = level >= 2 && byLatest < byComplete ? byLatest : byComplete;
  return { dueAt, state: state(dueAt), everyMinutes: every, continuous, planned, why: "INCOMPLETE" };
}

export const latestPlan = (tx: TenantTx, admissionId: string) => tx.observationPlan.findFirst({ where: { admissionId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });

/** The newest set, and the newest complete one, of each stay. Entries that were corrected or withdrawn do not count. */
export async function lastSeen(tx: TenantTx, admissionIds: string[]): Promise<Map<string, { latest: Seen & { id: string; vitals: Vitals }; complete: Seen | null }>> {
  if (admissionIds.length === 0) return new Map();
  type Row = { id: string; admission_id: string; at: Date; score: StoredScore | null; vitals: Vitals };
  const pick = (onlyComplete: boolean) => tx.$queryRaw<Row[]>`
    SELECT DISTINCT ON (n.admission_id) n.id, n.admission_id, COALESCE(n.recorded_at, n.created_at) AS at, n.score, n.vitals FROM hms.admission_notes n
     WHERE n.admission_id = ANY(${admissionIds}::uuid[]) AND n.kind = 'VITALS' AND NOT n.withdrawn AND NOT EXISTS (SELECT 1 FROM hms.admission_notes c WHERE c.tenant_id = n.tenant_id AND c.corrects_id = n.id)
       AND (NOT ${onlyComplete} OR n.score IS NULL OR (jsonb_array_length(n.score->'missing') = 0 AND COALESCE(n.score->>'why', '') NOT IN ('ASK_PREGNANCY', 'AGE_UNKNOWN')))
     ORDER BY n.admission_id, at DESC, n.id DESC`;
  const complete = new Map((await pick(true)).map((r) => [r.admission_id, r]));
  return new Map((await pick(false)).map((r) => { const c = complete.get(r.admission_id); return [r.admission_id, { latest: { id: r.id, at: r.at, score: r.score, vitals: r.vitals }, complete: c ? { at: c.at, score: c.score } : null }]; }));
}

type Stay = Admission & { patient: Pick<Patient, "dateOfBirth" | "gender"> };
/** Holds the stay, so that two sets saved at the same moment settle one after the other who is asked to come. */
export async function holdStay(tx: TenantTx, admissionId: string): Promise<void> { await tx.$queryRaw`SELECT id FROM hms.admissions WHERE id = ${admissionId}::uuid FOR NO KEY UPDATE`; }

/** Scores a set of readings and raises, replaces or leaves an alert. `replaced` is the entry this one corrects. */
export async function saveReadings(tx: TenantTx, req: FastifyRequest, a: Stay, o: { vitals: Vitals; at: Date | null; correctsId?: string; reason?: string }): Promise<AdmissionNote> {
  const { tid: tenantId, sub } = staff(req);
  await holdStay(tx, a.id);
  const settings = await getWardSettings(tx, tenantId), when = o.at ?? new Date();
  const score = scoreOf(o.vitals, a.patient, await latestPlan(tx, a.id), settings, when);
  const note = await tx.admissionNote.create({ data: { tenantId, admissionId: a.id, kind: "VITALS", vitals: o.vitals as never, score: JSON.parse(JSON.stringify(score)) as never, recordedAt: o.at, authorId: sub, correctsId: o.correctsId, reason: o.reason } });
  await settleAlert(tx, a, note.id, score, when, o.correctsId);
  await settleLimits(tx, a, o.correctsId ? [o.correctsId] : []);
  return note;
}

async function settleAlert(tx: TenantTx, a: Admission, noteId: string, score: StoredScore, at: Date, correctsId?: string): Promise<void> {
  const open = await tx.deteriorationAlert.findFirst({ where: { admissionId: a.id, status: "OPEN", kind: "SCORE" } });
  const newest = (await lastSeen(tx, [a.id])).get(a.id)?.latest;
  // An older set that arrives late changes nobody's day: what counts is the newest one. Correcting the set an alert came from settles that alert again.
  if (a.status !== "ADMITTED" || (newest && newest.id !== noteId && open?.noteId !== correctsId)) return;
  if (score.level < 2) {
    if (open && correctsId && open.noteId === correctsId) await tx.deteriorationAlert.update({ where: { id: open.id }, data: { status: "SUPERSEDED" } });
    return; // looking better does not answer an alert: a person does
  }
  if (!open) {
    const last = await tx.deteriorationAlert.findFirst({ where: { admissionId: a.id, status: "ACKNOWLEDGED", kind: "SCORE" }, orderBy: { acknowledgedAt: "desc" } });
    // Somebody has come already and it is no worse: the next observations stay due, but nobody is called again for the same thing.
    if (last && last.level >= score.level && last.score >= score.atLeast && !(await tx.admissionNote.count({ where: { admissionId: a.id, kind: "VITALS", createdAt: { gt: last.raisedAt }, withdrawn: false, correctedBy: { is: null }, score: { path: ["level"], lt: 2 } } }))) return;
  } else await tx.deteriorationAlert.update({ where: { id: open.id }, data: { status: "SUPERSEDED" } });
  const settings = await getWardSettings(tx, a.tenantId), since = open?.since ?? new Date();
  const alert = await tx.deteriorationAlert.create({ data: { tenantId: a.tenantId, branchId: a.branchId, admissionId: a.id, noteId, level: score.level, score: score.atLeast, complete: score.total !== null, since, reminders: remindersDue(since, settings.remindMinutes) } });
  if (!open || score.level > open.level) await tellWard(tx, a.tenantId, { id: alert.id, branchId: a.branchId, level: alert.level, doctorId: a.doctorId }, 0);
}

/** Takes an entry out: it was for another patient, or should not have been made. It stays readable with the reason. */
export async function withdrawNote(tx: TenantTx, req: FastifyRequest, a: Admission, n: AdmissionNote, reason: string): Promise<AdmissionNote> {
  await holdStay(tx, a.id);
  const made = await tx.admissionNote.create({ data: { tenantId: a.tenantId, admissionId: a.id, kind: n.kind, authorId: staff(req).sub, correctsId: n.id, reason, withdrawn: true, recordedAt: n.recordedAt ?? n.createdAt } });
  if (n.kind === "VITALS") {
    await tx.deteriorationAlert.updateMany({ where: { admissionId: a.id, status: "OPEN", noteId: n.id }, data: { status: "SUPERSEDED" } });
    // The set before it is the newest again, and may itself need someone.
    const s = (await lastSeen(tx, [a.id])).get(a.id)?.latest;
    if (s?.score && s.score.level >= 2 && !(await tx.deteriorationAlert.count({ where: { admissionId: a.id, noteId: s.id, status: "ACKNOWLEDGED" } }))) await settleAlert(tx, a, s.id, s.score, s.at);
    await settleLimits(tx, a, [n.id]);
  }
  return made;
}

/** Everything a board or a chart needs to say how a patient is doing and what is due. */
export interface Watch { plan: Plan; latest: { id: string; at: Date; score: StoredScore | null; vitals: Vitals } | null; due: Due; alert: AlertView | null }
export type AlertView = Pick<DeteriorationAlert, "id" | "level" | "score" | "complete" | "since" | "raisedAt"> & { reminders: number; overdue: boolean; kind: "SCORE" | "LIMIT"; /** Which readings lie outside which limit, for a LIMIT alert. */ crossed: Crossed[] };
export const alertView = (x: DeteriorationAlert, s: WardSettings, now = new Date()): AlertView => { const n = remindersDue(x.since, s.remindMinutes, now); return { id: x.id, level: x.level, score: x.score, complete: x.complete, since: x.since, raisedAt: x.raisedAt, reminders: n, overdue: n > 0, kind: x.kind as AlertView["kind"], crossed: (x.detail as Crossed[] | null) ?? [] }; };

export async function watch(tx: TenantTx, tenantId: string, stays: Pick<Admission, "id" | "admittedAt">[], now = new Date()): Promise<Map<string, Watch>> {
  const ids = stays.map((s) => s.id);
  if (ids.length === 0) return new Map();
  const settings = await getWardSettings(tx, tenantId), seen = await lastSeen(tx, ids);
  const plans = new Map((await tx.observationPlan.findMany({ where: { admissionId: { in: ids } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map((p) => [p.admissionId, p]));
  // One of each kind can be open. The score comes first: it is what these screens are about.
  const alerts = new Map((await tx.deteriorationAlert.findMany({ where: { admissionId: { in: ids }, status: "OPEN" }, orderBy: { kind: "asc" } })).map((x) => [x.admissionId, x]));
  return new Map(stays.map((s) => {
    const v = seen.get(s.id), plan = plans.get(s.id) ?? null, x = alerts.get(s.id);
    return [s.id, { plan, latest: v?.latest ?? null, due: nextDue({ admittedAt: s.admittedAt, latest: v?.latest ?? null, complete: v?.complete ?? null, plan, settings }, now), alert: x ? alertView(x, settings, now) : null }];
  }));
}

export { ageOn, isComplete, RESPONSE };
export const closedStay = () => httpError(409, "This admission is closed");
