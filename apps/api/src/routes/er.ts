import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { noChargeField, optionalCharges } from "@hms/contracts";
import { nextSeq, Prisma, withTenant, type ErVisit, type PrismaClient, type TenantTx } from "@hms/db";
import { readMedicine } from "@hms/clinical-safety";
import { getWardSettings } from "@hms/db/ward";
import { admit, stayInput } from "../admissions";
import { hasPermission, inScope, need } from "../authz";
import { onceFromPhone, recordedAt } from "../deviceEntries";
import { addCharges, addErDefaults, billPending, chargesSettled, decideNoCharge, moveToAdmission, priceLines } from "../charges";
import { areDoctors } from "../doctorList";
import { featureGate } from "../gates";
import { holdCare, holdPatient } from "../locks";
import { istYear, staff, staffGuard } from "../guards";
import { inUse, noteView } from "../patients";
import { requireAnswers, runCheck, view, type Acknowledgements } from "../safety";
import { pageOf, pageParams } from "../paging";
import { httpError } from "../util";
import { acknowledgements, checkOrder, giveNowInput, inForce, recordDose, writeOrder } from "../wardMedicines";

const OPEN_ER = ["WAITING", "IN_TREATMENT", "OBSERVATION"];
const idParam = z.object({ id: z.string().uuid() });
const MIN = 60_000;
/** Longest a patient of each triage level should wait to be seen, in minutes. Level 1 is seen at once. */
export const TARGET_WAIT: Record<number, number> = { 1: 0, 2: 10, 3: 30, 4: 60, 5: 120 };
const vitals = z.object({ temperatureC: z.number().min(30).max(45).optional(), pulse: z.number().int().min(0).max(300).optional(), systolic: z.number().int().min(0).max(320).optional(), diastolic: z.number().int().min(0).max(220).optional(), spo2: z.number().int().min(0).max(100).optional(), respRate: z.number().int().min(0).max(90).optional(), gcs: z.number().int().min(3).max(15).optional() })
  .refine((v) => !v.systolic || !v.diastolic || v.systolic > v.diastolic, { message: "The upper pressure must be higher than the lower one", path: ["systolic"] });
const median = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return Math.round(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2); };

/**
 * What each step takes besides handling emergency patients. Sending someone home or on, and certifying a death, are a doctor's decisions. Moving
 * a patient into a bed that has been booked for them is paperwork the front desk can finish.
 */
const STEP: Record<string, string> = { see: "er:treat", observe: "er:treat", lwbs: "er:treat", discharge: "clinical:write", refer: "clinical:write", death: "clinical:write", admit: "er:write" };

const OPEN = (v: ErVisit) => { if (!OPEN_ER.includes(v.status)) throw httpError(409, "This visit is closed"); };
/** Holds the visit, so that two people cannot close it, admit it or link it at the same moment. */
const locked = async (tx: TenantTx, req: FastifyRequest, id: string): Promise<ErVisit> => {
  await holdCare(tx, { kind: "ER", id });
  const v = await tx.erVisit.findFirst({ where: { id, ...inScope(req) } });
  if (!v) throw httpError(404, "Visit not found");
  return v;
};
const log = (tx: TenantTx, req: FastifyRequest, v: Pick<ErVisit, "id" | "tenantId">, e: { kind: string; text?: string; vitals?: object; at?: Date; reason?: string; correctsId?: string }) =>
  tx.erEntry.create({ data: { tenantId: v.tenantId, erVisitId: v.id, kind: e.kind, text: e.text, vitals: e.vitals as never, at: e.at ?? new Date(), by: staff(req).sub, reason: e.reason, correctsId: e.correctsId } });

/**
 * A treatment note that names a medicine is read against the patient's allergies and what else is running. Only a real finding asks for an answer: words
 * the checker cannot read are ordinary in a note. Whoever goes ahead says why, and that stays with the note.
 */
