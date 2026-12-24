import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { noChargeField, optionalCharges } from "@hms/contracts";
import { nextSeq, withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { hasPermission, inScope, need } from "../authz";
import { onceFromPhone } from "../deviceEntries";
import { addCharges, addErDefaults, billPending, chargesSettled, decideNoCharge, holdCare, moveToAdmission, priceLines } from "../charges";
import { featureGate } from "../gates";
import { istYear, staff, staffGuard } from "../guards";
import { inUse, noteView } from "../patients";
import { httpError } from "../util";

const OPEN_ER = ["WAITING", "IN_TREATMENT", "OBSERVATION"];
const idParam = z.object({ id: z.string().uuid() });
const MIN = 60_000;
/** Longest a patient of each triage level should wait to be seen, in minutes. Level 1 is seen at once. */
export const TARGET_WAIT: Record<number, number> = { 1: 0, 2: 10, 3: 30, 4: 60, 5: 120 };
const vitals = z.object({ temperatureC: z.number().min(30).max(45).optional(), pulse: z.number().int().min(0).max(300).optional(), systolic: z.number().int().min(0).max(320).optional(), diastolic: z.number().int().min(0).max(220).optional(), spo2: z.number().int().min(0).max(100).optional(), respRate: z.number().int().min(0).max(90).optional(), gcs: z.number().int().min(3).max(15).optional() });
const median = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return Math.round(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2); };

/**
 * What each step takes besides handling emergency patients. Sending someone home or on, and certifying a death, are a doctor's decisions. Moving
 * a patient into a bed that has been booked for them is paperwork the front desk can finish.
 */
const STEP: Record<string, string> = { see: "er:treat", observe: "er:treat", lwbs: "er:treat", discharge: "clinical:write", refer: "clinical:write", death: "clinical:write", admit: "er:write" };

