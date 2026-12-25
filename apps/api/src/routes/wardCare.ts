import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { NEWS2_CREDIT, RESPONSE } from "@hms/clinical-safety/news2";
import { withTenant, type Admission, type PrismaClient, type TenantTx } from "@hms/db";
import { getWardSettings, saveWardSettings } from "@hms/db/ward";
import { hasPermission, inScope, may, need } from "../authz";
import { onceFromPhone, recordedAt } from "../deviceEntries";
import { featureGate } from "../gates";
import { staff, staffGuard, todayIst } from "../guards";
import { closedStay, alertView, holdStay, latestPlan, lastSeen, saveReadings, vitals, watch, withdrawNote, type StoredScore } from "../observations";
import { noteView } from "../patients";
import { dueDoses } from "../wardMedicines";
import { hourly, infusionsOf } from "../icu/fluids";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const minutes = (max: number, min = 5) => z.number().int().min(min).max(max);
/** The longest gaps are the RCP's own (NEWS2 report, chart 4). A hospital may only ask for observations more often. */
const settingsInput = z.object({
  everyMinutes: z.object({ none: minutes(RESPONSE[0].everyMinutes, 30), low: minutes(RESPONSE[1].everyMinutes, 30), urgent: minutes(RESPONSE[3].everyMinutes), high: minutes(RESPONSE[4].everyMinutes), unscored: minutes(720, 15) }),
  lateAfterMinutes: minutes(120, 0), remindMinutes: minutes(120), doseLateMinutes: minutes(240, 15), secondCheck: z.enum(["ASKED", "LISTED", "ALL"]), secondCheckMedicines: z.array(z.string().trim().min(3).max(60)).max(60), fluidDayStartsAt: z.number().int().min(0).max(23),
  ranges: z.array(z.object({ group: z.enum(["CHILD", "PREGNANCY"]), fromMonths: z.number().int().min(0).max(191).optional(), toMonths: z.number().int().min(1).max(192).optional(), reading: z.enum(["respRate", "spo2", "systolic", "diastolic", "pulse", "temperatureC"]), low: z.number().min(0).max(400).optional(), high: z.number().min(0).max(400).optional() })
    .refine((r) => r.low !== undefined || r.high !== undefined, "Give a lower or an upper limit").refine((r) => r.low === undefined || r.high === undefined || r.low < r.high, "The lower limit must be below the upper one").refine((r) => r.group === "PREGNANCY" || (r.fromMonths ?? 0) < (r.toMonths ?? 192), "The age range is the wrong way round")).max(60),
});
const FLUIDS = { IN: ["ORAL", "IV", "BLOOD", "TUBE_FEED", "OTHER"], OUT: ["URINE", "VOMIT", "DRAIN", "STOOL", "ASPIRATE", "OTHER"] } as const;
const ml = z.number().int().min(1).max(10_000, "That is more than ten litres. Check the number.");
const why = z.string().trim().min(3, "Say what was wrong").max(300);
/** What the ward has to finish before someone leaves. The words are on the screen; the keys are what is stored. */
export const WARD_CHECKS = ["medicines", "lines", "papers", "belongings"] as const;