async function checkWords(tx: TenantTx, req: FastifyRequest, v: ErVisit, text: string, given: Acknowledgements): Promise<string | undefined> {
  const named = readMedicine({ name: text }).ingredients;
  if (!named.length || !v.patientId) return undefined;
  const r = await runCheck(tx, { stage: "PRESCRIBE", patientId: v.patientId, lines: named.map((i) => ({ name: i.id })) });
  const found = { ...r, alerts: r.alerts.filter((a) => a.kind === "ALLERGY" || a.kind === "ALLERGY_RELATED" || (a.kind === "INTERACTION" && a.level === "STOP")) };
  if (found.alerts.some((a) => a.level === "STOP") && !hasPermission(req, "clinical:write")) throw httpError(409, `${found.alerts[0]!.title}. A doctor has to decide, and record it.`, { code: "DOCTOR_NEEDED", ...view(found) });
  const answers = requireAnswers(found, given, "sign");
  return answers.length ? answers.map((a) => `${a.title}: ${a.reason ?? "checked"}`).join("\n") : undefined;
}

/** What was given before anyone knew who this was, read against the allergies in the record that has now been found. */
async function givenBefore(tx: TenantTx, visitId: string, patientId: string): Promise<string[]> {
  const given = await tx.medicineOrder.findMany({ where: { erVisitId: visitId }, include: { medicine: true, doses: true } }).then((all) => all.filter((g) => inForce(g.doses)[0]?.outcome !== "NOT_DONE"));
  if (!given.length) return [];
  const { alerts } = await runCheck(tx, { stage: "PRESCRIBE", patientId, lines: given.map((g) => ({ name: g.name, medicine: g.medicine })), exceptOrderIds: given.map((g) => g.id) });
  return alerts.filter((a) => a.kind === "ALLERGY" || a.kind === "ALLERGY_RELATED").map((a) => `${a.title}. ${a.detail}`);
}

const SAID: Record<string, string> = { see: "", observe: "Kept for observation. ", discharge: "Sent home. ", refer: "Referred: ", lwbs: "Left without being seen. ", death: "Death recorded: ", admit: "" };

