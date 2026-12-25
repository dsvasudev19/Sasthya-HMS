import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { enqueue, messagingOn } from "@hms/notifications";
import { randomBytes } from "node:crypto";
import { withTenant, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { ageOn } from "@hms/clinical-safety/news2";
import { admit, stayInput } from "../admissions";
import { hasPermission, inScope, may, need } from "../authz";
import { withPatientDue } from "../credits";
import { admissionCare } from "../care";
import { onceFromPhone, recordedAt } from "../deviceEntries";
import { areDoctors } from "../doctorList";
import { recordWritten } from "../dxText";
import { featureGate, moduleOn } from "../gates";
import { staff, staffGuard } from "../guards";
import { once } from "../idempotency";
import { closeIcu, isIntensive } from "../icu/beds";
import { interimBillPdf } from "../interimBillPdf";
import { finalBillInput, lockAdmission, raiseFinalBill, stayAccount, stayDays, stayForCompany } from "../ipdBill";
import { lockPatientMoney } from "../money";
import { closedStay, latestPlan, saveReadings, vitals, watch } from "../observations";
import { noteView } from "../patients";
import { requireAnswers, runCheck, snapshot } from "../safety";
import { headOf } from "../tax";
import { notifyPatient } from "@hms/db/push";
import { pageOf, pageParams } from "../paging";
import { httpError, prefixOf } from "../util";
import { acknowledgements, dueDoses, stopAll } from "../wardMedicines";
import { dischargeSummaryPdf } from "../wardPdf";

const idParam = z.object({ id: z.string().uuid() });
const KINDS = ["GENERAL", "SEMI_PRIVATE", "PRIVATE", "ICU", "NICU", "MATERNITY", "EMERGENCY", "DAY_CARE"] as const;
const clean = (s: string) => s.trim().replace(/\s+/g, " ");

const summary = z.object({
  diagnosis: z.string().trim().min(3).max(300), course: z.string().trim().max(3000).optional(), treatment: z.string().trim().max(3000).optional(),
  condition: z.string().trim().max(300).optional(), advice: z.string().trim().max(2000).optional(), medicines: z.string().trim().max(2000).optional(), followUpOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  warningSigns: z.string().trim().max(1000).optional(), followUpWith: z.string().trim().max(120).optional(),
  /** Medicines to take home, one by one, so that they can be checked against allergies like any prescription. */
  takeHome: z.array(z.object({ medicineId: z.string().uuid().optional(), name: z.string().trim().min(2).max(120), dose: z.string().trim().min(1).max(60), howOften: z.string().trim().min(1).max(80), days: z.number().int().min(1).max(365).optional(), instructions: z.string().trim().max(200).optional() })).max(30).optional(),
  noMedicines: z.boolean().optional(),
});

/** Wards, beds and the people in them: admit, nurse, transfer, discharge and bill. Gated as the "ipd" feature. */
export default async function ipdRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "ipd");
  const read = { preHandler: [gate, staffGuard("ipd:read")] };
  const write = { preHandler: [gate, staffGuard("ipd:write")] };
  const manage = { preHandler: [gate, staffGuard("ipd:manage")] };
  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
  const audit = (tx: TenantTx, tenantId: string, actor: string, action: string, id: string, meta?: object) => tx.auditLog.create({ data: { tenantId, actorIdentityId: actor, action, entity: "admission", entityId: id, meta } });
  const conflict = (e: unknown, message: string): never => { if ((e as { code?: string }).code === "P2002") throw httpError(409, message); throw e; };

  // ── the bed board ──
  app.get("/ipd/overview", read, async (req) => {
    const tenantId = staff(req).tid;
    const start = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) + "T00:00:00+05:30");
    const { wards, today } = await withTenant(db, tenantId, async (tx) => ({
      wards: await tx.ward.findMany({ where: { ...inScope(req) }, orderBy: [{ name: "asc" }], include: { beds: { orderBy: { code: "asc" } } } }),
      today: { admissions: await tx.admission.count({ where: { ...inScope(req), admittedAt: { gte: start } } }), discharges: await tx.admission.count({ where: { ...inScope(req), dischargedAt: { gte: start } } }) },
    }));
    const occupied = await withTenant(db, tenantId, (tx) => tx.admission.findMany({ where: { ...inScope(req), status: "ADMITTED" }, include: { patient: { select: { fullName: true, patientNo: true, allergies: true, allergyStatus: true } }, dischargePlan: { select: { draftAt: true, wardAt: true } } } }));
    const who = await names(occupied.map((a) => a.doctorId));
    // How each patient is doing and what is due is part of the clinical record; the desk sees who is where.
    const clinical = hasPermission(req, "clinical:read"), ids = occupied.map((a) => a.id);
    const care = clinical ? await withTenant(db, tenantId, async (tx) => ({ watch: await watch(tx, tenantId, occupied), doses: await dueDoses(tx, tenantId, ids, 0) })) : null;
    const careOf = (id: string) => { const w = care?.watch.get(id); if (!w) return null; const d = care!.doses.filter((x) => x.admissionId === id); return { ...w, latest: w.latest && { at: w.latest.at, score: w.latest.score }, dosesDue: d.filter((x) => x.state === "DUE").length, dosesLate: d.filter((x) => x.state === "LATE").length }; };
    const byBed = new Map(occupied.map((a) => [a.bedId, a]));
    const out = wards.map((w) => ({
      id: w.id, name: w.name, kind: w.kind, dailyRatePaise: w.dailyRatePaise, active: w.active, branchId: w.branchId,
      beds: w.beds.map((b) => { const a = byBed.get(b.id); return { id: b.id, code: b.code, status: b.status, active: b.active, admission: a ? { id: a.id, admissionNo: a.admissionNo, patientName: a.patient.fullName, patientNo: a.patient.patientNo, admittedAt: a.admittedAt, expectedDischargeOn: a.expectedDischargeOn, doctorName: who.get(a.doctorId) ?? null, allergies: a.patient.allergies, allergyStatus: a.patient.allergyStatus, leaving: !!a.dischargePlan, care: careOf(a.id) } : null }; }),
    }));
    const beds = out.filter((w) => w.active).flatMap((w) => w.beds.filter((b) => b.active));
    const n = (s: string) => beds.filter((b) => b.status === s).length;
    const usable = beds.length - n("MAINTENANCE");
    return { wards: out, totals: { beds: beds.length, occupied: n("OCCUPIED"), available: n("AVAILABLE"), cleaning: n("CLEANING"), maintenance: n("MAINTENANCE"), occupancyPct: usable ? Math.round((n("OCCUPIED") / usable) * 1000) / 10 : 0 }, today };
  });

  // ── wards and beds ──
  app.post("/ipd/wards", { ...manage, config: { care: "normal" } }, async (req, reply) => {
    const input = z.object({ name: z.string().trim().min(2).max(60), kind: z.enum(KINDS), dailyRatePaise: z.number().int().min(0).max(10_000_000), bedCount: z.number().int().min(0).max(300).default(0), bedPrefix: z.string().trim().min(1).max(6).optional() }).parse(req.body);
    const tenantId = staff(req).tid;
    const prefix = (input.bedPrefix ?? input.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 3)).toUpperCase();
    const ward = await withTenant(db, tenantId, async (tx) => {
      const w = await tx.ward.create({ data: { tenantId, branchId: req.access!.branchId, name: clean(input.name), kind: input.kind, dailyRatePaise: input.dailyRatePaise } }).catch((e) => conflict(e, "This branch already has a ward with that name"));
      if (input.bedCount) await tx.bed.createMany({ data: Array.from({ length: input.bedCount }, (_, i) => ({ tenantId, wardId: w.id, code: `${prefix}-${String(i + 1).padStart(2, "0")}` })) });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "ipd.ward.create", entity: "ward", entityId: w.id, meta: { name: w.name, beds: input.bedCount } } });
      return w;
    });
    return reply.code(201).send(ward);
  });

  app.patch("/ipd/wards/:id", { ...manage, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = z.object({ name: z.string().trim().min(2).max(60).optional(), kind: z.enum(KINDS).optional(), dailyRatePaise: z.number().int().min(0).max(10_000_000).optional(), active: z.boolean().optional() }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const w = await tx.ward.findFirst({ where: { id, ...inScope(req) }, include: { beds: true } });
      if (!w) throw httpError(404, "Ward not found");
      if (input.active === false && w.beds.some((b) => b.status === "OCCUPIED")) throw httpError(409, "There are patients in this ward. Transfer or discharge them first");
      // Changing the rate affects patients admitted from now on; those already in a bed keep the rate recorded on their stay.
      return tx.ward.update({ where: { id }, data: { ...input, ...(input.name ? { name: clean(input.name) } : {}) } }).catch((e) => conflict(e, "This branch already has a ward with that name"));
    });
  });

  app.post("/ipd/wards/:id/beds", { ...manage, config: { care: "normal" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { count } = z.object({ count: z.number().int().min(1).max(100) }).parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const w = await tx.ward.findFirst({ where: { id, ...inScope(req) }, include: { beds: { select: { code: true } } } });
      if (!w) throw httpError(404, "Ward not found");
      const prefix = w.beds[0]?.code.split("-")[0] ?? w.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase();
      const have = new Set(w.beds.map((b) => b.code));
      const codes: string[] = [];
      for (let n = w.beds.length + 1; codes.length < count; n++) { const c = `${prefix}-${String(n).padStart(2, "0")}`; if (!have.has(c)) codes.push(c); }
      await tx.bed.createMany({ data: codes.map((code) => ({ tenantId, wardId: id, code })) });
      return reply.code(201).send({ added: codes });
    });
  });

  // A bed cannot be marked occupied by hand: only an admission does that. Cleaners and nurses free it; managers retire it.
  app.patch("/ipd/beds/:id", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = z.object({ status: z.enum(["AVAILABLE", "CLEANING", "MAINTENANCE"]).optional(), active: z.boolean().optional() }).parse(req.body);
    if (input.active !== undefined) await need(req, "ipd:manage");
    return withTenant(db, staff(req).tid, async (tx) => {
      const b = await tx.bed.findFirst({ where: { id, ward: { ...inScope(req) } } });
      if (!b) throw httpError(404, "Bed not found");
      // Decided by the update itself: a patient may be put into the bed at the same moment.
      if ((await tx.bed.updateMany({ where: { id, status: { not: "OCCUPIED" } }, data: input })).count !== 1) throw httpError(409, "A patient is in this bed");
      return tx.bed.findUniqueOrThrow({ where: { id } });
    });
  });

  // ── admissions ──
  app.get("/ipd/admissions", read, async (req) => {
    const q = z.object({ status: z.enum(["ADMITTED", "DISCHARGED", "CANCELLED"]).default("ADMITTED"), q: z.string().trim().max(60).optional(), limit: z.coerce.number().int().min(1).max(200).default(80), patientId: z.string().uuid().optional(), ...pageParams }).parse(req.query);
    const where: Prisma.AdmissionWhereInput = { ...inScope(req), status: q.status, ...(q.patientId ? { patientId: q.patientId } : {}), ...(q.q ? { OR: [{ admissionNo: { contains: q.q, mode: "insensitive" } }, { patient: { fullName: { contains: q.q, mode: "insensitive" } } }, { patient: { patientNo: { contains: q.q, mode: "insensitive" } } }] } : {}) };
    const total = q.page ? await withTenant(db, staff(req).tid, (tx) => tx.admission.count({ where })) : 0;
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.admission.findMany({
      where,
      include: { patient: { select: { id: true, fullName: true, patientNo: true, gender: true, dateOfBirth: true, dobEstimated: true, allergies: true, allergyStatus: true } }, bed: { include: { ward: { select: { name: true } } } } },
      orderBy: q.status === "ADMITTED" ? [{ admittedAt: "asc" }, { id: "asc" }] : [{ dischargedAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: q.limit }),
    }));
    const who = await names(rows.map((r) => r.doctorId));
    const out = rows.map((r) => ({ id: r.id, admissionNo: r.admissionNo, status: r.status, admittedAt: r.admittedAt, dischargedAt: r.dischargedAt, dischargeType: r.dischargeType, reason: r.reason, expectedDischargeOn: r.expectedDischargeOn, patient: r.patient, doctorId: r.doctorId, doctorName: who.get(r.doctorId) ?? null, ward: r.bed?.ward.name ?? null, bedCode: r.bed?.code ?? null }));
    return q.page ? { rows: out, total } : out;
  });

  app.post("/ipd/admissions", { ...write, config: { care: admissionCare } }, async (req, reply) => {
    const input = stayInput.extend({ patientId: z.string().uuid() }).parse(req.body);
    const tenantId = staff(req).tid;
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      if (!(await areDoctors(tx, tenantId, [input.doctorId]))) throw httpError(400, "Choose a doctor who works at this hospital now");
      return admit(tx, req, input);
    }));
  });

  const load = async (tx: TenantTx, id: string, req: Parameters<typeof inScope>[0]) => {
    const a = await tx.admission.findFirst({ where: { id, ...inScope(req) }, include: { patient: true, bed: { include: { ward: true } }, stays: { orderBy: { fromAt: "asc" } }, notes: { orderBy: { createdAt: "desc" }, take: 300, include: { correctedBy: { select: { id: true, withdrawn: true, reason: true, authorId: true, createdAt: true } } } }, erVisit: { select: { id: true, arrivalNo: true, arrivedAt: true } } } });
    if (!a) throw httpError(404, "Admission not found");
    return a;
  };

  type Note = Awaited<ReturnType<typeof load>>["notes"][number];
  const noteOut = (who: Map<string, string | null>) => (n: Note) => ({ id: n.id, kind: n.kind, text: n.text, vitals: n.vitals, score: n.score, corrects: n.correctsId, reason: n.reason, recordedAt: n.recordedAt ?? n.createdAt, sentLate: !!n.recordedAt && !n.correctsId && n.createdAt.getTime() - n.recordedAt.getTime() > 120_000, createdAt: n.createdAt, author: who.get(n.authorId) ?? null });

  // The printed summary goes to the patient at the desk and with the insurance claim, so the people who do those need it too.
  const summaryReaders = ["clinical:read", "insurance:write", "ipd:discharge"];

  app.get("/ipd/admissions/:id", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const a = await withTenant(db, staff(req).tid, async (tx) => { const a = await load(tx, id, req); await noteView(tx, req, "ipd.view", "admission", id); return a; });
    // The desk that admits, moves and bills the patient works with the front of this page. What doctors and nurses write is for people with access to the clinical record.
    const clinical = hasPermission(req, "clinical:read");
    const who = await names([a.doctorId, a.dischargedBy, ...a.notes.flatMap((n) => [n.authorId, n.correctedBy?.authorId ?? null])]);
    const end = a.dischargedAt ?? new Date();
    const stays = a.stays.map((s) => { const days = stayDays(s.fromAt, s.toAt ?? end); return { id: s.id, ward: s.wardName, bed: s.bedCode, dailyRatePaise: s.dailyRatePaise, fromAt: s.fromAt, toAt: s.toAt, days, amountPaise: days * s.dailyRatePaise }; });
    return {
      id: a.id, admissionNo: a.admissionNo, status: a.status, admittedAt: a.admittedAt, dischargedAt: a.dischargedAt, dischargeType: a.dischargeType, reason: a.reason, provisionalDiagnosis: clinical ? a.provisionalDiagnosis : null, expectedDischargeOn: a.expectedDischargeOn,
      summary: clinical ? a.summary : null, invoiceId: a.invoiceId, billStatus: a.billStatus, doctorId: a.doctorId, doctorName: who.get(a.doctorId) ?? null,
      patient: { id: a.patient.id, fullName: a.patient.fullName, patientNo: a.patient.patientNo, gender: a.patient.gender, dateOfBirth: a.patient.dateOfBirth, dobEstimated: a.patient.dobEstimated, phone: a.patient.phone, allergies: a.patient.allergies, allergyStatus: a.patient.allergyStatus },
      bed: a.bed ? { id: a.bed.id, code: a.bed.code, ward: a.bed.ward.name } : null, /** In an intensive care bed at some time of this stay, so there is a chart of it. */ intensive: a.stays.some((s) => s.intensive), stays, bedChargesPaise: stays.reduce((x, s) => x + s.amountPaise, 0),
      // What this person may do here, so that the page offers nothing the server would refuse.
      may: { readNotes: clinical, nursingNotes: may(req, "vitals:write"), doctorNotes: may(req, "clinical:write"), medicines: may(req, "ipd:medicines"), summaryPdf: summaryReaders.some((p) => hasPermission(req, p)) },
      emergency: a.erVisit[0] ?? null,
      // What is in force. An entry that was corrected or withdrawn is in `replaced`, with what became of it.
      notes: (clinical ? a.notes : []).filter((n) => !n.correctedBy && !n.withdrawn).map(noteOut(who)).sort((x, y) => y.recordedAt.getTime() - x.recordedAt.getTime()),
      replaced: (clinical ? a.notes : []).filter((n) => n.correctedBy).map((n) => ({ ...noteOut(who)(n), withdrawn: n.correctedBy!.withdrawn, why: n.correctedBy!.reason, replacedAt: n.correctedBy!.createdAt, replacedBy: who.get(n.correctedBy!.authorId) ?? null, byId: n.correctedBy!.id })),
    };
  });

  // Who may write what: nurses their notes and readings, doctors their rounds and orders. Being able to admit a patient is not enough for either.
  const NOTE_NEEDS = { NOTE: "vitals:write", VITALS: "vitals:write", ROUND: "clinical:write", ORDER: "clinical:write" } as const;
  app.post("/ipd/admissions/:id/notes", { preHandler: [gate, staffGuard("vitals:write", "clinical:write")], config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = z.object({ kind: z.enum(["NOTE", "VITALS", "ROUND", "ORDER"]), text: z.string().trim().min(1).max(2000).optional(), vitals: vitals.optional(), /** Answered with the first set of readings, where the score needs to know. */ pregnant: z.boolean().optional(), /** When it was made, if a phone without a connection sends it later. */ recordedAt: z.coerce.date().optional() }).parse(req.body);
    if (input.kind === "VITALS" ? !input.vitals : !input.text) throw httpError(400, input.kind === "VITALS" ? "Enter at least one reading" : "Write the note");
    if (!(input.kind === "NOTE" && may(req, "clinical:write"))) await need(req, NOTE_NEEDS[input.kind]);
    const tenantId = staff(req).tid;
    const note = await withTenant(db, tenantId, (tx) => onceFromPhone(tx, req, "ADMISSION_NOTE", { recordedAt: input.recordedAt }, async () => {
      const at = recordedAt(input.recordedAt);
      const a = await tx.admission.findFirst({ where: { id, ...inScope(req) }, include: { patient: { select: { dateOfBirth: true, gender: true } } } });
      if (!a) throw httpError(404, "Admission not found");
      // Something noted at the bedside before the patient left still belongs in the record, even if it arrives just after.
      if (a.status !== "ADMITTED" && !(a.status === "DISCHARGED" && at && a.dischargedAt && at < a.dischargedAt)) throw closedStay();
      if (at && at < a.admittedAt) throw httpError(400, "The time on this entry is before the patient was admitted");
      const when = at && Date.now() - at.getTime() > 60_000 ? at : null;
      if (input.kind !== "VITALS") return tx.admissionNote.create({ data: { tenantId, admissionId: id, kind: input.kind, text: input.text, recordedAt: when, authorId: staff(req).sub } });
      if (input.pregnant !== undefined) { const was = await latestPlan(tx, id); if (was?.pregnant !== input.pregnant) await tx.observationPlan.create({ data: { tenantId, admissionId: id, spo2Scale: was?.spo2Scale ?? 1, pregnant: input.pregnant, intervalMinutes: was?.intervalMinutes, intervalLevel: was?.intervalLevel, reason: was?.reason, setBy: staff(req).sub } }); }
      return saveReadings(tx, req, a, { vitals: input.vitals!, at: when });
    }, (nid) => tx.admissionNote.findFirstOrThrow({ where: { id: nid } })));
    return reply.code(201).send(note);
  });

  app.post("/ipd/admissions/:id/transfer", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = z.object({ bedId: z.string().uuid(), reason: z.string().trim().min(3).max(200) }).parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const a = await lockAdmission(tx, id, req.access!.branchIds);
      if (a.status !== "ADMITTED") throw closedStay();
      if (a.bedId === input.bedId) throw httpError(400, "The patient is already in that bed");
      const bed = await tx.bed.findFirst({ where: { id: input.bedId, active: true, ward: { ...inScope(req), active: true } }, include: { ward: true } });
      if (!bed) throw httpError(404, "Bed not found");
      if (bed.status !== "AVAILABLE") throw httpError(409, `Bed ${bed.code} is ${bed.status.toLowerCase()}`);
      if ((await tx.bed.updateMany({ where: { id: bed.id, status: "AVAILABLE" }, data: { status: "OCCUPIED" } })).count !== 1) throw httpError(409, "Someone else has just taken that bed");
      const now = new Date();
      await tx.bedStay.updateMany({ where: { admissionId: id, toAt: null }, data: { toAt: now } });
      if (a.bedId) await tx.bed.update({ where: { id: a.bedId }, data: { status: "CLEANING" } });
      await tx.bedStay.create({ data: { tenantId, admissionId: id, bedId: bed.id, wardName: bed.ward.name, bedCode: bed.code, wardKind: bed.ward.kind, intensive: isIntensive(bed), dailyRatePaise: bed.ward.dailyRatePaise, fromAt: now } });
      await tx.admissionNote.create({ data: { tenantId, admissionId: id, kind: "NOTE", text: `Moved to ${bed.ward.name}, bed ${bed.code}. ${input.reason}`, authorId: staff(req).sub } });
      await audit(tx, tenantId, staff(req).sub, "ipd.transfer", id, { to: bed.code, reason: input.reason });
      return tx.admission.update({ where: { id }, data: { bedId: bed.id } });
    });
  });

  // ── discharge ──
  // The outcome and the summary are a clinical decision (ipd:discharge). The bill belongs to whoever may bill (billing:write): someone with both
  // does it in one step; otherwise the patient is discharged, the bed is freed, and the stay waits in the list of bills to raise.
  app.post("/ipd/admissions/:id/discharge", { preHandler: [gate, staffGuard("ipd:discharge")], config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = z.object({ type: z.enum(["RECOVERED", "REFERRED", "LAMA", "ABSCONDED", "DEATH"]), summary, overrides: acknowledgements, billLater: z.boolean().default(false) }).and(finalBillInput).parse(req.body);
    const mayBill = hasPermission(req, "billing:write");
    if (!mayBill && (input.extraCharges.length || input.discountPaise || input.payment || input.company)) throw httpError(403, "Charges, discounts and payments are added by the billing desk. Discharge the patient without them; the desk will prepare the final bill.");
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } }), asksFeedback = await moduleOn(db, tenantId, "feedback");
    return once(db, req, reply, 200, async (tx) => {
      const a = await lockAdmission(tx, id, req.access!.branchIds);
      if (a.status !== "ADMITTED") throw httpError(409, "This patient has already been discharged");
      // Medicines to take home pass the same check as any prescription, before anything is closed.
      const home = input.type === "DEATH" ? [] : input.summary.takeHome ?? [];
      if (home.length) {
        const meds = await tx.medicine.findMany({ where: { id: { in: home.flatMap((m) => m.medicineId ?? []) } } });
        const check = await runCheck(tx, { stage: "PRESCRIBE", patientId: a.patientId, lines: home.map((m) => ({ name: m.name, medicine: meds.find((x) => x.id === m.medicineId) ?? null })), leavingWard: true });
        const answered = requireAnswers(check, input.overrides, "sign");
        if (answered.length) await tx.safetyOverride.createMany({ data: answered.map((r) => ({ ...r, tenantId, stage: "PRESCRIBE", patientId: a.patientId, admissionId: id, createdBy: staff(req).sub })) });
        (input.summary as Record<string, unknown>)["safety"] = snapshot(check);
      }
      const now = new Date();
      await stopAll(tx, req, id, input.type === "DEATH" ? "The patient died" : "Discharged");
      await closeIcu(tx, req, id, now);
      await tx.deteriorationAlert.updateMany({ where: { admissionId: id, status: "OPEN" }, data: { status: "CLOSED" } });
      await tx.bedStay.updateMany({ where: { admissionId: id, toAt: null }, data: { toAt: now } });
      if (a.bedId) await tx.bed.update({ where: { id: a.bedId }, data: { status: "CLEANING" } });
      await tx.admission.update({ where: { id }, data: { status: "DISCHARGED", dischargedAt: now, dischargeType: input.type, dischargedBy: staff(req).sub, summary: input.summary as never, billStatus: "PENDING" } });
      await recordWritten(tx, { tenantId, branchId: a.branchId, patientId: a.patientId, link: { admissionId: id }, stage: "FINAL", text: input.summary.diagnosis, by: staff(req).sub });
      const bill = mayBill && !input.billLater ? await raiseFinalBill(tx, req, { ...a, dischargedAt: now }, input, tenant.slug.slice(0, 3).toUpperCase()) : null;
      if (!bill) {
        // Nothing to charge and nothing noted: there is no bill to wait for.
        const acc = await stayAccount(tx, { ...a, dischargedAt: now });
        if (acc.stayPaise === 0 && acc.theatreUnpriced.length === 0) await tx.admission.update({ where: { id }, data: { billStatus: "NOTHING_TO_BILL" } });
      }
      await notifyPatient(tx, { tenantId, patientId: a.patientId, screen: "stays", title: "Discharge summary ready", body: "Open the app to read it.", dedupeKey: `discharge:${id}` });
      await audit(tx, tenantId, staff(req).sub, "ipd.discharge", id, { type: input.type, billedPaise: bill?.invoice?.totalPaise ?? 0 });
      // Ask how it went: the link is sent now and works whenever they open it.
      if (input.type !== "DEATH" && asksFeedback && (await messagingOn(tx, tenant))) {
        const token = randomBytes(12).toString("base64url");
        const f = await tx.feedback.create({ data: { tenantId, branchId: a.branchId, patientId: a.patientId, token, context: "ADMISSION", doctorId: a.doctorId } });
        const base = (process.env["PUBLIC_WEB_URL"] ?? "http://localhost:5173").replace(/\/$/, "");
        await enqueue(tx, { tenantId, patientId: a.patientId, template: "FEEDBACK", dedupeKey: `feedback:${f.id}`, vars: () => ({ hospital: tenant.name, link: `${base}/f/${tenantId}/${token}` }) });
      }
      return { admission: await tx.admission.findUniqueOrThrow({ where: { id } }), invoice: bill?.invoice ?? null, settled: bill?.settled ?? [], outstandingPaise: await owed(tx, a.patientId) };
    });
  });
  const owed = async (tx: TenantTx, patientId: string) => (await withPatientDue(tx, await tx.invoice.findMany({ where: { patientId, status: { in: ["UNPAID", "PARTIAL"] } }, select: { id: true, totalPaise: true, paidPaise: true, creditedPaise: true } }))).reduce((n, i) => n + i.duePaise, 0);

  // ── the money side of a stay ──
  const bill = { preHandler: [gate, staffGuard("billing:write")], config: { care: "always" as const } };
  const stayView = (tx: TenantTx, id: string, req: Parameters<typeof inScope>[0]) => load(tx, id, req).then(async (a) => ({ a, account: await stayAccount(tx, a) }));

  app.get("/ipd/admissions/:id/account", { preHandler: [gate, staffGuard("billing:read")] }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { companyId } = z.object({ companyId: z.string().uuid().optional() }).parse(req.query);
    const { a, account, forCompanyPaise } = await withTenant(db, staff(req).tid, async (tx) => { const v = await stayView(tx, id, req); return { ...v, forCompanyPaise: companyId ? await stayForCompany(tx, companyId, v.account) : null }; });
    const who = await names(account.charges.map((c) => c.createdBy));
    return { admissionId: a.id, billStatus: a.billStatus, invoiceId: a.invoiceId, forCompanyPaise, ...account, charges: account.charges.map((c) => ({ ...c, by: who.get(c.createdBy) ?? null })) };
  });

  app.get("/ipd/admissions/:id/interim-bill.pdf", { preHandler: [gate, staffGuard("billing:read")] }, async (req, reply: FastifyReply) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    const { a, account, hospital } = await withTenant(db, tenantId, async (tx) => { const v = await stayView(tx, id, req); return { ...v, hospital: await headOf(tx, tenantId, v.a.branchId) }; });
    if (a.invoiceId) throw httpError(409, "The final bill has been raised. Print that instead.");
    const who = await names([a.doctorId]);
    const bytes = await interimBillPdf({
      hospital, patient: { name: a.patient.fullName, patientNo: a.patient.patientNo }, admissionNo: a.admissionNo, admittedAt: a.admittedAt,
      ward: a.bed ? `${a.bed.ward.name}, bed ${a.bed.code}` : "", doctor: who.get(a.doctorId) ?? "", at: new Date(), account,
    });
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${a.admissionNo}-interim-bill.pdf"`).header("cache-control", "private, no-store").send(bytes);
  });

  // The final bill, raised once, after the clinical discharge.
  app.post("/ipd/admissions/:id/bill", bill, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = finalBillInput.parse(req.body ?? {});
    const prefix = await prefixOf(db, staff(req).tid);
    return once(db, req, reply, 201, async (tx) => {
      const a = await lockAdmission(tx, id, req.access!.branchIds);
      if (a.status !== "DISCHARGED") throw httpError(409, "The final bill is raised after the doctor discharges the patient. Print an interim bill, or take a deposit, until then.");
      if (a.billStatus !== "PENDING") throw httpError(409, "The final bill for this stay has already been raised");
      const out = await raiseFinalBill(tx, req, a, input, prefix);
      return { ...out, outstandingPaise: await owed(tx, a.patientId) };
    });
  });

  app.get("/ipd/admissions/:id/summary.pdf", { preHandler: [gate, staffGuard("ipd:read"), staffGuard(...summaryReaders)] }, async (req, reply: FastifyReply) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    const { a, hospital } = await withTenant(db, tenantId, async (tx) => { const a = await load(tx, id, req); await noteView(tx, req, "ipd.summary_view", "admission", id); return { a, hospital: await headOf(tx, tenantId, a.branchId) }; });
    if (a.status !== "DISCHARGED" || !a.summary) throw httpError(409, "The discharge summary is ready once the patient is discharged");
    const who = await names([a.doctorId, a.dischargedBy]);
    const s = a.summary as z.infer<typeof summary>;
    const bytes = await dischargeSummaryPdf({
      hospital, signedBy: who.get(a.dischargedBy ?? "") ?? "",
      patient: { name: a.patient.fullName, patientNo: a.patient.patientNo, gender: a.patient.gender, ageYears: a.patient.dateOfBirth ? ageOn(a.patient.dateOfBirth, a.dischargedAt!) : null, phone: a.patient.phone, allergies: a.patient.allergies, allergyStatus: a.patient.allergyStatus },
      admissionNo: a.admissionNo, admittedAt: a.admittedAt, dischargedAt: a.dischargedAt!, type: a.dischargeType!, doctor: who.get(a.doctorId) ?? "", ward: a.stays.map((x) => `${x.wardName} ${x.bedCode}`).join(", then "), reason: a.reason, summary: s,
    });
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${a.admissionNo}-discharge.pdf"`).send(bytes);
  });
}
