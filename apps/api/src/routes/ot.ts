import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { CHECKLIST, CHECKLIST_CREDIT, unanswered, type Phase } from "@hms/clinical-safety/surgery";
import { addDaysTo, noChargeField, optionalCharges } from "@hms/contracts";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { inScope } from "../authz";
import { activeAdmission, addCharges, billPending, decideNoCharge, moveToAdmission, priceLines } from "../charges";
import { inHouseCare } from "../care";
import { areDoctors } from "../doctorList";
import { theatreStops } from "../equipment";
import { featureGate, featuresOf, tenantInfo } from "../gates";
import { holdCare } from "../locks";
import { staff, staffGuard, startOfDay, todayIst } from "../guards";
import { inUse, noteView } from "../patients";
import { httpError } from "../util";

const PHASES = ["SIGN_IN", "TIME_OUT", "SIGN_OUT"] as const;
/** The stops that are done: an answer that was corrected counts as its correction. */
const done = (checks: { id: string; phase: string; correctsId: string | null }[]) => PHASES.filter((p) => checks.some((c) => c.phase === p));

const idParam = z.object({ id: z.string().uuid() });
const HOUR = 3_600_000;
const when = z.coerce.date();

/** The operation theatre schedule: bookings that cannot clash, and the record of what was done. Gated as the "ot" feature. */
export default async function otRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "ot");
  const read = { preHandler: [gate, staffGuard("ot:read")] };
  const write = { preHandler: [gate, staffGuard("ot:write")] };
  const manage = { preHandler: [gate, staffGuard("ot:manage")] };
  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));

  app.get("/ot/theatres", read, async (req) => withTenant(db, staff(req).tid, (tx) => tx.theatre.findMany({ where: { ...inScope(req) }, orderBy: { name: "asc" } })));
  app.post("/ot/theatres", { ...manage, config: { care: "normal" } }, async (req, reply) => {
    const { name } = z.object({ name: z.string().trim().min(2).max(60) }).parse(req.body);
    const tenantId = staff(req).tid;
    return reply.code(201).send(await withTenant(db, tenantId, (tx) => tx.theatre.create({ data: { tenantId, branchId: req.access!.branchId, name: name.replace(/\s+/g, " ") } }).catch((e) => { if ((e as { code?: string }).code === "P2002") throw httpError(409, "This branch already has a theatre with that name"); throw e; })));
  });
  app.patch("/ot/theatres/:id", { ...manage, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ name: z.string().trim().min(2).max(60).optional(), active: z.boolean().optional() }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const t = await tx.theatre.findFirst({ where: { id, ...inScope(req) } });
      if (!t) throw httpError(404, "Theatre not found");
      if (i.active === false && (await tx.surgery.count({ where: { theatreId: id, status: { in: ["SCHEDULED", "IN_PROGRESS"] }, scheduledEnd: { gt: new Date() } } }))) throw httpError(409, "There are upcoming surgeries in this theatre. Move them first");
      return tx.theatre.update({ where: { id }, data: i });
    });
  });

  /** Refuses a booking that overlaps another in the same theatre, or that double-books the surgeon or anaesthetist. Serialised per hospital so two bookers cannot both pass. */
  const checkClash = async (tx: TenantTx, tenantId: string, s: { theatreId: string; surgeonId: string; anaesthetistId?: string | null; start: Date; end: Date; except?: string }) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ot:${tenantId}`}))`;
    const clash = await tx.surgery.findFirst({
      where: { id: s.except ? { not: s.except } : undefined, status: { in: ["SCHEDULED", "IN_PROGRESS"] }, scheduledStart: { lt: s.end }, scheduledEnd: { gt: s.start }, OR: [{ theatreId: s.theatreId }, { surgeonId: s.surgeonId }, { anaesthetistId: s.surgeonId }, ...(s.anaesthetistId ? [{ anaesthetistId: s.anaesthetistId }, { surgeonId: s.anaesthetistId }] : [])] },
      include: { theatre: { select: { name: true } } },
    });
    if (!clash) return;
    const t = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
    const why = clash.theatreId === s.theatreId ? `${clash.theatre.name} is already booked` : [clash.surgeonId, clash.anaesthetistId].includes(s.surgeonId) ? "The surgeon is already operating" : "The anaesthetist is already booked";
    throw httpError(409, `${why} from ${t(clash.scheduledStart)} to ${t(clash.scheduledEnd)}`);
  };

  /** Whether this hospital keeps its equipment here, so that a machine marked out of order counts. */
  const watched = async (req: FastifyRequest) => featuresOf(await tenantInfo(db, staff(req).tid)).includes("equipment");

  const input = z.object({
    theatreId: z.string().uuid(), patientId: z.string().uuid(), admissionId: z.string().uuid().optional(), procedure: z.string().trim().min(3).max(200), surgeonId: z.string().uuid(), anaesthetistId: z.string().uuid().optional(),
    start: when, end: when, notes: z.string().trim().max(1000).optional(),
  });
  const checkTimes = (i: { start: Date; end: Date }) => {
    if (i.end <= i.start) throw httpError(400, "The end must be after the start");
    if (i.end.getTime() - i.start.getTime() > 16 * HOUR) throw httpError(400, "A single booking can be at most 16 hours");
    // An emergency is often written up after the patient is already on the table, so the last twelve hours are accepted.
    if (i.start.getTime() < Date.now() - 12 * HOUR) throw httpError(400, "That start time has already passed");
    if (i.start > startOfDay(addDaysTo(todayIst(), 366))) throw httpError(400, "A theatre can be booked up to a year ahead");
  };
  const checkDoctors = async (tx: TenantTx, tenantId: string, i: { surgeonId: string; anaesthetistId?: string | null }) => {
    if (i.anaesthetistId === i.surgeonId) throw httpError(400, "The surgeon and the anaesthetist must be two people");
    if (!(await areDoctors(tx, tenantId, [i.surgeonId, ...(i.anaesthetistId ? [i.anaesthetistId] : [])]))) throw httpError(400, "The surgeon and anaesthetist must be doctors who work at this hospital now");
  };

  app.get("/ot/schedule", read, async (req) => {
    const q = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), days: z.coerce.number().int().min(1).max(14).default(1) }).parse(req.query);
    const from = startOfDay(q.date ?? new Date(Date.now() + 19_800_000).toISOString().slice(0, 10));
    const to = new Date(from.getTime() + q.days * 24 * HOUR);
    const { theatres, rows } = await withTenant(db, staff(req).tid, async (tx) => ({
      theatres: await tx.theatre.findMany({ where: { ...inScope(req), active: true }, orderBy: { name: "asc" } }),
      rows: await tx.surgery.findMany({ where: { ...inScope(req), scheduledStart: { gte: from, lt: to } }, include: { patient: { select: { id: true, fullName: true, patientNo: true, gender: true, dateOfBirth: true, allergies: true, allergyStatus: true } }, checks: { select: { id: true, phase: true, correctsId: true } }, admission: { select: { bed: { select: { code: true, ward: { select: { name: true } } } } } } }, orderBy: { scheduledStart: "asc" } }),
    }));
    const who = await names(rows.flatMap((r) => [r.surgeonId, r.anaesthetistId]));
    const equipmentDown = (await watched(req)) ? await withTenant(db, staff(req).tid, (tx) => theatreStops(tx, theatres.map((t) => t.id))) : [];
    return { from, to, theatres, equipmentDown, surgeries: rows.map(({ checks, admission, ...r }) => ({ ...r, stops: done(checks), bed: admission?.bed ? `${admission.bed.ward.name}, ${admission.bed.code}` : null, surgeon: who.get(r.surgeonId) ?? null, anaesthetist: r.anaesthetistId ? who.get(r.anaesthetistId) ?? null : null })) };
  });

  app.post("/ot/surgeries", { ...write, config: { care: inHouseCare } }, async (req, reply) => {
    const i = input.parse(req.body);
    const tenantId = staff(req).tid;
    checkTimes(i);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      await checkDoctors(tx, tenantId, i);
      const theatre = await tx.theatre.findFirst({ where: { id: i.theatreId, active: true, ...inScope(req) } });
      if (!theatre) throw httpError(404, "Theatre not found");
      if (!(await tx.patient.findFirst({ where: { id: i.patientId, ...inUse } }))) throw httpError(404, "Patient not found");
      if (i.admissionId && !(await tx.admission.findFirst({ where: { id: i.admissionId, patientId: i.patientId, status: "ADMITTED" } }))) throw httpError(409, "That patient is not currently admitted under that admission");
      await checkClash(tx, tenantId, { theatreId: i.theatreId, surgeonId: i.surgeonId, anaesthetistId: i.anaesthetistId, start: i.start, end: i.end });
      const s = await tx.surgery.create({ data: { tenantId, branchId: theatre.branchId, theatreId: i.theatreId, patientId: i.patientId, admissionId: i.admissionId ?? (await activeAdmission(tx, i.patientId))?.id, procedure: i.procedure, surgeonId: i.surgeonId, anaesthetistId: i.anaesthetistId, scheduledStart: i.start, scheduledEnd: i.end, notes: i.notes, createdBy: staff(req).sub } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "ot.book", entity: "surgery", entityId: s.id, meta: { procedure: i.procedure } } });
      return s;
    }));
  });

  app.patch("/ot/surgeries/:id", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = input.pick({ theatreId: true, surgeonId: true, anaesthetistId: true, start: true, end: true, procedure: true, notes: true }).partial().parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      await holdCare(tx, { kind: "OT", id });
      const s = await tx.surgery.findFirst({ where: { id, ...inScope(req) } });
      if (!s) throw httpError(404, "Surgery not found");
      if (!["SCHEDULED", "POSTPONED"].includes(s.status)) throw httpError(409, "Only a surgery that has not started can be changed");
      const merged = { theatreId: i.theatreId ?? s.theatreId, surgeonId: i.surgeonId ?? s.surgeonId, anaesthetistId: i.anaesthetistId ?? s.anaesthetistId, start: i.start ?? s.scheduledStart, end: i.end ?? s.scheduledEnd };
      if (i.start || i.end) checkTimes(merged);
      if (merged.surgeonId !== s.surgeonId || merged.anaesthetistId !== s.anaesthetistId) await checkDoctors(tx, tenantId, merged);
      if (merged.theatreId !== s.theatreId && !(await tx.theatre.findFirst({ where: { id: merged.theatreId, active: true, branchId: s.branchId } }))) throw httpError(404, "Theatre not found");
      await checkClash(tx, tenantId, { ...merged, except: id });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "ot.change", entity: "surgery", entityId: id, meta: { fields: Object.keys(i) } } });
      return tx.surgery.update({ where: { id }, data: { theatreId: merged.theatreId, surgeonId: merged.surgeonId, anaesthetistId: merged.anaesthetistId, scheduledStart: merged.start, scheduledEnd: merged.end, status: "SCHEDULED", ...(i.procedure ? { procedure: i.procedure } : {}), ...(i.notes !== undefined ? { notes: i.notes } : {}) } });
    });
  });

  app.post("/ot/surgeries/:id/act", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ action: z.enum(["arrive", "start", "complete", "leave", "note", "cancel", "postpone"]), /** When it happened, if that was earlier than now. */ at: z.coerce.date().optional(), /** Why the operation goes on with a stop of the checklist left open. */ checklistReason: z.string().trim().min(3).max(300).optional(), /** Why the operation starts although something the theatre needs is out of order. */ equipmentReason: z.string().trim().min(3).max(300).optional(), anaesthesia: z.string().trim().max(200).optional(), outcome: z.string().trim().max(2000).optional(), notes: z.string().trim().max(1000).optional(), charges: optionalCharges, noChargeReason: noChargeField }).parse(req.body);
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { slug: true } });
    const checksEquipment = i.action === "start" && (await watched(req));
    return withTenant(db, tenantId, async (tx) => {
      await holdCare(tx, { kind: "OT", id });
      const s = await tx.surgery.findFirst({ where: { id, ...inScope(req) }, include: { patient: { select: { fullName: true } }, checks: { select: { id: true, phase: true, correctsId: true } } } });
      if (!s) throw httpError(404, "Surgery not found");
      const now = i.at ?? new Date();
      if (now.getTime() > Date.now() + 120_000) throw httpError(400, "That time has not come yet");
      if (now.getTime() < Date.now() - 24 * HOUR) throw httpError(400, "That time is more than a day ago");
      const after = (before: Date | null, words: string) => { if (before && now < before) throw httpError(400, `That is before ${words}`); };
      /** The checklist never stops an emergency, but going on without it takes a reason, and the reason stays. */
      const stop = (need: Phase[]) => {
        const open = need.filter((p) => !done(s.checks).includes(p));
        if (!open.length) return undefined;
        if (!i.checklistReason) throw httpError(409, `${open.map((p) => `“${CHECKLIST[p].title}”`).join(" and ")} of the safety checklist ${open.length > 1 ? "are" : "is"} not done. Do ${open.length > 1 ? "them" : "it"} now, or say why you go on without ${open.length > 1 ? "them" : "it"}.`, { code: "CHECKLIST_OPEN", open });
        return `Went on without ${open.map((p) => CHECKLIST[p].title.toLowerCase()).join(" and ")}: ${i.checklistReason}`;
      };
      const line = (words: string) => [s.notes, words].filter(Boolean).join("\n");
      const to = (status: string, extra: object = {}) => tx.surgery.update({ where: { id }, data: { status, ...extra } });
      const must = (ok: boolean, m: string) => { if (!ok) throw httpError(409, m); };
      let out;
      switch (i.action) {
        case "arrive": must(s.status === "SCHEDULED" && !s.arrivedAt, s.arrivedAt ? "The patient is already in the theatre" : "Only a patient on the list can be brought in"); out = await to(s.status, { arrivedAt: now }); break;
        case "start": {
          must(s.status === "SCHEDULED", "Only a scheduled surgery can be started"); after(s.arrivedAt, "the patient came in");
          if (checksEquipment) {
            const down = await theatreStops(tx, [s.theatreId]);
            // An emergency cannot always wait for a repair, so a person can go on with a reason, which stays in the trail.
            if (down.length && !i.equipmentReason) throw httpError(409, `Out of order in this theatre: ${down.map((d) => `${d.name} (${d.assetNo})`).join(", ")}. Move the operation, or say why it goes ahead.`, { code: "EQUIPMENT_DOWN" });
            if (down.length) await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "ot.start.equipment_down", entity: "surgery", entityId: id, meta: { reason: i.equipmentReason, equipment: down.map((d) => d.assetNo) } } });
          }
          const skipped = stop(["SIGN_IN", "TIME_OUT"]);
          out = await to("IN_PROGRESS", { startedAt: now, arrivedAt: s.arrivedAt ?? now, ...(skipped ? { notes: line(skipped) } : {}), ...(i.anaesthesia ? { anaesthesia: i.anaesthesia } : {}) }); break;
        }
        case "leave": {
          must(s.status === "COMPLETED" && !s.leftAt, s.leftAt ? "The patient has already left the theatre" : "Complete the operation first"); after(s.endedAt, "the operation ended");
          const skipped = stop(["SIGN_OUT"]);
          out = await to(s.status, { leftAt: now, ...(skipped ? { notes: line(skipped) } : {}) }); break;
        }
        case "note":
          must(["SCHEDULED", "IN_PROGRESS", "COMPLETED"].includes(s.status), "This booking is closed");
          if (!i.notes) throw httpError(400, "Write the note");
          out = await to(s.status, { notes: line(`${new Date().toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}, ${(await names([staff(req).sub])).get(staff(req).sub) ?? ""}: ${i.notes}`) }); break;
        case "complete":
          must(s.status === "IN_PROGRESS", "Start the surgery before completing it");
          if (!i.outcome) throw httpError(400, "Record the outcome");
          after(s.startedAt, "the operation started");
          out = await to("COMPLETED", { endedAt: now, outcome: i.outcome, ...(i.anaesthesia ? { anaesthesia: i.anaesthesia } : {}) });
          // Charges listed now go to the inpatient's running charges, or on a day-care bill. None listed: the operation waits on the billing desk's list of care not billed.
          if (i.noChargeReason) await decideNoCharge(tx, req, "OT", id, i.noChargeReason);
          else if (i.charges.length) {
            const source = { kind: "OT" as const, id };
            await addCharges(tx, req, source, s.branchId, await priceLines(tx, req, i.charges));
            const admission = await activeAdmission(tx, s.patientId);
            if (admission) await moveToAdmission(tx, req, source, admission.id);
            else await billPending(tx, req, source, { patientId: s.patientId, label: s.patient.fullName, branch: req.access!.allowed.find((b) => b.id === s.branchId)!, tenantPrefix: tenant.slug.slice(0, 3).toUpperCase(), note: `Day-care surgery: ${s.procedure}` });
          }
          break;
        case "cancel": case "postpone":
          must(["SCHEDULED", "POSTPONED"].includes(s.status), "Only a surgery that has not started can be cancelled or postponed");
          if (!i.notes) throw httpError(400, "Give a reason");
          out = await to(i.action === "cancel" ? "CANCELLED" : "POSTPONED", { notes: line(`${i.action === "cancel" ? "Cancelled" : "Postponed"}: ${i.notes}`), arrivedAt: null }); break;
      }
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: `ot.${i.action}`, entity: "surgery", entityId: id } });
      return out;
    });
  });

  app.get("/ot/surgeries/:id", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const s = await withTenant(db, staff(req).tid, async (tx) => {
      const s = await tx.surgery.findFirst({ where: { id, ...inScope(req) }, include: { patient: { select: { id: true, fullName: true, patientNo: true, allergies: true, allergyStatus: true } }, theatre: { select: { name: true } }, checks: { orderBy: { createdAt: "asc" } } } });
      if (!s) throw httpError(404, "Surgery not found");
      await noteView(tx, req, "ot.view", "surgery", id);
      return s;
    });
    const who = await names([s.surgeonId, s.anaesthetistId, ...s.checks.map((c) => c.by)]), replaced = new Set(s.checks.map((c) => c.correctsId));
    return { ...s, checks: s.checks.filter((c) => !replaced.has(c.id)).map((c) => ({ id: c.id, phase: c.phase, answers: c.answers, note: c.note, at: c.createdAt, by: who.get(c.by) ?? null, corrected: c.correctsId ? c.reason : null })), stops: done(s.checks), checklist: CHECKLIST, checklistCredit: CHECKLIST_CREDIT, surgeon: who.get(s.surgeonId) ?? null, anaesthetist: s.anaesthetistId ? who.get(s.anaesthetistId) ?? null : null };
  });

  // One stop of the safety checklist. Nurses run it as much as surgeons do.
  app.post("/ot/surgeries/:id/checks", { preHandler: [gate, staffGuard("ot:read"), staffGuard("ot:write", "vitals:write")], config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ phase: z.enum(PHASES), answers: z.record(z.string().max(40), z.string().max(20)), note: z.string().trim().max(1000).optional(), correctsId: z.string().uuid().optional(), reason: z.string().trim().min(3).max(300).optional() })
      .refine((x) => !x.correctsId || !!x.reason, { message: "Say what was wrong", path: ["reason"] }).parse(req.body);
    const open = unanswered(i.phase, i.answers);
    if (open) throw httpError(400, `Not answered yet: ${open.ask}`, { code: "NOT_ANSWERED", item: open.key });
    const { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      await holdCare(tx, { kind: "OT", id });
      const s = await tx.surgery.findFirst({ where: { id, ...inScope(req) }, include: { checks: true } });
      if (!s) throw httpError(404, "Surgery not found");
      const have = done(s.checks);
      if (i.correctsId) { if (!s.checks.some((c) => c.id === i.correctsId && c.phase === i.phase)) throw httpError(404, "Entry not found"); if (s.checks.some((c) => c.correctsId === i.correctsId)) throw httpError(409, "This was already corrected. Correct the newer one."); if (s.leftAt) throw httpError(409, "The patient has left the theatre, so the checklist can no longer be changed"); }
      else {
        if (have.includes(i.phase)) throw httpError(409, `“${CHECKLIST[i.phase].title}” has already been done`, { code: "ALREADY_DONE" });
        const right = i.phase === "SIGN_OUT" ? ["IN_PROGRESS", "COMPLETED"].includes(s.status) && !s.leftAt : s.status === "SCHEDULED";
        if (!right) throw httpError(409, i.phase === "SIGN_OUT" ? "Sign out comes at the end of the operation, before the patient leaves" : "The operation has already started, so this stop has passed");
        if (i.phase === "TIME_OUT" && !have.includes("SIGN_IN")) throw httpError(409, "Sign in comes first");
      }
      const answers = Object.fromEntries(CHECKLIST[i.phase].items.map((x) => [x.key, i.answers[x.key]]));
      const c = await tx.surgeryCheck.create({ data: { tenantId, surgeryId: id, phase: i.phase, answers, note: i.note || null, by: sub, correctsId: i.correctsId, reason: i.reason } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "ot.checklist", entity: "surgery", entityId: id, meta: { phase: i.phase, ...(i.correctsId ? { corrected: true } : {}) } } });
      return c;
    }));
  });

  // How well the theatres are used: for the chairman and the OT manager.
  app.get("/ot/utilisation", read, async (req) => {
    const q = z.object({ days: z.coerce.number().int().min(1).max(180).default(30) }).parse(req.query);
    const since = new Date(Date.now() - q.days * 24 * HOUR);
    const { theatres, rows } = await withTenant(db, staff(req).tid, async (tx) => ({
      theatres: await tx.theatre.findMany({ where: { ...inScope(req), active: true } }),
      rows: await tx.surgery.findMany({ where: { ...inScope(req), scheduledStart: { gte: since, lte: new Date() } } }),
    }));
    const done = rows.filter((r) => r.status === "COMPLETED" && r.startedAt && r.endedAt);
    const hours = (r: { startedAt: Date | null; endedAt: Date | null }) => (r.endedAt!.getTime() - r.startedAt!.getTime()) / HOUR;
    const byTheatre = theatres.map((t) => {
      const mine = done.filter((r) => r.theatreId === t.id);
      return { id: t.id, name: t.name, surgeries: mine.length, hoursUsed: Math.round(mine.reduce((a, r) => a + hours(r), 0) * 10) / 10, utilisationPct: Math.min(100, Math.round((mine.reduce((a, r) => a + hours(r), 0) / (q.days * 10)) * 1000) / 10) };
    });
    const late = done.map((r) => (r.startedAt!.getTime() - r.scheduledStart.getTime()) / 60_000);
    return { days: q.days, completed: done.length, cancelled: rows.filter((r) => r.status === "CANCELLED").length, postponed: rows.filter((r) => r.status === "POSTPONED").length, avgDurationHours: done.length ? Math.round((done.reduce((a, r) => a + hours(r), 0) / done.length) * 10) / 10 : null, avgStartDelayMinutes: late.length ? Math.round(late.reduce((a, b) => a + b, 0) / late.length) : null, onTimeStartPct: late.length ? Math.round((late.filter((m) => m <= 15).length / late.length) * 1000) / 10 : null, byTheatre };
  });
}