/** Casualty: register fast, triage, see in order of danger, and watch the waits. Gated as the "emergency" feature. */
/** So that two people registering the same patient come one after the other, and the second sees the first. */
const holdPatient = (tx: TenantTx, id: string) => tx.$queryRaw`SELECT id FROM hms.patients WHERE id = ${id}::uuid FOR NO KEY UPDATE`;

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
      patientId: z.string().uuid().optional(), patientLabel: z.string().trim().min(2).max(120).optional(), complaint: z.string().trim().min(2).max(300), triage: z.number().int().min(1).max(5),
      arrivalMode: z.enum(["WALK_IN", "AMBULANCE", "POLICE", "REFERRED"]).default("WALK_IN"), vitals: vitals.optional(), notes: z.string().trim().max(1000).optional(),
    }).parse(req.body);
    if (i.vitals && Object.keys(i.vitals).length) await need(req, "er:treat");
    if (!i.patientId && !i.patientLabel) throw httpError(400, "Give the patient's name, or describe them if they are unidentified");
    const tenantId = staff(req).tid;
    const v = await withTenant(db, tenantId, (tx) => onceFromPhone(tx, req, "ER_ARRIVAL", {}, async () => {
      let label = i.patientLabel ?? "";
      if (i.patientId) { await holdPatient(tx, i.patientId); const p = await tx.patient.findFirst({ where: { id: i.patientId, ...inUse } }); if (!p) throw httpError(404, "Patient not found"); label = p.fullName; if (await tx.erVisit.count({ where: { patientId: p.id, status: { in: OPEN_ER } } })) throw httpError(409, "This patient is already in the emergency department"); }
      const year = istYear();
      const v = await tx.erVisit.create({ data: { tenantId, branchId: req.access!.branchId, arrivalNo: `ER-${year}-${String(await nextSeq(tx, tenantId, `er:${year}`)).padStart(5, "0")}`, patientId: i.patientId, patientLabel: label, complaint: i.complaint, triage: i.triage, arrivalMode: i.arrivalMode, vitals: i.vitals as never, notes: i.notes, createdBy: staff(req).sub } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "er.register", entity: "er_visit", entityId: v.id, meta: { triage: i.triage } } });
      return v;
    }, (vid) => tx.erVisit.findUniqueOrThrow({ where: { id: vid } })));
    return reply.code(201).send(v);
  });

  app.patch("/er/visits/:id", { ...act, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ triage: z.number().int().min(1).max(5).optional(), vitals: vitals.optional(), notes: z.string().trim().max(1000).optional(), patientId: z.string().uuid().optional(), doctorId: z.string().uuid().optional() }).parse(req.body);
    const tenantId = staff(req).tid;
    // Saying who the patient is belongs to registration; everything else on this form is treatment.
    if (i.patientId) await need(req, "er:write");
    if (i.triage !== undefined || i.vitals || i.notes !== undefined || i.doctorId) await need(req, "er:treat");
    if (i.doctorId && (await db.tenantMembership.count({ where: { tenantId, identityId: i.doctorId, role: "DOCTOR" } })) === 0) throw httpError(400, "Choose a doctor from this hospital");
    return withTenant(db, tenantId, async (tx) => {
      await holdCare(tx, { kind: "ER", id });
      const v = await tx.erVisit.findFirst({ where: { id, ...inScope(req) } });
      if (!v) throw httpError(404, "Visit not found");
      if (["ADMITTED", "DISCHARGED", "REFERRED", "LWBS", "DEATH"].includes(v.status)) throw httpError(409, "This visit is closed");
      let label = v.patientLabel;
      if (i.patientId && i.patientId !== v.patientId) {
        if (v.patientId) throw httpError(409, "This visit already has a patient record");
        await holdPatient(tx, i.patientId);
        const p = await tx.patient.findFirst({ where: { id: i.patientId, ...inUse } });
        if (!p) throw httpError(404, "Patient not found");
        if (await tx.erVisit.count({ where: { patientId: p.id, status: { in: OPEN_ER } } })) throw httpError(409, "This patient is already in the emergency department");
        label = p.fullName;
      }
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "er.update", entity: "er_visit", entityId: id, meta: { fields: Object.keys(i), ...(i.triage && i.triage !== v.triage ? { triage: { from: v.triage, to: i.triage } } : {}) } } });
      return visible(req, await tx.erVisit.update({ where: { id }, data: { ...(i.triage ? { triage: i.triage } : {}), ...(i.vitals ? { vitals: i.vitals as never } : {}), ...(i.notes !== undefined ? { notes: i.notes } : {}), ...(i.patientId ? { patientId: i.patientId, patientLabel: label } : {}), ...(i.doctorId ? { doctorId: i.doctorId } : {}) } }));
    });
  });

  app.post("/er/visits/:id/act", { ...act, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ action: z.enum(["see", "observe", "discharge", "refer", "lwbs", "death", "admit"]), doctorId: z.string().uuid().optional(), admissionId: z.string().uuid().optional(), notes: z.string().trim().max(1000).optional(), charges: optionalCharges, noChargeReason: noChargeField }).parse(req.body);
    const tenantId = staff(req).tid;
    await need(req, STEP[i.action]!);
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { slug: true } });
    return withTenant(db, tenantId, async (tx) => {
      await holdCare(tx, { kind: "ER", id });
      const v = await tx.erVisit.findFirst({ where: { id, ...inScope(req) } });
      if (!v) throw httpError(404, "Visit not found");
      const live = ["WAITING", "IN_TREATMENT", "OBSERVATION"].includes(v.status);
      if (!live) throw httpError(409, "This visit is closed");
      const now = new Date();
      const note = [v.notes, i.notes && `${i.action}: ${i.notes}`].filter(Boolean).join("\n") || undefined;
      let data: Record<string, unknown>;
      switch (i.action) {
        case "see": {
          if (v.status !== "WAITING") throw httpError(409, "This patient has already been seen");
          const doc = i.doctorId ?? staff(req).sub;
          if ((await db.tenantMembership.count({ where: { tenantId, identityId: doc, role: "DOCTOR" } })) === 0) throw httpError(400, "Choose the doctor who is seeing the patient");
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
    const q = z.object({ q: z.string().trim().max(60).optional(), limit: z.coerce.number().int().min(1).max(200).default(80) }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => (await tx.erVisit.findMany({ where: { ...inScope(req), status: { notIn: ["WAITING", "IN_TREATMENT", "OBSERVATION"] }, ...(q.q ? { OR: [{ patientLabel: { contains: q.q, mode: "insensitive" } }, { arrivalNo: { contains: q.q, mode: "insensitive" } }] } : {}) }, orderBy: { arrivedAt: "desc" }, take: q.limit })).map((v) => visible(req, v)));
  });

  app.get("/er/visits/:id", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const v = await withTenant(db, staff(req).tid, async (tx) => {
      const v = await tx.erVisit.findFirst({ where: { id, ...inScope(req) }, include: { patient: { select: { id: true, patientNo: true, fullName: true, allergies: true, allergyStatus: true } } } });
      if (!v) throw httpError(404, "Visit not found");
      await noteView(tx, req, "er.view", "er_visit", id);
      return v;
    });
    return { ...visible(req, v), doctorName: v.doctorId ? (await names([v.doctorId])).get(v.doctorId) ?? null : null };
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