/** Casualty: register fast, triage, see in order of danger, and watch the waits. Gated as the "emergency" feature. */
export default async function erRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "emergency");
  const read = { preHandler: [gate, staffGuard("er:read")] };
  const write = { preHandler: [gate, staffGuard("er:write")] };
  const act = { preHandler: [gate, staffGuard("er:write", "er:treat")] };
  /** The front desk sees who is here, how urgent and for how long; readings and treatment notes are for those who treat. */
  const visible = <T extends { vitals: unknown; notes: string | null }>(req: FastifyRequest, v: T) => (hasPermission(req, "clinical:read") || hasPermission(req, "er:treat") ? v : { ...v, vitals: null, notes: null });
  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));

  app.get("/er/board", read, async (req) => {
    const start = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) + "T00:00:00+05:30");
    const { active, today } = await withTenant(db, staff(req).tid, async (tx) => ({
      active: await tx.erVisit.findMany({ where: { ...inScope(req), status: { in: ["WAITING", "IN_TREATMENT", "OBSERVATION"] } }, include: { patient: { select: { id: true, patientNo: true, fullName: true, allergies: true, allergyStatus: true } } }, orderBy: [{ triage: "asc" }, { arrivedAt: "asc" }] }),
      today: await tx.erVisit.findMany({ where: { ...inScope(req), arrivedAt: { gte: start } }, select: { triage: true, arrivedAt: true, seenAt: true, status: true } }),
    }));
    const who = await names(active.map((a) => a.doctorId));
    const now = Date.now();
    const rows = active.map((v) => { const wait = Math.round(((v.seenAt?.getTime() ?? now) - v.arrivedAt.getTime()) / MIN); return { ...visible(req, v), doctorName: v.doctorId ? who.get(v.doctorId) ?? null : null, waitMinutes: wait, breached: v.status === "WAITING" && wait > TARGET_WAIT[v.triage]! }; });
    const waiting = rows.filter((r) => r.status === "WAITING");
    const seen = today.filter((t) => t.seenAt).map((t) => (t.seenAt!.getTime() - t.arrivedAt.getTime()) / MIN);
    return {
      visits: rows,
      stats: { waiting: waiting.length, inTreatment: rows.filter((r) => r.status === "IN_TREATMENT").length, observation: rows.filter((r) => r.status === "OBSERVATION").length, breaches: rows.filter((r) => r.breached).length, arrivalsToday: today.length, medianDoorToDoctorMinutes: median(seen), lwbsToday: today.filter((t) => t.status === "LWBS").length, byTriage: Object.fromEntries([1, 2, 3, 4, 5].map((l) => [l, waiting.filter((r) => r.triage === l).length])) },
      targets: TARGET_WAIT,
    };
  });

  app.post("/er/visits", { ...write, config: { care: "always" } }, async (req, reply) => {
    const i = z.object({
      patientId: z.string().uuid().optional(), patientLabel: z.string().trim().min(2).max(120).optional(), complaint: z.string().trim().min(2).max(300).optional(), triage: z.number().int().min(1).max(5).optional(),
      /** One press, for someone carried in: no name, no complaint, treated as level 1 until a nurse or doctor has looked. */ unknown: z.boolean().optional(),
      arrivalMode: z.enum(["WALK_IN", "AMBULANCE", "POLICE", "REFERRED"]).default("WALK_IN"), vitals: vitals.optional(), notes: z.string().trim().max(1000).optional(),
    }).parse(req.body);
    if (i.vitals && Object.keys(i.vitals).length) await need(req, "er:treat");
    if (!i.unknown && !i.complaint) throw httpError(400, "Say what is wrong");
    if (!i.unknown && !i.triage) throw httpError(400, "Choose how urgent it is");
    if (!i.unknown && !i.patientId && !i.patientLabel) throw httpError(400, "Give the patient's name, or describe them if they are unidentified");
    const tenantId = staff(req).tid;
    const v = await withTenant(db, tenantId, (tx) => onceFromPhone(tx, req, "ER_ARRIVAL", {}, async () => {
      let label = i.patientLabel ?? "Unknown patient";
      if (i.patientId) { await holdPatient(tx, i.patientId); const p = await tx.patient.findFirst({ where: { id: i.patientId, ...inUse } }); if (!p) throw httpError(404, "Patient not found"); label = p.fullName; if (await tx.erVisit.count({ where: { patientId: p.id, status: { in: OPEN_ER } } })) throw httpError(409, "This patient is already in the emergency department"); }
      const year = istYear();
      // The front desk can say how urgent it looks; a nurse or doctor confirms it.
      const triagedNow = i.triage && hasPermission(req, "er:treat") ? { triagedAt: new Date(), triagedBy: staff(req).sub } : {};
      const v = await tx.erVisit.create({ data: { tenantId, branchId: req.access!.branchId, arrivalNo: `ER-${year}-${String(await nextSeq(tx, tenantId, `er:${year}`)).padStart(5, "0")}`, patientId: i.patientId, patientLabel: label, complaint: i.complaint ?? "Not known yet", triage: i.triage ?? 1, arrivalMode: i.arrivalMode, vitals: i.vitals as never, notes: i.notes, createdBy: staff(req).sub, ...triagedNow } });
      if (i.vitals && Object.keys(i.vitals).length) await log(tx, req, v, { kind: "READINGS", vitals: i.vitals });
      if (i.notes) await log(tx, req, v, { kind: "NOTE", text: i.notes });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "er.register", entity: "er_visit", entityId: v.id, meta: { triage: v.triage, unknown: !!i.unknown } } });
      return v;
    }, (vid) => tx.erVisit.findUniqueOrThrow({ where: { id: vid } })));
    return reply.code(201).send(v);
  });

  app.patch("/er/visits/:id", { ...act, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ triage: z.number().int().min(1).max(5).optional(), vitals: vitals.optional(), notes: z.string().trim().max(1000).optional(), complaint: z.string().trim().min(2).max(300).optional(), patientLabel: z.string().trim().min(2).max(120).optional(), patientId: z.string().uuid().optional(), doctorId: z.string().uuid().optional(), overrides: acknowledgements }).parse(req.body);
    const tenantId = staff(req).tid;
    // Saying who the patient is belongs to registration; everything else on this form is treatment.
    if (i.patientId || i.patientLabel) await need(req, "er:write");
    if (i.triage !== undefined || i.vitals || i.notes !== undefined || i.doctorId) await need(req, "er:treat");
    return withTenant(db, tenantId, async (tx) => {
      if (i.doctorId && !(await areDoctors(tx, tenantId, [i.doctorId]))) throw httpError(400, "Choose a doctor who works at this hospital now");
      const v = await locked(tx, req, id);
      OPEN(v);
      let label = v.patientLabel, warnings: string[] = [];
      if (i.patientId && i.patientId !== v.patientId) {
        if (v.patientId) throw httpError(409, "This visit already has a patient record");
        await holdPatient(tx, i.patientId);
        const p = await tx.patient.findFirst({ where: { id: i.patientId, ...inUse } });
        if (!p) throw httpError(404, "Patient not found");
        if (await tx.erVisit.count({ where: { patientId: p.id, status: { in: OPEN_ER } } })) throw httpError(409, "This patient is already in the emergency department");
        label = p.fullName;
        warnings = await givenBefore(tx, id, p.id);
        // Kept in the log as well: the person who links the record at the desk may not be the one who treats.
        await log(tx, req, v, { kind: "IDENTITY", text: `Identified as ${p.fullName}, ${p.patientNo}. Was: ${v.patientLabel}`, reason: warnings.join("\n") || undefined });
      }
      if (i.notes && i.notes !== v.notes) await log(tx, req, v, { kind: "NOTE", text: i.notes, reason: await checkWords(tx, req, v, i.notes, i.overrides) });
      if (i.vitals && Object.keys(i.vitals).length) await log(tx, req, v, { kind: "READINGS", vitals: i.vitals });
      if (i.triage && (i.triage !== v.triage || !v.triagedAt)) await log(tx, req, v, { kind: "TRIAGE", text: v.triagedAt ? `Urgency changed from ${v.triage} to ${i.triage}` : `Triaged at level ${i.triage}` });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "er.update", entity: "er_visit", entityId: id, meta: { fields: Object.keys(i).filter((k) => k !== "overrides"), ...(i.triage && i.triage !== v.triage ? { triage: { from: v.triage, to: i.triage } } : {}) } } });
      const after = await tx.erVisit.update({ where: { id }, data: { ...(i.triage ? { triage: i.triage, triagedAt: new Date(), triagedBy: staff(req).sub } : {}), ...(i.complaint ? { complaint: i.complaint } : {}), ...(i.patientLabel && !v.patientId && !i.patientId ? { patientLabel: i.patientLabel } : {}), ...(i.vitals ? { vitals: i.vitals as never } : {}), ...(i.notes !== undefined ? { notes: i.notes } : {}), ...(i.patientId ? { patientId: i.patientId, patientLabel: label } : {}), ...(i.doctorId ? { doctorId: i.doctorId } : {}) } });
      return { ...visible(req, after), warnings: hasPermission(req, "er:treat") ? warnings : [] };
    });
  });

  app.post("/er/visits/:id/act", { ...act, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ action: z.enum(["see", "observe", "discharge", "refer", "lwbs", "death", "admit"]), doctorId: z.string().uuid().optional(), admissionId: z.string().uuid().optional(), notes: z.string().trim().max(1000).optional(), charges: optionalCharges, noChargeReason: noChargeField }).parse(req.body);
    const tenantId = staff(req).tid;
    await need(req, STEP[i.action]!);
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { slug: true } });
    return withTenant(db, tenantId, async (tx) => {
      const v = await locked(tx, req, id);
      OPEN(v);
      const now = new Date();
      const note = [v.notes, i.notes && `${i.action}: ${i.notes}`].filter(Boolean).join("\n") || undefined;
      let data: Record<string, unknown>;
      switch (i.action) {
        case "see": {
          if (v.status !== "WAITING") throw httpError(409, "This patient has already been seen");
          const doc = i.doctorId ?? staff(req).sub;
          if (!(await areDoctors(tx, tenantId, [doc]))) throw httpError(400, "Choose the doctor who is seeing the patient");
          data = { status: "IN_TREATMENT", seenAt: now, doctorId: doc, notes: note }; break;
        }
        case "observe": data = { status: "OBSERVATION", seenAt: v.seenAt ?? now, notes: note }; break;
        case "admit": {
          if (!i.admissionId) throw httpError(400, "Admit the patient to a bed first, then link the admission");
          const a = await tx.admission.findFirst({ where: { id: i.admissionId, ...inScope(req) } });
          if (!a || (v.patientId && a.patientId !== v.patientId)) throw httpError(404, "Admission not found for this patient");
          data = { status: "ADMITTED", admissionId: a.id, patientId: v.patientId ?? a.patientId, seenAt: v.seenAt ?? now, closedAt: now, notes: note }; break;
        }
        case "discharge": if (v.status === "WAITING") throw httpError(409, "Nobody has seen this patient yet. Mark them as left without being seen if they have gone"); data = { status: "DISCHARGED", closedAt: now, notes: note }; break;
        case "refer": data = { status: "REFERRED", closedAt: now, seenAt: v.seenAt ?? now, notes: note }; break;
        case "lwbs": if (v.status !== "WAITING") throw httpError(409, "Only a patient who was never seen can be marked left without being seen"); data = { status: "LWBS", closedAt: now, notes: note }; break;
        case "death": data = { status: "DEATH", closedAt: now, seenAt: v.seenAt ?? now, notes: note }; break;
      }
      const closed = await tx.erVisit.update({ where: { id }, data });
      if (i.notes) await log(tx, req, v, { kind: "NOTE", text: `${SAID[i.action]}${i.notes}` });
      const source = { kind: "ER" as const, id };
      if (i.charges.length) await addCharges(tx, req, source, v.branchId, await priceLines(tx, req, i.charges));
      if (i.action === "admit") { await addErDefaults(tx, req, closed); await moveToAdmission(tx, req, source, closed.admissionId!); }
      if (i.action === "discharge" || i.action === "refer") {
        if (i.noChargeReason) await decideNoCharge(tx, req, "ER", id, i.noChargeReason);
        else {
          await addErDefaults(tx, req, closed);
          await billPending(tx, req, source, { patientId: closed.patientId, label: closed.patientLabel, branch: req.access!.allowed.find((b) => b.id === v.branchId)!, tenantPrefix: tenant.slug.slice(0, 3).toUpperCase(), note: `Emergency visit ${v.arrivalNo}` });
          // The bill may stay unpaid, but whether there is one is settled while someone still knows what was done. A patient being sent on is never held for it.
          if (i.action === "discharge" && !(await chargesSettled(tx, source))) throw httpError(409, "Say what to charge for this visit, or why there is no charge", { code: "CHARGE_DECISION" });
        }
      }
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: `er.${i.action}`, entity: "er_visit", entityId: id } });
      return visible(req, closed);
    });
  });

  app.get("/er/visits", read, async (req) => {
    const q = z.object({ q: z.string().trim().max(60).optional(), limit: z.coerce.number().int().min(1).max(200).default(80), ...pageParams }).parse(req.query);
    const where: Prisma.ErVisitWhereInput = { ...inScope(req), status: { notIn: ["WAITING", "IN_TREATMENT", "OBSERVATION"] }, ...(q.q ? { OR: [{ patientLabel: { contains: q.q, mode: "insensitive" } }, { arrivalNo: { contains: q.q, mode: "insensitive" } }] } : {}) };
    return withTenant(db, staff(req).tid, async (tx) => {
      const rows = (await tx.erVisit.findMany({ where, orderBy: [{ arrivedAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: q.limit }) })).map((v) => visible(req, v));
      return q.page ? { rows, total: await tx.erVisit.count({ where }) } : rows;
    });
  });

  app.get("/er/visits/:id", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const v = await withTenant(db, staff(req).tid, async (tx) => {
      const v = await tx.erVisit.findFirst({ where: { id, ...inScope(req) }, include: { entries: { orderBy: { at: "desc" }, take: 300 }, orders: { include: { doses: true, overrides: { select: { title: true, reason: true } } }, orderBy: { createdAt: "desc" }, take: 100 }, admission: { select: { id: true, admissionNo: true } }, patient: { select: { id: true, patientNo: true, fullName: true, allergies: true, allergyStatus: true } } } });
      if (!v) throw httpError(404, "Visit not found");
      await noteView(tx, req, "er.view", "er_visit", id);
      return v;
    });
    const { entries, orders, ...rest } = v, sees = hasPermission(req, "clinical:read") || hasPermission(req, "er:treat");
    const who = await names([v.doctorId, v.triagedBy, ...entries.map((e) => e.by), ...orders.flatMap((o) => [o.orderedBy, ...o.doses.flatMap((d) => [d.recordedBy, d.secondBy])])]);
    const gone = new Map(entries.filter((e) => e.kind === "WITHDRAWN").map((e) => [e.correctsId, e]));
    return {
      ...visible(req, rest), doctorName: who.get(v.doctorId ?? "") ?? null, triagedByName: who.get(v.triagedBy ?? "") ?? null,
      entries: sees ? entries.filter((e) => e.kind !== "WITHDRAWN").map((e) => { const w = gone.get(e.id); return { id: e.id, kind: e.kind, text: e.text, vitals: e.vitals, at: e.at, by: who.get(e.by) ?? null, wentAhead: e.reason, withdrawn: w ? { by: who.get(w.by) ?? null, reason: w.reason } : null }; }) : [],
      medicines: sees ? orders.map((o) => { const d = inForce(o.doses)[0]; return { id: o.id, name: o.name, dose: o.dose, route: o.route, at: d?.at ?? o.startAt, outcome: d?.outcome ?? null, by: who.get(d?.recordedBy ?? "") ?? null, second: who.get(d?.secondBy ?? "") ?? null, withdrawn: d?.outcome === "NOT_DONE" ? { by: who.get(d.recordedBy) ?? null, reason: d.correctionReason } : null, orderedBy: who.get(o.orderedBy) ?? null, instructions: o.instructions, wentAhead: o.overrides.map((x) => (x.reason ? `${x.title}: ${x.reason}` : x.title)) }; }) : [],
    };
  });

  // ── the treatment log ──
  const treat = { preHandler: [gate, staffGuard("er:treat")], config: { care: "always" as const } };
  app.post("/er/visits/:id/entries", treat, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ text: z.string().trim().min(2).max(2000).optional(), vitals: vitals.optional(), at: z.coerce.date().optional(), overrides: acknowledgements }).refine((x) => !!x.text || (x.vitals && Object.keys(x.vitals).length > 0), "Write what was done, or enter a reading").parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, (tx) => onceFromPhone(tx, req, "ER_ENTRY", { recordedAt: i.at }, async () => {
      const at = recordedAt(i.at), v = await locked(tx, req, id);
      OPEN(v);
      const readings = i.vitals && Object.keys(i.vitals).length ? i.vitals : undefined;
      if (readings) await tx.erVisit.update({ where: { id }, data: { vitals: readings as never } });
      return log(tx, req, v, { kind: i.text ? "NOTE" : "READINGS", text: i.text, vitals: readings, at, reason: i.text ? await checkWords(tx, req, v, i.text, i.overrides) : undefined });
    }, (eid) => tx.erEntry.findUniqueOrThrow({ where: { id: eid } }))));
  });
  app.post("/er/entries/:id/withdraw", treat, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: z.string().trim().min(3, "Say what was wrong").max(300) }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const e = await tx.erEntry.findFirst({ where: { id, visit: { ...inScope(req) }, kind: { in: ["NOTE", "READINGS"] } }, include: { visit: true } });
      if (!e) throw httpError(404, "Entry not found");
      await locked(tx, req, e.erVisitId); OPEN(e.visit);
      await log(tx, req, e.visit, { kind: "WITHDRAWN", text: "Taken out", correctsId: id, reason }).catch((x) => { throw (x as { code?: string }).code === "P2002" ? httpError(409, "This entry has already been taken out") : x; });
      if (e.vitals) { const last = await tx.erEntry.findFirst({ where: { erVisitId: e.erVisitId, kind: { in: ["NOTE", "READINGS"] }, correctedBy: { is: null }, NOT: { vitals: { equals: Prisma.DbNull } } }, orderBy: { at: "desc" } }); await tx.erVisit.update({ where: { id: e.erVisitId }, data: { vitals: last?.vitals ?? Prisma.DbNull } }); }
      return { ok: true };
    });
  });

  app.post("/er/visits/:id/medicines/check", treat, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ medicineId: z.string().uuid().optional(), name: z.string().trim().min(2).max(120) }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const v = await tx.erVisit.findFirst({ where: { id, ...inScope(req) } });
      if (!v) throw httpError(404, "Visit not found");
      const settings = await getWardSettings(tx, v.tenantId);
      return { ...view((await checkOrder(tx, { erVisitId: id, patientId: v.patientId }, i)).result), secondCheck: settings.secondCheck };
    });
  });
  // Ordered and given in one step. A nurse who writes down a spoken order names the doctor; a red alert is always the doctor's to answer.
  app.post("/er/visits/:id/medicines", treat, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = giveNowInput.parse(req.body), tenantId = staff(req).tid;
    const mine = hasPermission(req, "clinical:write") && !i.orderedBy;
    return reply.code(201).send(await withTenant(db, tenantId, (tx) => onceFromPhone(tx, req, "ER_MEDICINE", { recordedAt: i.at }, async () => {
      if (!mine && (!i.orderedBy || !(await areDoctors(tx, tenantId, [i.orderedBy])))) throw httpError(400, "Choose the doctor who ordered it");
      const v = await locked(tx, req, id);
      OPEN(v);
      const at = recordedAt(i.at) ?? new Date();
      const o = await writeOrder(tx, req, { erVisitId: id, patientId: v.patientId }, { medicineId: i.medicineId, name: i.name, dose: i.dose, route: i.route, kind: "ONCE", times: [], everyDays: 1, startAt: at, instructions: i.instructions, secondCheck: false }, { overrides: i.overrides, orderedBy: mine ? undefined : i.orderedBy });
      await recordDose(tx, req, o.id, { outcome: "GIVEN", at, second: i.second }, { patientId: v.patientId, closedAt: null });
      return o;
    }, (oid) => tx.medicineOrder.findUniqueOrThrow({ where: { id: oid } }))));
  });

  // Recorded by mistake, or for another patient: it was not given. Both entries stay.
  app.post("/er/medicines/:id/not-given", treat, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: z.string().trim().min(3, "Say what was wrong").max(300) }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const o = await tx.medicineOrder.findFirst({ where: { id, erVisit: { ...inScope(req) } }, include: { doses: true, erVisit: true } }), d = o && inForce(o.doses)[0];
      if (!o || !d) throw httpError(404, "Entry not found");
      await locked(tx, req, o.erVisitId!); OPEN(o.erVisit!);
      if (d.outcome === "NOT_DONE") throw httpError(409, "This entry has already been taken out");
      await tx.medicineDose.create({ data: { tenantId: o.tenantId, orderId: id, dueAt: d.dueAt, outcome: "NOT_DONE", at: d.at, recordedBy: staff(req).sub, correctsId: d.id, correctionReason: reason } }).catch((x) => { throw (x as { code?: string }).code === "P2002" ? httpError(409, "This entry has already been taken out") : x; });
      await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: staff(req).sub, action: "medicine.dose_correct", entity: "medicine_order", entityId: id, meta: { from: d.outcome, to: "NOT_DONE", why: reason } } });
      return { ok: true };
    });
  });

  // Bed, admission, link and charges together, or not at all: nobody is left in two places, or in none.
  app.post("/er/visits/:id/admit", { preHandler: [gate, staffGuard("er:write"), staffGuard("ipd:write")], config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = stayInput.extend({ patientId: z.string().uuid().optional(), reason: stayInput.shape.reason.optional() }).parse(req.body), tenantId = staff(req).tid;
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const v = await locked(tx, req, id);
      OPEN(v);
      if (!(await areDoctors(tx, tenantId, [i.doctorId]))) throw httpError(400, "Choose a doctor who works at this hospital now");
      const patientId = v.patientId ?? i.patientId;
      if (!patientId) throw httpError(409, "Find or register the patient first, so that the visit and the stay are about the same person", { code: "NEEDS_PATIENT" });
      if (v.patientId && i.patientId && i.patientId !== v.patientId) throw httpError(409, "This visit already has a patient record");
      const a = await admit(tx, req, { ...i, patientId, reason: i.reason ?? `From emergency: ${v.complaint}`.slice(0, 300) });
      if (!v.patientId) await log(tx, req, v, { kind: "IDENTITY", text: `Identified when admitted. Was: ${v.patientLabel}`, reason: (await givenBefore(tx, id, patientId)).join("\n") || undefined });
      const p = await tx.patient.findUniqueOrThrow({ where: { id: patientId }, select: { fullName: true } });
      const closed = await tx.erVisit.update({ where: { id }, data: { status: "ADMITTED", admissionId: a.id, patientId, patientLabel: p.fullName, seenAt: v.seenAt ?? new Date(), closedAt: new Date() } });
      await addErDefaults(tx, req, closed);
      await moveToAdmission(tx, req, { kind: "ER", id }, a.id);
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "er.admit", entity: "er_visit", entityId: id, meta: { admissionId: a.id } } });
      return a;
    }));
  });

  app.get("/er/metrics", read, async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(180).default(30) }).parse(req.query);
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.erVisit.findMany({ where: { ...inScope(req), arrivedAt: { gte: since } }, select: { triage: true, status: true, arrivalMode: true, arrivedAt: true, seenAt: true } }));
    const wait = (r: (typeof rows)[number]) => (r.seenAt!.getTime() - r.arrivedAt.getTime()) / MIN;
    const seen = rows.filter((r) => r.seenAt);
    const closed = rows.filter((r) => !["WAITING", "IN_TREATMENT", "OBSERVATION"].includes(r.status));
    return {
      days, visits: rows.length, medianDoorToDoctorMinutes: median(seen.map(wait)),
      withinTargetPct: seen.length ? Math.round((seen.filter((r) => wait(r) <= TARGET_WAIT[r.triage]!).length / seen.length) * 1000) / 10 : null,
      lwbsPct: rows.length ? Math.round((rows.filter((r) => r.status === "LWBS").length / rows.length) * 1000) / 10 : 0,
      admissionPct: closed.length ? Math.round((closed.filter((r) => r.status === "ADMITTED").length / closed.length) * 1000) / 10 : 0,
      byTriage: [1, 2, 3, 4, 5].map((l) => ({ level: l, visits: rows.filter((r) => r.triage === l).length, medianWaitMinutes: median(seen.filter((r) => r.triage === l).map(wait)) })),
      byMode: Object.fromEntries(["WALK_IN", "AMBULANCE", "POLICE", "REFERRED"].map((m) => [m, rows.filter((r) => r.arrivalMode === m).length])),
      byHour: Array.from({ length: 24 }, (_, h) => ({ hour: h, n: rows.filter((r) => Number(new Date(r.arrivedAt.getTime() + 19_800_000).toISOString().slice(11, 13)) === h).length })),
    };
  });
}