/** The day-to-day care of someone in a bed: observations, alerts, fluids, handover and getting ready to go home. Gated as the "ipd" feature. */
export default async function wardCareRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "ipd");
  const read = { preHandler: [gate, staffGuard("ipd:read"), staffGuard("clinical:read")] };
  const nurse = { preHandler: [gate, staffGuard("vitals:write")], config: { care: "always" as const } };
  const either = { preHandler: [gate, staffGuard("vitals:write", "clinical:write")], config: { care: "always" as const } };
  const names = async (ids: (string | null | undefined)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
  const stay = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const a = await tx.admission.findFirst({ where: { id, ...inScope(req) }, include: { patient: { select: { id: true, dateOfBirth: true, gender: true } } } });
    if (!a) throw httpError(404, "Admission not found");
    return a;
  };
  /** Something noted at the bedside before the patient left still belongs in the record, even if it arrives just after. */
  const openFor = (a: Admission, at?: Date) => {
    if (a.status !== "ADMITTED" && !(a.status === "DISCHARGED" && at && a.dischargedAt && at < a.dischargedAt)) throw closedStay();
    if (at && at < a.admittedAt) throw httpError(400, "The time on this entry is before the patient was admitted");
  };
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, id: string, meta?: object) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity: "admission", entityId: id, meta } });

  // ── what the hospital decides ──
  app.get("/ipd/settings", { preHandler: [gate, staffGuard("ipd:read")] }, async (req) => ({ ...(await withTenant(db, staff(req).tid, (tx) => getWardSettings(tx, staff(req).tid))), credit: NEWS2_CREDIT }));
  app.put("/ipd/settings", { preHandler: [gate, staffGuard("ipd:manage")], config: { care: "normal" } }, async (req) => {
    const s = settingsInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    await withTenant(db, tenantId, async (tx) => {
      const before = await getWardSettings(tx, tenantId);
      await saveWardSettings(tx, tenantId, s);
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "ipd.settings", entity: "settings", meta: JSON.parse(JSON.stringify({ before, after: s })) } });
    });
    return { ...s, credit: NEWS2_CREDIT };
  });

  // ── observations ──
  app.get("/ipd/admissions/:id/observations", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(60).default(3) }).parse(req.query);
    const out = await withTenant(db, staff(req).tid, async (tx) => {
      const a = await stay(tx, req, id), since = new Date((a.dischargedAt ?? new Date()).getTime() - days * 86_400_000);
      const rows = (await tx.admissionNote.findMany({ where: { admissionId: id, kind: "VITALS", withdrawn: false, correctedBy: { is: null }, OR: [{ recordedAt: { gte: since } }, { recordedAt: null, createdAt: { gte: since } }] }, include: { corrects: { select: { vitals: true, authorId: true, createdAt: true } } }, orderBy: { createdAt: "asc" }, take: 1000 }));
      const alerts = await tx.deteriorationAlert.findMany({ where: { admissionId: id, status: { in: ["OPEN", "ACKNOWLEDGED"] } }, orderBy: { raisedAt: "desc" }, take: 30 });
      const plans = await tx.observationPlan.findMany({ where: { admissionId: id }, orderBy: { createdAt: "desc" }, take: 20 });
      const w = (await watch(tx, staff(req).tid, [a])).get(id)!, settings = await getWardSettings(tx, staff(req).tid);
      return { a, rows, alerts, plans, w, settings };
    });
    const who = await names([...out.rows.flatMap((r) => [r.authorId, r.corrects?.authorId]), ...out.alerts.map((x) => x.acknowledgedBy), ...out.plans.map((p) => p.setBy)]);
    return {
      sets: out.rows.map((r) => ({ id: r.id, at: r.recordedAt ?? r.createdAt, vitals: r.vitals, score: r.score, by: who.get(r.authorId) ?? null, corrected: r.corrects ? { reason: r.reason, was: r.corrects.vitals, wasBy: who.get(r.corrects.authorId) ?? null } : null })).sort((x, y) => x.at.getTime() - y.at.getTime()),
      watch: out.a.status === "ADMITTED" ? out.w : { ...out.w, due: null }, plans: out.plans.map((p) => ({ ...p, by: who.get(p.setBy) ?? null })),
      alerts: out.alerts.map((x) => ({ ...alertView(x, out.settings), status: x.status, acknowledged: x.acknowledgedAt ? { at: x.acknowledgedAt, by: who.get(x.acknowledgedBy!) ?? null, action: x.actionTaken } : null })),
      settings: { ranges: out.settings.ranges, everyMinutes: out.settings.everyMinutes }, credit: NEWS2_CREDIT,
      may: { plan: may(req, "clinical:write"), record: may(req, "vitals:write") },
    };
  });

  // Whether the patient is pregnant is a fact a nurse can write down. The oxygen scale and the interval are decisions for a doctor, with the reason.
  app.post("/ipd/admissions/:id/plan", either, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ spo2Scale: z.union([z.literal(1), z.literal(2)]).optional(), pregnant: z.boolean().optional(), intervalMinutes: z.number().int().min(5).max(720).nullable().optional(), reason: z.string().trim().min(3).max(300).optional() })
      .refine((x) => x.spo2Scale !== undefined || x.pregnant !== undefined || x.intervalMinutes !== undefined, "Nothing to change").parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const a = await stay(tx, req, id);
      openFor(a);
      await holdStay(tx, id);
      const was = await latestPlan(tx, id), scale = i.spo2Scale ?? was?.spo2Scale ?? 1;
      const clinical = (i.spo2Scale !== undefined && i.spo2Scale !== (was?.spo2Scale ?? 1)) || i.intervalMinutes !== undefined;
      if (clinical) { await need(req, "clinical:write"); if (!i.reason) throw httpError(400, "Write the reason: it goes in the record"); }
      const level = (await lastSeen(tx, [id])).get(id)?.latest.score?.level ?? 0;
      const interval = i.intervalMinutes === undefined ? { intervalMinutes: was?.intervalMinutes ?? null, intervalLevel: was?.intervalLevel ?? null } : { intervalMinutes: i.intervalMinutes, intervalLevel: i.intervalMinutes === null ? null : level };
      const plan = await tx.observationPlan.create({ data: { tenantId: a.tenantId, admissionId: id, spo2Scale: scale, pregnant: i.pregnant ?? was?.pregnant ?? null, ...interval, reason: i.reason ?? (clinical ? undefined : was?.reason), setBy: staff(req).sub } });
      await audit(tx, req, "ipd.observation_plan", id, { spo2Scale: plan.spo2Scale, pregnant: plan.pregnant, intervalMinutes: plan.intervalMinutes });
      return plan;
    }));
  });

  // A mistake is corrected beside the original, by whoever may write that kind of entry.
  app.post("/ipd/admissions/:id/notes/:noteId/correct", either, async (req, reply) => {
    const { id, noteId } = z.object({ id: z.string().uuid(), noteId: z.string().uuid() }).parse(req.params);
    const i = z.object({ reason: why, vitals: vitals.optional(), text: z.string().trim().min(1).max(2000).optional(), withdraw: z.boolean().default(false) }).parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const a = await stay(tx, req, id), n = await tx.admissionNote.findFirst({ where: { id: noteId, admissionId: id } });
      if (!n) throw httpError(404, "Entry not found");
      if (["ROUND", "ORDER"].includes(n.kind)) await need(req, "clinical:write"); else if (!(n.kind === "NOTE" && may(req, "clinical:write"))) await need(req, "vitals:write");
      if (a.billStatus === "BILLED" || (a.dischargedAt && Date.now() - a.dischargedAt.getTime() > 30 * 86_400_000)) throw httpError(409, "This stay is finished, so its chart can no longer be corrected");
      if (n.withdrawn || (await tx.admissionNote.count({ where: { correctsId: noteId } }))) throw httpError(409, "This entry was already corrected. Correct the newer one.");
      try {
        if (i.withdraw) return await withdrawNote(tx, req, a, n, i.reason);
        if (n.kind === "VITALS") { if (!i.vitals) throw httpError(400, "Enter the right readings"); return await saveReadings(tx, req, a, { vitals: i.vitals, at: n.recordedAt ?? n.createdAt, correctsId: n.id, reason: i.reason }); }
        if (!i.text) throw httpError(400, "Write the note as it should be");
        return await tx.admissionNote.create({ data: { tenantId: a.tenantId, admissionId: id, kind: n.kind, text: i.text, authorId: staff(req).sub, correctsId: n.id, reason: i.reason, recordedAt: n.recordedAt ?? n.createdAt } });
      } catch (e) { throw (e as { code?: string }).code === "P2002" ? httpError(409, "Someone else has just corrected this entry") : e; }
    }));
  });

  // ── who has to come ──
  app.get("/ipd/alerts", read, async (req) => {
    const rows = await withTenant(db, staff(req).tid, async (tx) => {
      const s = await getWardSettings(tx, staff(req).tid);
      return (await tx.deteriorationAlert.findMany({ where: { status: "OPEN", ...inScope(req) }, include: { admission: { select: { id: true, admissionNo: true, doctorId: true, patient: { select: { fullName: true, patientNo: true } }, bed: { select: { code: true, ward: { select: { id: true, name: true } } } } } }, note: { select: { vitals: true, score: true, recordedAt: true, createdAt: true } } }, orderBy: [{ level: "desc" }, { since: "asc" }], take: 200 }))
        .map((x) => ({ ...alertView(x, s), admissionId: x.admissionId, admission: x.admission, vitals: x.note?.vitals ?? null, points: (x.note?.score as StoredScore | null)?.points ?? {}, mine: x.admission.doctorId === staff(req).sub }));
    });
    const who = await names(rows.map((r) => r.admission.doctorId));
    return rows.map((r) => ({ ...r, doctorName: who.get(r.admission.doctorId) ?? null }));
  });
  app.post("/ipd/alerts/:id/acknowledge", either, async (req) => {
    const { id } = idParam.parse(req.params);
    const { action } = z.object({ action: z.string().trim().min(3, "Say what you did").max(500) }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const x = await tx.deteriorationAlert.findFirst({ where: { id, ...inScope(req) } });
      if (!x) throw httpError(404, "Alert not found");
      const done = await tx.deteriorationAlert.updateMany({ where: { id, status: "OPEN" }, data: { status: "ACKNOWLEDGED", acknowledgedBy: staff(req).sub, acknowledgedAt: new Date(), actionTaken: action } });
      if (done.count !== 1) throw httpError(409, x.status === "SUPERSEDED" ? "Newer readings have replaced this alert. Look at the patient again." : "Someone has already answered this alert", { code: "ALREADY_ANSWERED" });
      await audit(tx, req, "ipd.alert_acknowledge", x.admissionId, { alertId: id, level: x.level, score: x.score, action });
      return { ok: true };
    });
  });

  // ── the round: what is due now, for one ward or for all ──
  app.get("/ipd/round", read, async (req) => {
    const q = z.object({ wardId: z.string().uuid().optional(), ahead: z.coerce.number().int().min(0).max(720).default(60) }).parse(req.query);
    const tenantId = staff(req).tid;
    const rows = await withTenant(db, tenantId, async (tx) => {
      const stays = await tx.admission.findMany({ where: { ...inScope(req), status: "ADMITTED", ...(q.wardId ? { bed: { wardId: q.wardId } } : {}) }, include: { patient: { select: { id: true, fullName: true, patientNo: true, allergies: true, allergyStatus: true } }, bed: { select: { code: true, ward: { select: { id: true, name: true } } } } } });
      const w = await watch(tx, tenantId, stays), doses = await dueDoses(tx, tenantId, stays.map((s) => s.id), q.ahead);
      return stays.map((s) => ({ id: s.id, admissionNo: s.admissionNo, patient: s.patient, ward: s.bed?.ward ?? null, bed: s.bed?.code ?? null, watch: w.get(s.id)!, doses: doses.filter((d) => d.admissionId === s.id) }));
    });
    return rows.sort((a, b) => (a.ward?.name ?? "").localeCompare(b.ward?.name ?? "") || (a.bed ?? "").localeCompare(b.bed ?? "", "en", { numeric: true }));
  });

  // ── fluids ──
  const dayOf = (day: string, hour: number) => { const from = new Date(`${day}T${String(hour).padStart(2, "0")}:00:00+05:30`); return { from, to: new Date(from.getTime() + 86_400_000) }; };
  app.get("/ipd/admissions/:id/fluids", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const q = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query);
    const { rows, s, day, week, runs } = await withTenant(db, staff(req).tid, async (tx) => {
      const a = await stay(tx, req, id), s = await getWardSettings(tx, staff(req).tid);
      // Before the chart's day begins, it is still yesterday's chart.
      const day = q.day ?? new Date((a.dischargedAt ?? new Date()).getTime() + 19_800_000 - s.fluidDayStartsAt * 3_600_000).toISOString().slice(0, 10);
      const { from, to } = dayOf(day, s.fluidDayStartsAt), weekFrom = new Date(to.getTime() - 7 * 86_400_000);
      const live = { admissionId: id, correctedBy: { is: null }, OR: [{ ml: { gt: 0 } }, { measuredZero: true }] };
      return { day, s, runs: await infusionsOf(tx, [id]), rows: await tx.fluidEntry.findMany({ where: { ...live, at: { gte: from, lt: to } }, include: { corrects: { select: { ml: true, recordedBy: true } } }, orderBy: { at: "desc" } }), week: await tx.fluidEntry.findMany({ where: { ...live, at: { gte: weekFrom, lt: to } }, select: { at: true, direction: true, ml: true } }) };
    });
    const who = await names(rows.map((r) => r.recordedBy)), { from, to } = dayOf(day, s.fluidDayStartsAt);
    const sum = (list: { direction: string; ml: number }[], d: string) => list.filter((r) => r.direction === d).reduce((n, r) => n + r.ml, 0);
    // What the pumps gave is worked out from their rates (intensive care). It counts as intake here too, so that no two screens disagree.
    const pumped = (a: Date, b: Date) => Math.round(runs.reduce((n, r) => n + hourly(r.steps, a, b), 0)), infusedMl = pumped(from, to), inMl = sum(rows, "IN") + infusedMl;
    return {
      day, from, to, infusedMl, startsAt: s.fluidDayStartsAt, entries: rows.map((r) => ({ id: r.id, direction: r.direction, kind: r.kind, ml: r.ml, at: r.at, note: r.note, by: who.get(r.recordedBy) ?? null, corrected: r.corrects ? { reason: r.correctionReason, was: r.corrects.ml } : null })),
      inMl, outMl: sum(rows, "OUT"), balanceMl: inMl - sum(rows, "OUT"),
      days: Array.from({ length: 7 }, (_, n) => { const f = new Date(from.getTime() - (6 - n) * 86_400_000), list = week.filter((r) => r.at >= f && r.at.getTime() < f.getTime() + 86_400_000); return { day: new Date(f.getTime() + 19_800_000).toISOString().slice(0, 10), inMl: sum(list, "IN") + pumped(f, new Date(f.getTime() + 86_400_000)), outMl: sum(list, "OUT") }; }).filter((d, n) => n === 6 || d.inMl || d.outMl),
    };
  });
  const fluid = z.object({ direction: z.enum(["IN", "OUT"]), kind: z.string(), ml, at: z.coerce.date().optional(), note: z.string().trim().max(200).optional() })
    .refine((f) => (FLUIDS[f.direction] as readonly string[]).includes(f.kind), { message: "Choose what it was", path: ["kind"] });
  app.post("/ipd/admissions/:id/fluids", nurse, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = fluid.parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, (tx) => onceFromPhone(tx, req, "FLUID", { recordedAt: i.at }, async () => {
      const at = recordedAt(i.at), a = await stay(tx, req, id);
      openFor(a, at);
      return tx.fluidEntry.create({ data: { tenantId: a.tenantId, admissionId: id, direction: i.direction, kind: i.kind, ml: i.ml, at: at ?? new Date(), note: i.note, recordedBy: staff(req).sub } });
    }, (fid) => tx.fluidEntry.findUniqueOrThrow({ where: { id: fid } }))));
  });
  app.post("/ipd/fluids/:id/correct", nurse, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ ml: z.number().int().min(0).max(10_000), reason: why }).parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const f = await tx.fluidEntry.findFirst({ where: { id, admission: { ...inScope(req) } }, include: { admission: true, correctedBy: { select: { id: true } } } });
      if (!f) throw httpError(404, "Entry not found");
      openFor(f.admission, f.at);
      if (f.correctedBy) throw httpError(409, "This entry was already corrected. Correct the newer one.");
      return tx.fluidEntry.create({ data: { tenantId: f.tenantId, admissionId: f.admissionId, direction: f.direction, kind: f.kind, ml: i.ml, at: f.at, note: f.note, recordedBy: staff(req).sub, correctsId: f.id, correctionReason: i.reason } })
        .catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "Someone else has just corrected this entry") : e; });
    }));
  });

  // ── handover ──
  app.get("/ipd/admissions/:id/handovers", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const rows = await withTenant(db, staff(req).tid, async (tx) => { await stay(tx, req, id); return tx.shiftHandover.findMany({ where: { admissionId: id }, orderBy: { createdAt: "desc" }, take: 60 }); });
    const who = await names(rows.flatMap((r) => [r.givenBy, r.takenBy]));
    return rows.map((r) => ({ id: r.id, shift: r.shift, shiftDate: r.shiftDate.toISOString().slice(0, 10), situation: r.situation, watchFor: r.watchFor, toDo: r.toDo, createdAt: r.createdAt, by: who.get(r.givenBy) ?? null, mine: r.givenBy === staff(req).sub, taken: r.takenAt ? { at: r.takenAt, by: who.get(r.takenBy!) ?? null } : null }));
  });
  app.post("/ipd/admissions/:id/handovers", nurse, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ shift: z.enum(["MORNING", "EVENING", "NIGHT"]), situation: z.string().trim().min(3).max(1500), watchFor: z.string().trim().max(1000).optional(), toDo: z.string().trim().max(1000).optional() }).parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, (tx) => onceFromPhone(tx, req, "HANDOVER", {}, async () => {
      const a = await stay(tx, req, id);
      openFor(a);
      // A night shift that ends in the morning belongs to the day it began.
      const day = i.shift === "NIGHT" ? new Date(Date.now() + 19_800_000 - 12 * 3_600_000).toISOString().slice(0, 10) : todayIst();
      return tx.shiftHandover.create({ data: { tenantId: a.tenantId, admissionId: id, shift: i.shift, shiftDate: new Date(day), situation: i.situation, watchFor: i.watchFor || null, toDo: i.toDo || null, givenBy: staff(req).sub } });
    }, (hid) => tx.shiftHandover.findUniqueOrThrow({ where: { id: hid } }))));
  });
  app.post("/ipd/handovers/:id/take", nurse, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const h = await tx.shiftHandover.findFirst({ where: { id, admission: { ...inScope(req) } } });
      if (!h) throw httpError(404, "Handover not found");
      if (h.givenBy === staff(req).sub) throw httpError(409, "Someone else has to take over from you");
      if ((await tx.shiftHandover.updateMany({ where: { id, takenBy: null }, data: { takenBy: staff(req).sub, takenAt: new Date() } })).count !== 1) throw httpError(409, "Somebody has already taken this over");
      return { ok: true };
    });
  });

  // ── getting ready to go home: the doctor's draft and the ward's list ──
  app.get("/ipd/admissions/:id/discharge-plan", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const { p, last } = await withTenant(db, staff(req).tid, async (tx) => { await stay(tx, req, id); await noteView(tx, req, "ipd.view", "admission", id); return { p: await tx.dischargePlan.findUnique({ where: { tenantId_admissionId: { tenantId: staff(req).tid, admissionId: id } } }), last: (await lastSeen(tx, [id])).get(id)?.latest ?? null }; });
    const who = await names([p?.draftBy, p?.wardBy]);
    return { draft: p?.draft ?? null, version: p?.version ?? 0, draftBy: p?.draftBy ? who.get(p.draftBy) ?? null : null, draftAt: p?.draftAt ?? null, wardChecks: (p?.wardChecks as Record<string, boolean> | null) ?? {}, wardBy: p?.wardBy ? who.get(p.wardBy) ?? null : null, wardAt: p?.wardAt ?? null, lastReadings: last && { at: last.at, vitals: last.vitals, score: last.score }, may: { draft: hasPermission(req, "ipd:discharge"), ward: may(req, "vitals:write") } };
  });
  app.put("/ipd/admissions/:id/discharge-plan", { preHandler: [gate, staffGuard("ipd:discharge")], config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ version: z.number().int().min(0), draft: z.record(z.string().max(40), z.unknown()).refine((d) => JSON.stringify(d).length <= 40_000, "This draft is too long") }).parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const a = await stay(tx, req, id);
      openFor(a);
      await tx.dischargePlan.createMany({ data: [{ tenantId, admissionId: id }], skipDuplicates: true });
      const saved = await tx.dischargePlan.updateMany({ where: { admissionId: id, version: i.version }, data: { draft: i.draft as never, version: { increment: 1 }, draftBy: sub, draftAt: new Date() } });
      if (saved.count !== 1) {
        const now = await tx.dischargePlan.findFirstOrThrow({ where: { admissionId: id } });
        throw httpError(409, `${(await names([now.draftBy])).get(now.draftBy ?? "") ?? "Someone"} has changed this draft since you opened it`, { code: "DRAFT_CHANGED", version: now.version, draft: now.draft });
      }
      return { version: i.version + 1, draftAt: new Date() };
    });
  });
  // Only what was ticked or unticked is sent, so that two nurses going through the list together never undo each other.
  app.put("/ipd/admissions/:id/ward-checks", nurse, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ checks: z.object(Object.fromEntries(WARD_CHECKS.map((k) => [k, z.boolean().optional()])) as Record<(typeof WARD_CHECKS)[number], z.ZodOptional<z.ZodBoolean>>) }).parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const a = await stay(tx, req, id);
      openFor(a);
      await tx.dischargePlan.createMany({ data: [{ tenantId, admissionId: id }], skipDuplicates: true });
      await tx.$queryRaw`SELECT id FROM hms.discharge_plans WHERE admission_id = ${id}::uuid FOR UPDATE`;
      const was = await tx.dischargePlan.findFirstOrThrow({ where: { admissionId: id } });
      const wardChecks = { ...(was.wardChecks as Record<string, boolean> | null), ...JSON.parse(JSON.stringify(i.checks)) as Record<string, boolean> };
      await tx.dischargePlan.update({ where: { id: was.id }, data: { wardChecks, wardBy: sub, wardAt: new Date() } });
      await audit(tx, req, "ipd.ward_checks", id, i.checks);
      return { ok: true, wardChecks };
    });
  });
}
