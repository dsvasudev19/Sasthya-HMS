import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { pageOf, pageParams } from "../paging";
import { pageInGroups } from "../pageGroups";
import {
  bloodFits, bloodOrder, BLOOD_ABO, BLOOD_COMPONENTS, DEFERRAL_REASONS, donationOutcome, donorProblems, groupText, INFECTION_TESTS, longestExpiry, REACTION_IMPUTABILITY, REACTION_NATURE, REACTION_OUTCOME, REACTION_SYMPTOMS,
  type Abo, type BloodComponent, type DeferralReason, type InfectionTest, type Rh,
} from "@hms/clinical-safety";
import { addDaysTo, istDate, ymdSchema } from "@hms/contracts";
import { nextSeq, withTenant, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { hasPermission, inScope, need } from "../authz";
import { auditBlood, centreOf, endReservation, freeLapsed, licensedCentre, LIVE_ISSUE, lockIssue, lockRequest, lockUnit, mayIssue, patientGroup, RED_CELLS, releaseRequest, usable } from "../blood";
import { compatibilityPdf } from "../bloodSlip";
import { bloodRegister, REGISTERS, type RegisterName } from "../bloodRegisters";
import { OPEN_ER } from "../care";
import { cell, CSV_BOM } from "../exports";
import { featureGate } from "../gates";
import { istYear, staff, staffGuard, startOfDay } from "../guards";
import { once } from "../idempotency";
import { ageIn } from "../lab";
import { chargeForModule, uncharge } from "../moduleCharge";
import { staffNames } from "../names";
import { inUse } from "../patients";
import { headOf } from "../tax";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const keys = <T extends object>(o: T) => z.enum(Object.keys(o) as [string, ...string[]]);
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const abo = z.enum(BLOOD_ABO), rh = z.enum(["POS", "NEG"]), component = keys(BLOOD_COMPONENTS) as unknown as z.ZodEnum<{ [K in BloodComponent]: K }>;
const past = z.coerce.date().refine((d) => d.getTime() <= Date.now() + 120_000, "This time is in the future").refine((d) => d.getTime() > Date.now() - 60 * 86_400_000, "This time is more than two months ago");
const number = z.string().trim().min(3).max(40).regex(/^[\w/.-]+$/, "Use the letters, digits and dashes printed on the bag").transform((v) => v.toUpperCase());
const endOfDay = (ymd: string) => new Date(startOfDay(ymd).getTime() + 86_400_000 - 1000);
const dayStr = (d: Date | null) => d && d.toISOString().slice(0, 10);
const vitals = z.object({ temperatureC: z.number().min(30).max(45).optional(), pulse: z.number().int().min(0).max(300).optional(), systolic: z.number().int().min(0).max(320).optional(), diastolic: z.number().int().min(0).max(220).optional(), respRate: z.number().int().min(0).max(90).optional(), spo2: z.number().int().min(0).max(100).optional() });

const receive = z.object({ unitNo: number, component, abo, rh, volumeMl: z.number().int().min(10).max(1000), collectedOn: ymdSchema, expiresOn: ymdSchema, sourceCentre: text(2, 120), sourceCertificate: text(2, 80), location: z.string().trim().max(60).optional() });
const requestInput = z.object({
  patientId: z.string().uuid(), component, quantity: z.number().int().min(1).max(20), urgency: z.enum(["ROUTINE", "URGENT", "EMERGENCY"]), indication: text(3, 300), neededBy: z.coerce.date().optional(), consent: z.boolean(),
  admissionId: z.string().uuid().optional(), erVisitId: z.string().uuid().optional(), surgeryId: z.string().uuid().optional(),
}).refine((v) => v.consent || v.urgency === "EMERGENCY", { message: "Record that the patient or the family has agreed. Only an emergency can go ahead without it", path: ["consent"] });
const donationInput = z.object({
  donationNo: number, donorKind: z.enum(["VOLUNTARY", "REPLACEMENT"]), replacementFor: z.string().trim().max(120).optional(), collectedAt: past, volumeMl: z.union([z.literal(350), z.literal(450)]), bagType: z.enum(["SINGLE", "DOUBLE", "TRIPLE", "QUADRUPLE"]),
  anticoagulant: z.enum(["CPDA-1", "CPD-SAGM", "OTHER"]), bagLot: text(1, 60), bagMaker: z.string().trim().max(80).optional(), weightKg: z.number().int().min(30).max(250), hbTenths: z.number().int().min(50).max(250), systolic: z.number().int().min(60).max(260), diastolic: z.number().int().min(30).max(160),
  pulse: z.number().int().min(30).max(200), temperatureTenths: z.number().int().min(340).max(420).optional(),
  /** Asked today, each answered: fit and rested, no illness or medicine, no risk of infection. */
  questionnaire: z.object({ wellToday: z.literal(true, "The donor must feel well today"), noRecentIllness: z.literal(true, "Defer a donor who was ill or takes a medicine"), noInfectionRisk: z.literal(true, "Defer a donor with a risk of infection"), notes: z.string().trim().max(300).optional() }),
  consent: z.literal(true, "The donor has to agree in writing, to the donation and to the tests"), examinedBy: z.string().uuid(),
});
const componentsInput = z.object({ abo, rh, components: z.array(z.object({ component, volumeMl: z.number().int().min(10).max(600), expiresOn: ymdSchema, location: z.string().trim().max(60).optional() })).min(1).max(5) })
  .refine((v) => new Set(v.components.map((c) => c.component)).size === v.components.length, { message: "Each component once", path: ["components"] }).refine((v) => !v.components.some((c) => c.component === "WHOLE_BLOOD") || v.components.length === 1, { message: "Whole blood is not divided into components", path: ["components"] });
const reactionInput = z.object({ onsetAt: past, symptoms: z.array(keys(Object.assign({}, ...Object.values(REACTION_SYMPTOMS)) as Record<string, string>)).max(40), otherSymptom: z.string().trim().max(200).optional(), vitalsBefore: vitals.default({}), vitalsAfter: vitals.default({}), anaesthesia: z.enum(["GA", "SPINAL", "LA"]).optional(), actionTaken: text(3, 500), volumeMl: z.number().int().min(0).max(1000).optional() })
  .refine((v) => v.symptoms.length > 0 || !!v.otherSymptom, { message: "Choose or write what was noticed", path: ["symptoms"] });
const reviewInput = z.object({ nature: keys(REACTION_NATURE), outcome: keys(REACTION_OUTCOME), imputability: keys(REACTION_IMPUTABILITY), clericalCheck: text(2, 300), investigations: z.record(z.string().max(60), z.string().trim().max(200)).default({}), note: z.string().trim().max(1000).optional(), reportedOn: ymdSchema.optional(), programmeRef: z.string().trim().max(60).optional() });

const PATIENT = { id: true, fullName: true, patientNo: true, gender: true, dateOfBirth: true, bloodGroup: true } as const;

/** The blood bank: bags in and out, and for a licensed centre donors, testing and components. Gated as the "blood_bank" feature. */
export default async function bloodRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "blood_bank");
  const as = (...p: string[]) => ({ preHandler: [gate, staffGuard(...p)] });
  const read = as("blood:read"), bank = as("blood:bank");
  const run = <T>(req: FastifyRequest, fn: (tx: TenantTx) => Promise<T>) => withTenant(db, staff(req).tid, fn);
  const me = (req: FastifyRequest) => ({ tenantId: staff(req).tid, by: staff(req).sub });
  const taken = (what: string) => (e: unknown): never => { if ((e as { code?: string }).code === "P2002") throw httpError(409, what, { code: "ALREADY_EXISTS" }); throw e; };

  // ── set-up ──
  app.get("/blood/setup", read, async (req) => {
    const centre = await run(req, (tx) => tx.bloodCentre.findFirst({ where: { branchId: req.access!.branchId } }));
    const { INFECTION_TEST: _hidden, ...reasons } = DEFERRAL_REASONS;
    return { centre: centre && { ...centre, licenceValidUntil: dayStr(centre.licenceValidUntil) }, lists: { components: BLOOD_COMPONENTS, tests: INFECTION_TESTS, deferrals: reasons, symptoms: REACTION_SYMPTOMS, nature: REACTION_NATURE, outcome: REACTION_OUTCOME, imputability: REACTION_IMPUTABILITY, registers: REGISTERS } };
  });
  app.put("/blood/setup", { ...as("blood:manage"), config: { care: "normal" } }, async (req) => {
    const i = z.object({ kind: z.enum(["STORAGE", "LICENSED"]), name: text(2, 120), licenceNo: z.string().trim().max(60).optional(), licenceValidUntil: ymdSchema.optional(), motherCentre: z.string().trim().max(120).optional(), sampleHours: z.number().int().min(1).max(72).default(72), fees: z.partialRecord(component, z.string().uuid()).default({}) })
      .refine((v) => v.kind !== "LICENSED" || (v.licenceNo ?? "").length >= 3, { message: "Enter the licence number. Without a licence this can only be a storage centre", path: ["licenceNo"] }).refine((v) => v.kind !== "STORAGE" || (v.motherCentre ?? "").length >= 2, { message: "Name the licensed centre that supplies you", path: ["motherCentre"] }).parse(req.body);
    const { tenantId, by } = me(req), branchId = req.access!.branchId;
    return run(req, async (tx) => {
      const ids = [...new Set(Object.values(i.fees))];
      if ((await tx.feeItem.count({ where: { id: { in: ids }, active: true } })) !== ids.length) throw httpError(404, "That item is no longer on the price list");
      if (i.kind === "STORAGE" && (await tx.bloodDonation.count({ where: { branchId } }))) throw httpError(409, "Blood was already collected here, so this stays a licensed centre");
      const data = { kind: i.kind, name: i.name, licenceNo: i.licenceNo || null, licenceValidUntil: i.licenceValidUntil ? new Date(i.licenceValidUntil) : null, motherCentre: i.motherCentre || null, sampleHours: i.sampleHours, fees: i.fees as Prisma.InputJsonObject, updatedBy: by, updatedAt: new Date() };
      const c = await tx.bloodCentre.upsert({ where: { tenantId_branchId: { tenantId, branchId } }, create: { tenantId, branchId, ...data }, update: data });
      await auditBlood(tx, req, "blood.setup", "blood_centre", c.id, { kind: i.kind, licenceNo: i.licenceNo ?? null });
      return { ...c, licenceValidUntil: dayStr(c.licenceValidUntil) };
    });
  });

  app.get("/blood/summary", read, async (req) => {
    const now = new Date(), soon = new Date(now.getTime() + 3 * 86_400_000), month = startOfDay(`${istDate().slice(0, 7)}-01`);
    return run(req, async (tx) => {
      const units = await tx.bloodUnit.findMany({ where: { ...inScope(req), status: { in: ["QUARANTINE", "AVAILABLE", "RESERVED"] } }, select: { component: true, abo: true, rh: true, status: true, expiresAt: true } });
      const shelf = units.filter((u) => usable(u, now)), stock = Object.keys(BLOOD_COMPONENTS).map((c) => ({
        component: c, groups: BLOOD_ABO.flatMap((a) => (["POS", "NEG"] as const).map((r) => { const m = shelf.filter((u) => u.component === c && u.abo === a && u.rh === r); return { group: groupText(a, r), free: m.filter((u) => u.status === "AVAILABLE").length, reserved: m.filter((u) => u.status === "RESERVED").length }; })),
      }));
      const out = await tx.bloodIssue.groupBy({ by: ["component"], where: { ...inScope(req), issuedAt: { gte: month }, status: { not: "RETURNED" } }, _count: { _all: true } });
      return {
        stock, onShelf: shelf.length, quarantine: units.filter((u) => u.status === "QUARANTINE").length, expired: units.filter((u) => u.expiresAt <= now).length, expiringSoon: shelf.filter((u) => u.expiresAt <= soon).length,
        openRequests: await tx.bloodRequest.count({ where: { ...inScope(req), status: "OPEN" } }), emergencies: await tx.bloodRequest.count({ where: { ...inScope(req), status: "OPEN", urgency: "EMERGENCY" } }),
        withPatients: await tx.bloodIssue.count({ where: { ...inScope(req), status: { in: LIVE_ISSUE } } }), reactionsToReview: await tx.bloodReaction.count({ where: { ...inScope(req), reviewedAt: null } }),
        // The programme's monthly form asks how many units of each component went out.
        issuedThisMonth: out.map((o) => ({ component: o.component, units: o._count._all })),
      };
    });
  });

  // ── bags ──
  app.get("/blood/units", read, async (req) => {
    const q = z.object({ status: z.enum(["SHELF", "QUARANTINE", "ISSUED", "GONE", "EXPIRED"]).default("SHELF"), component: component.optional(), abo: abo.optional(), rh: rh.optional(), q: z.string().trim().max(40).optional(), ...pageParams }).parse(req.query);
    const now = new Date();
    const where = { SHELF: { status: { in: ["AVAILABLE", "RESERVED"] }, expiresAt: { gt: now } }, QUARANTINE: { status: "QUARANTINE" }, ISSUED: { status: "ISSUED" }, GONE: { status: { in: ["TRANSFUSED", "DISCARDED"] } }, EXPIRED: { status: { in: ["QUARANTINE", "AVAILABLE", "RESERVED"] }, expiresAt: { lte: now } } }[q.status];
    const matching: Prisma.BloodUnitWhereInput = { ...inScope(req), ...(q.q ? { unitNo: { contains: q.q, mode: "insensitive" } } : where), ...(q.component ? { component: q.component } : {}), ...(q.abo ? { abo: q.abo } : {}), ...(q.rh ? { rh: q.rh } : {}) };
    const total = q.page ? await run(req, (tx) => tx.bloodUnit.count({ where: matching })) : 0;
    const rows = await run(req, (tx) => tx.bloodUnit.findMany({
      where: matching,
      include: { donation: { select: { status: true } }, bloodCrossmatches: { where: { result: "COMPATIBLE", endedAt: null }, select: { validUntil: true, request: { select: { id: true, requestNo: true, patient: { select: { fullName: true } } } } } } }, orderBy: [{ expiresAt: q.status === "GONE" ? "desc" : "asc" }, { id: "asc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 200 }),
    }));
    const who = await staffNames(db, rows.flatMap((r) => [r.receivedBy, r.releasedBy, r.discardedBy]));
    const list = rows.map(({ bloodCrossmatches: x, donation, ...u }) => ({ ...u, collectedOn: dayStr(u.collectedOn), expired: u.expiresAt <= now, receivedByName: who(u.receivedBy), releasedByName: who(u.releasedBy), discardedByName: who(u.discardedBy), testing: donation?.status ?? "SUPPLIER", keptFor: x[0] && x[0].validUntil > now ? { ...x[0].request, until: x[0].validUntil } : null }));
    return q.page ? { rows: list, total } : list;
  });

  app.post("/blood/units", { ...bank, config: { care: "always" } }, async (req, reply) => {
    const i = receive.parse(req.body), { tenantId, by } = me(req), today = istDate();
    if (i.collectedOn > today) throw httpError(400, "The bag cannot have been collected in the future");
    if (i.expiresOn < today) throw httpError(409, "This bag has already expired. Send it back or destroy it", { code: "EXPIRED" });
    if (i.expiresOn < i.collectedOn) throw httpError(400, "The bag expires before it was collected. Check the label");
    const u = await run(req, async (tx) => {
      await centreOf(tx, req.access!.branchId);
      // Checked first: the same number is on every component of one donation, so only the pair is unique.
      if (await tx.bloodUnit.findFirst({ where: { unitNo: i.unitNo, component: i.component } })) throw httpError(409, "This bag is already in the register", { code: "ALREADY_EXISTS" });
      const u = await tx.bloodUnit.create({ data: { tenantId, branchId: req.access!.branchId, unitNo: i.unitNo, sourceCentre: i.sourceCentre, sourceCertificate: i.sourceCertificate, component: i.component, abo: i.abo, rh: i.rh, volumeMl: i.volumeMl, collectedOn: new Date(i.collectedOn), expiresAt: endOfDay(i.expiresOn), location: i.location, receivedBy: by } });
      await auditBlood(tx, req, "blood.receive", "blood_unit", u.id, { unitNo: u.unitNo, component: u.component, from: i.sourceCentre });
      return u;
    }).catch(taken("This bag is already in the register"));
    return reply.code(201).send(u);
  });

  /** Out of quarantine: a second person groups the bag again and looks at it. For our own donations all five tests must be clear, and whoever entered them cannot release. */
  app.post("/blood/units/:id/release", { ...as("blood:release"), config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ abo, rh, looksGood: z.literal(true, "Do not release a bag that leaks, has clots or has changed colour"), location: z.string().trim().max(60).optional() }).parse(req.body), { by } = me(req);
    return run(req, async (tx) => {
      const u = await lockUnit(tx, id, req.access!.branchIds);
      if (u.status !== "QUARANTINE") throw httpError(409, "This bag is not in quarantine");
      if (u.expiresAt <= new Date()) throw httpError(409, "This bag has expired. Discard it", { code: "EXPIRED" });
      const back = await tx.bloodIssue.findFirst({ where: { unitId: id, status: "RETURNED" }, orderBy: { returnedAt: "desc" }, select: { returnedBy: true } });
      if ([u.receivedBy, back?.returnedBy].includes(by)) throw httpError(403, "Somebody else has to release a bag that you entered or took back", { code: "SECOND_PERSON" });
      if (u.donationId) {
        const d = await tx.bloodDonation.findUniqueOrThrow({ where: { id: u.donationId }, include: { bloodTests: { select: { enteredBy: true } } } });
        if (d.status !== "CLEARED") throw httpError(409, "The infection tests of this donation are not all done and clear", { code: "NOT_CLEARED" });
        if (d.bloodTests.some((t) => t.enteredBy === by)) throw httpError(403, "Somebody else has to release a bag whose tests you entered", { code: "SECOND_PERSON" });
      }
      if (i.abo !== u.abo || i.rh !== u.rh) throw httpError(409, `The label says ${groupText(u.abo, u.rh)} and you found ${groupText(i.abo, i.rh)}. Do not use this bag. Test again, and discard it if it stays different.`, { code: "GROUP_DIFFERS" });
      const out = await tx.bloodUnit.update({ where: { id }, data: { status: "AVAILABLE", regroupedBy: by, regroupedAt: new Date(), regroupAbo: i.abo, regroupRh: i.rh, releasedBy: by, releasedAt: new Date(), ...(i.location ? { location: i.location } : {}) } });
      await auditBlood(tx, req, "blood.release", "blood_unit", id, { unitNo: u.unitNo });
      return out;
    });
  });

  app.post("/blood/units/:id/discard", { ...bank, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: text(3, 200) }).parse(req.body);
    return run(req, async (tx) => {
      const u = await lockUnit(tx, id, req.access!.branchIds);
      if (!["QUARANTINE", "AVAILABLE", "RESERVED"].includes(u.status)) throw httpError(409, u.status === "ISSUED" ? "This bag is with a patient. Take it back first" : "This bag is no longer here");
      const kept = await tx.bloodCrossmatch.findMany({ where: { unitId: id, endedAt: null } });
      for (const x of kept) await tx.bloodCrossmatch.update({ where: { id: x.id }, data: { endedAt: new Date() } });
      const out = await tx.bloodUnit.update({ where: { id }, data: { status: "DISCARDED", discardedBy: me(req).by, discardedAt: new Date(), discardReason: reason } });
      await auditBlood(tx, req, "blood.discard", "blood_unit", id, { unitNo: u.unitNo, reason });
      return out;
    });
  });

  /** One bag from the donor, or the centre it came from, to the patient. Who the donor is, and what they were tested for, only for those who may know. */
  app.get("/blood/units/:id", read, async (req) => {
    const { id } = idParam.parse(req.params), donors = hasPermission(req, "blood:bank"), results = hasPermission(req, "blood:results");
    const u = await run(req, (tx) => tx.bloodUnit.findFirst({
      where: { id, ...inScope(req) }, include: {
        donation: { include: { donor: { select: { id: true, donorNo: true, fullName: true, phone: true } }, bloodTests: { orderBy: { enteredAt: "asc" } }, bloodUnits: { select: { id: true, component: true, status: true } } } },
        bloodCrossmatches: { orderBy: { testedAt: "asc" }, include: { request: { select: { requestNo: true, patient: { select: { id: true, fullName: true, patientNo: true } } } } } },
        bloodIssues: { orderBy: { issuedAt: "asc" }, include: { patient: { select: { id: true, fullName: true, patientNo: true } }, request: { select: { id: true, requestNo: true } }, bloodReactions: { select: { id: true, notedAt: true, nature: true } } } },
      },
    }));
    if (!u) throw httpError(404, "Blood unit not found");
    const who = await staffNames(db, [u.receivedBy, u.releasedBy, u.discardedBy, ...u.bloodCrossmatches.map((x) => x.testedBy), ...u.bloodIssues.flatMap((x) => [x.issuedBy, x.firstCheckBy, x.secondCheckBy, x.returnedBy]), ...(u.donation?.bloodTests ?? []).map((t) => t.enteredBy)]);
    const { donation: d, bloodCrossmatches, bloodIssues, ...unit } = u;
    return {
      ...unit, collectedOn: dayStr(u.collectedOn), receivedByName: who(u.receivedBy), releasedByName: who(u.releasedBy), discardedByName: who(u.discardedBy),
      donation: d && { id: d.id, donationNo: d.donationNo, collectedAt: d.collectedAt, status: results ? d.status : donors ? (d.status === "REACTIVE" ? "HELD" : d.status) : d.status === "CLEARED" ? "CLEARED" : "COLLECTED", donor: donors ? d.donor : null, siblings: d.bloodUnits.filter((x) => x.id !== id), tests: results ? d.bloodTests.map((t) => ({ ...t, enteredByName: who(t.enteredBy) })) : null },
      crossmatches: bloodCrossmatches.map((x) => ({ ...x, testedByName: who(x.testedBy) })), issues: bloodIssues.map((x) => ({ ...x, issuedByName: who(x.issuedBy), firstCheckByName: who(x.firstCheckBy), secondCheckByName: who(x.secondCheckBy), returnedByName: who(x.returnedBy) })),
    };
  });

  // ── donors (licensed centre) ──
  const hideReason = (req: FastifyRequest) => <T extends { restricted: boolean; reasonCode: string; note: string | null }>(d: T) => (d.restricted && !hasPermission(req, "blood:results") ? { ...d, reasonCode: "RESTRICTED", label: "Held back by the medical officer", note: null } : { ...d, label: DEFERRAL_REASONS[d.reasonCode as DeferralReason]?.label ?? d.reasonCode });
  const waiting = (d: { permanentlyDeferred: boolean; deferredUntil: Date | null }) => d.permanentlyDeferred || (!!d.deferredUntil && dayStr(d.deferredUntil)! > istDate());

  app.get("/blood/donors", bank, async (req) => {
    const { q, ...p } = z.object({ q: z.string().trim().max(60).optional(), ...pageParams }).parse(req.query);
    const where: Prisma.BloodDonorWhereInput = q ? { OR: [{ fullName: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }, { donorNo: { contains: q, mode: "insensitive" } }] } : {};
    const total = p.page ? await run(req, (tx) => tx.bloodDonor.count({ where })) : 0;
    const rows = await run(req, (tx) => tx.bloodDonor.findMany({ where, include: { _count: { select: { bloodDonations: true } }, bloodDonations: { select: { collectedAt: true }, orderBy: { collectedAt: "desc" }, take: 1 } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...(p.page ? pageOf(p) : { skip: 0, take: 100 }) }));
    const list = rows.map(({ _count, bloodDonations, ...d }) => ({ ...d, dateOfBirth: dayStr(d.dateOfBirth), deferredUntil: dayStr(d.deferredUntil), deferred: waiting(d), donations: _count.bloodDonations, lastDonationAt: bloodDonations[0]?.collectedAt ?? null }));
    return p.page ? { rows: list, total } : list;
  });
  const donorInput = z.object({ fullName: text(2, 120), gender: z.enum(["FEMALE", "MALE", "OTHER"]), dateOfBirth: ymdSchema, phone: z.string().trim().max(20).optional(), address: z.string().trim().max(300).optional() });
  app.post("/blood/donors", { ...bank, config: { care: "normal" } }, async (req, reply) => {
    const i = donorInput.parse(req.body), { tenantId, by } = me(req), age = ageIn("YEARS", new Date(i.dateOfBirth), new Date(istDate()));
    if (age < 18 || age > 65) throw httpError(409, "A donor must be 18 to 65 years old", { code: "AGE" });
    return reply.code(201).send(await run(req, async (tx) => {
      await licensedCentre(tx, req.access!.branchId);
      const d = await tx.bloodDonor.create({ data: { tenantId, donorNo: `D-${String(await nextSeq(tx, tenantId, "blood-donor")).padStart(5, "0")}`, ...i, dateOfBirth: new Date(i.dateOfBirth), createdBy: by } });
      await auditBlood(tx, req, "blood.donor.add", "blood_donor", d.id);
      return { ...d, dateOfBirth: i.dateOfBirth };
    }));
  });
  app.patch("/blood/donors/:id", { ...bank, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = donorInput.pick({ fullName: true, phone: true, address: true }).partial().parse(req.body);
    return run(req, async (tx) => { if (!(await tx.bloodDonor.findUnique({ where: { id } }))) throw httpError(404, "Donor not found"); await auditBlood(tx, req, "blood.donor.change", "blood_donor", id, { fields: Object.keys(i) }); return tx.bloodDonor.update({ where: { id }, data: i }); });
  });
  app.get("/blood/donors/:id", bank, async (req) => {
    const { id } = idParam.parse(req.params), results = hasPermission(req, "blood:results");
    const d = await run(req, (tx) => tx.bloodDonor.findUnique({ where: { id }, include: { bloodDeferrals: { orderBy: { createdAt: "desc" } }, bloodDonations: { orderBy: { collectedAt: "desc" }, include: { bloodUnits: { select: { id: true, unitNo: true, component: true, status: true } } } } } }));
    if (!d) throw httpError(404, "Donor not found");
    const { bloodDeferrals, bloodDonations, ...donor } = d;
    return { ...donor, dateOfBirth: dayStr(d.dateOfBirth), deferredUntil: dayStr(d.deferredUntil), deferred: waiting(d), deferrals: bloodDeferrals.map((x) => ({ ...hideReason(req)(x), startsOn: dayStr(x.startsOn), endsOn: dayStr(x.endsOn) })), donations: bloodDonations.map((x) => ({ id: x.id, donationNo: x.donationNo, collectedAt: x.collectedAt, volumeMl: x.volumeMl, status: results || x.status !== "REACTIVE" ? x.status : "HELD", units: x.bloodUnits })) };
  });

  const defer = async (tx: TenantTx, tenantId: string, by: string, donorId: string, o: { reasonCode: DeferralReason; note?: string; restricted?: boolean; startsOn: string; endsOn: string | null }) => {
    const d = await tx.bloodDonor.findUniqueOrThrow({ where: { id: donorId } });
    await tx.bloodDeferral.create({ data: { tenantId, donorId, reasonCode: o.reasonCode, note: o.note, restricted: o.restricted ?? false, startsOn: new Date(o.startsOn), endsOn: o.endsOn ? new Date(o.endsOn) : null, createdBy: by } });
    // The longest of everything that applies; a permanent one is never shortened.
    const until = o.endsOn && (!d.deferredUntil || o.endsOn > dayStr(d.deferredUntil)!) ? new Date(o.endsOn) : d.deferredUntil;
    await tx.bloodDonor.update({ where: { id: donorId }, data: { permanentlyDeferred: d.permanentlyDeferred || o.endsOn === null, deferredUntil: until } });
  };
  app.post("/blood/donors/:id/deferrals", { ...bank, config: { care: "normal" } }, async (req, reply) => {
    const { INFECTION_TEST: _system, ...choice } = DEFERRAL_REASONS;
    const { id } = idParam.parse(req.params), i = z.object({ reasonCode: keys(choice), note: z.string().trim().max(300).optional(), startsOn: ymdSchema.default(istDate()), endsOn: ymdSchema.optional() }).parse(req.body), rule = DEFERRAL_REASONS[i.reasonCode as DeferralReason];
    if (rule.days === 0 && !i.endsOn) throw httpError(400, "Choose the day this donor may come again");
    const least = rule.days ? addDaysTo(i.startsOn, rule.days) : null;
    if (least && i.endsOn && i.endsOn < least) throw httpError(409, `For this reason the wait is at least ${rule.days} days, until ${least}`, { code: "TOO_SHORT" });
    if (i.endsOn && i.endsOn < i.startsOn) throw httpError(400, "The wait ends before it starts");
    const { tenantId, by } = me(req);
    await run(req, async (tx) => { if (!(await tx.bloodDonor.findUnique({ where: { id } }))) throw httpError(404, "Donor not found"); await defer(tx, tenantId, by, id, { reasonCode: i.reasonCode as DeferralReason, note: i.note, startsOn: i.startsOn, endsOn: rule.days === null ? null : i.endsOn ?? least }); await auditBlood(tx, req, "blood.donor.defer", "blood_donor", id); });
    return reply.code(201).send({ deferred: true });
  });

  app.post("/blood/donors/:id/donations", { ...bank, config: { care: "normal" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = donationInput.parse(req.body), { tenantId, by } = me(req);
    if (i.donorKind === "REPLACEMENT" && !i.replacementFor) throw httpError(400, "Say which patient this donation replaces blood for");
    return reply.code(201).send(await run(req, async (tx) => {
      await tx.$queryRaw`SELECT id FROM hms.blood_donors WHERE id = ${id}::uuid FOR UPDATE`;
      const d = await tx.bloodDonor.findUnique({ where: { id }, include: { bloodDonations: { orderBy: { collectedAt: "desc" }, take: 1 } } });
      if (!d) throw httpError(404, "Donor not found");
      await licensedCentre(tx, req.access!.branchId);
      if ((await db.tenantMembership.count({ where: { tenantId, identityId: i.examinedBy, role: { in: ["DOCTOR", "PATHOLOGIST"] } } })) === 0) throw httpError(400, "Choose the medical officer who examined the donor");
      if (waiting(d)) throw httpError(409, d.permanentlyDeferred ? "This donor may not donate again" : `This donor may donate again from ${dayStr(d.deferredUntil)}`, { code: "DEFERRED" });
      const last = d.bloodDonations[0], on = istDate(i.collectedAt);
      const problems = donorProblems({ ...i, gender: d.gender, age: ageIn("YEARS", d.dateOfBirth, new Date(on)), firstTime: !last, daysSinceLast: last ? Math.floor((Date.parse(on) - Date.parse(istDate(last.collectedAt))) / 86_400_000) : null });
      if (problems.length) throw httpError(409, `${problems.join(". ")}.`, { code: "NOT_FIT", problems });
      const { consent: _c, questionnaire, ...rest } = i;
      if (await tx.bloodDonation.findFirst({ where: { donationNo: i.donationNo } })) throw httpError(409, "This bag number is already used", { code: "ALREADY_EXISTS" });
      const row = await tx.bloodDonation.create({ data: { tenantId, branchId: req.access!.branchId, donorId: id, ...rest, replacementFor: i.donorKind === "REPLACEMENT" ? i.replacementFor : null, questionnaire, consentAt: new Date(), collectedBy: by } });
      await auditBlood(tx, req, "blood.collect", "blood_donation", row.id, { donationNo: row.donationNo });
      return row;
    }).catch(taken("This bag number is already used")));
  });

  app.get("/blood/donations", bank, async (req) => {
    const q = z.object({ open: z.coerce.boolean().optional(), ...pageParams }).parse(req.query), results = hasPermission(req, "blood:results");
    const where: Prisma.BloodDonationWhereInput = { ...inScope(req), ...(q.open ? { OR: [{ status: "COLLECTED" }, { bloodUnits: { none: {} } }] } : {}) };
    const total = q.page ? await run(req, (tx) => tx.bloodDonation.count({ where })) : 0;
    const rows = await run(req, (tx) => tx.bloodDonation.findMany({ where, include: { donor: { select: { id: true, donorNo: true, fullName: true, abo: true, rh: true } }, bloodTests: { orderBy: { enteredAt: "asc" } }, bloodUnits: { select: { id: true, component: true, status: true } } }, orderBy: [{ collectedAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 100 }) }));
    const list = rows.map(({ bloodTests, bloodUnits, ...d }) => ({ ...d, status: results || d.status !== "REACTIVE" ? d.status : "HELD", units: bloodUnits, testsDone: new Set(bloodTests.map((t) => t.test)).size, tests: results ? bloodTests : null }));
    return q.page ? { rows: list, total } : list;
  });

  app.post("/blood/donations/:id/components", { ...bank, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = componentsInput.parse(req.body), { tenantId, by } = me(req);
    return reply.code(201).send(await run(req, async (tx) => {
      const held = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.blood_donations WHERE id = ${id}::uuid AND branch_id = ANY(${req.access!.branchIds}::uuid[]) FOR UPDATE`;
      if (!held.length) throw httpError(404, "Donation not found");
      const d = await tx.bloodDonation.findUniqueOrThrow({ where: { id }, include: { donor: true, bloodUnits: true } });
      if (d.bloodUnits.length) throw httpError(409, "The components of this donation are already entered");
      if (d.status === "REACTIVE") throw httpError(409, "This donation did not pass testing. Nothing is made from it", { code: "NOT_CLEARED" });
      if (d.donor.abo && (d.donor.abo !== i.abo || d.donor.rh !== i.rh)) throw httpError(409, `This donor was ${groupText(d.donor.abo, d.donor.rh)} before and is ${groupText(i.abo, i.rh)} now. Group the sample again: a tube may have been mixed up.`, { code: "GROUP_DIFFERS" });
      const on = istDate(d.collectedAt);
      if (i.components.reduce((a, c) => a + c.volumeMl, 0) > d.volumeMl + 150) throw httpError(409, "The components come to more than was collected. Check the volumes");
      for (const c of i.components) { const max = longestExpiry(c.component, on, d.anticoagulant), end = endOfDay(c.expiresOn); if (c.expiresOn < on) throw httpError(400, "A component expires before it was collected"); if (max && end.getTime() > max.getTime() + 1000) throw httpError(409, `${BLOOD_COMPONENTS[c.component]} collected on ${on} can be kept until ${istDate(max)} at most`, { code: "EXPIRY_TOO_LONG" }); }
      if (!d.donor.abo) await tx.bloodDonor.update({ where: { id: d.donorId }, data: { abo: i.abo, rh: i.rh } });
      await tx.bloodUnit.createMany({ data: i.components.map((c) => ({ tenantId, branchId: d.branchId, unitNo: d.donationNo, donationId: id, component: c.component, abo: i.abo, rh: i.rh, volumeMl: c.volumeMl, collectedOn: new Date(on), expiresAt: endOfDay(c.expiresOn), location: c.location, receivedBy: by })) });
      await auditBlood(tx, req, "blood.components", "blood_donation", id, { components: i.components.map((c) => c.component) });
      return tx.bloodUnit.findMany({ where: { donationId: id } });
    }));
  });

  /** Results are only ever added. A reactive one discards everything made from the donation, stops the donor for good, and says who received earlier donations. */
  app.post("/blood/donations/:id/tests", { ...as("blood:results"), config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ tests: z.array(z.object({ test: keys(INFECTION_TESTS), result: z.enum(["NON_REACTIVE", "REACTIVE", "INDETERMINATE"]), method: z.string().trim().max(80).optional(), kitLot: z.string().trim().max(60).optional() })).min(1).max(5) }).refine((v) => new Set(v.tests.map((t) => t.test)).size === v.tests.length, "Each test once").parse(req.body), { tenantId, by } = me(req);
    return reply.code(201).send(await run(req, async (tx) => {
      const held = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.blood_donations WHERE id = ${id}::uuid AND branch_id = ANY(${req.access!.branchIds}::uuid[]) FOR UPDATE`;
      if (!held.length) throw httpError(404, "Donation not found");
      const before = await tx.bloodDonation.findUniqueOrThrow({ where: { id }, include: { bloodTests: { orderBy: { enteredAt: "asc" } } } });
      await tx.bloodTest.createMany({ data: i.tests.map((t) => ({ tenantId, donationId: id, ...t, enteredBy: by })) });
      const status = donationOutcome([...before.bloodTests, ...i.tests.map((t) => ({ test: t.test as InfectionTest, result: t.result }))]);
      if (status !== before.status) await tx.bloodDonation.update({ where: { id }, data: { status } });
      await auditBlood(tx, req, "blood.tests", "blood_donation", id, { tests: i.tests.map((t) => t.test) }); // which, never what came out
      let lookBack: { unitNo: string; component: string; issuedAt: Date; patient: { id: string; fullName: string; patientNo: string } }[] = [];
      if (status !== "CLEARED" && before.status === "CLEARED") await tx.bloodUnit.updateMany({ where: { donationId: id, status: { in: ["AVAILABLE", "RESERVED"] } }, data: { status: "QUARANTINE" } });
      if (status === "REACTIVE") {
        for (const x of await tx.bloodCrossmatch.findMany({ where: { unit: { donationId: id }, endedAt: null } })) await tx.bloodCrossmatch.update({ where: { id: x.id }, data: { endedAt: new Date() } });
        await tx.bloodUnit.updateMany({ where: { donationId: id, status: { in: ["QUARANTINE", "AVAILABLE", "RESERVED"] } }, data: { status: "DISCARDED", discardedBy: by, discardedAt: new Date(), discardReason: "Did not pass testing" } });
        if (before.status !== "REACTIVE") await defer(tx, tenantId, by, before.donorId, { reasonCode: "INFECTION_TEST", restricted: true, startsOn: istDate(), endsOn: null });
        lookBack = (await tx.bloodIssue.findMany({ where: { unit: { donation: { donorId: before.donorId } }, status: { not: "RETURNED" } }, include: { unit: { select: { unitNo: true, component: true } }, patient: { select: { id: true, fullName: true, patientNo: true } } }, orderBy: { issuedAt: "desc" } })).map((x) => ({ ...x.unit, issuedAt: x.issuedAt, patient: x.patient }));
      }
      return { status, lookBack };
    }));
  });

  // ── requests ──
  app.get("/blood/requests", read, async (req) => {
    const q = z.object({ status: z.enum(["OPEN", "DONE", "CANCELLED"]).default("OPEN"), patientId: z.string().uuid().optional(), ...pageParams }).parse(req.query);
    const where = { ...inScope(req), ...(q.patientId ? { patientId: q.patientId } : { status: q.status }) };
    const include = { patient: { select: PATIENT }, bloodIssues: { select: { status: true } }, bloodCrossmatches: { where: { result: "COMPATIBLE", endedAt: null }, select: { id: true } } };
    // Open requests are read by how soon they are needed and then by who has waited longest; finished ones newest first.
    const { rows, total } = await run(req, async (tx) => {
      if (!q.page) return { rows: await tx.bloodRequest.findMany({ where, include, orderBy: { createdAt: "desc" }, take: 200 }), total: 0 };
      const open = q.status === "OPEN" && !q.patientId;
      return pageInGroups(open ? [{ urgency: "EMERGENCY" }, { urgency: "URGENT" }, { urgency: "ROUTINE" }] : [{}], q, (g) => tx.bloodRequest.count({ where: { ...where, ...g } }), (g, skip, take) => tx.bloodRequest.findMany({ where: { ...where, ...g }, include, orderBy: [{ createdAt: open ? ("asc" as const) : ("desc" as const) }, { id: "asc" as const }], skip, take }));
    });
    const who = await staffNames(db, rows.map((r) => r.requestedBy)), rank: Record<string, number> = { EMERGENCY: 0, URGENT: 1, ROUTINE: 2 };
    const list = rows.map(({ bloodIssues, bloodCrossmatches, ...r }) => ({ ...r, requestedByName: who(r.requestedBy), issued: bloodIssues.filter((x) => x.status !== "RETURNED").length, kept: bloodCrossmatches.length }));
    if (q.page) return { rows: list, total };
    return list.sort((a, b) => (q.status === "OPEN" ? rank[a.urgency]! - rank[b.urgency]! || a.createdAt.getTime() - b.createdAt.getTime() : 0));
  });

  app.post("/blood/requests", { ...as("blood:request"), config: { care: "always" } }, async (req, reply) => {
    const i = requestInput.parse(req.body), { tenantId, by } = me(req);
    return once(db, req, reply, 201, async (tx) => {
      const p = await tx.patient.findFirst({ where: { id: i.patientId, ...inUse } });
      if (!p) throw httpError(404, "Patient not found");
      const mine = { patientId: p.id, ...inScope(req) };
      if (i.admissionId && !(await tx.admission.findFirst({ where: { id: i.admissionId, ...mine } }))) throw httpError(404, "Admission not found for this patient");
      if (i.erVisitId && !(await tx.erVisit.findFirst({ where: { id: i.erVisitId, ...mine } }))) throw httpError(404, "Emergency visit not found for this patient");
      if (i.surgeryId && !(await tx.surgery.findFirst({ where: { id: i.surgeryId, ...mine } }))) throw httpError(404, "Operation not found for this patient");
      const stay = i.admissionId ?? (await tx.admission.findFirst({ where: { ...mine, status: "ADMITTED" }, select: { id: true } }))?.id, visit = i.erVisitId ?? (await tx.erVisit.findFirst({ where: { ...mine, status: { in: OPEN_ER } }, select: { id: true } }))?.id, year = istYear();
      const r = await tx.bloodRequest.create({ data: { tenantId, branchId: req.access!.branchId, requestNo: `BLD-${year}-${String(await nextSeq(tx, tenantId, `blood:${year}`)).padStart(5, "0")}`, patientId: p.id, admissionId: stay, erVisitId: visit, surgeryId: i.surgeryId, component: i.component, quantity: i.quantity, urgency: i.urgency, indication: i.indication, neededBy: i.neededBy, consent: i.consent, requestedBy: by } });
      await auditBlood(tx, req, "blood.request", "blood_request", r.id, { component: i.component, quantity: i.quantity, urgency: i.urgency });
      return r;
    });
  });

  /** Everything the blood bank needs for one request: the patient's group and how sure it is, and for each bag that could go, whether it may and why not. */
  app.get("/blood/requests/:id", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const out = await run(req, async (tx) => {
      const r = await tx.bloodRequest.findFirst({ where: { id, ...inScope(req) }, include: { patient: { select: PATIENT }, bloodOverrides: true, bloodGroupings: { orderBy: { testedAt: "desc" } }, bloodCrossmatches: { orderBy: { testedAt: "desc" }, include: { unit: { select: { unitNo: true, abo: true, rh: true, component: true } } } }, bloodIssues: { orderBy: { issuedAt: "asc" }, include: { unit: { select: { unitNo: true, abo: true, rh: true, expiresAt: true } } } } } });
      if (!r) throw httpError(404, "Request not found");
      const hours = (await tx.bloodCentre.findFirst({ where: { branchId: r.branchId } }))?.sampleHours ?? 72, group = await patientGroup(tx, r.patient, hours), now = new Date();
      const shelf = r.status !== "OPEN" ? [] : (await tx.bloodUnit.findMany({ where: { branchId: r.branchId, component: r.component, status: { in: ["AVAILABLE", "RESERVED"] }, expiresAt: { gt: now } }, include: { bloodCrossmatches: { where: { OR: [{ requestId: id }, { result: "COMPATIBLE", endedAt: null }] } } } })).filter((u) => !u.bloodCrossmatches.some((x) => x.requestId !== id && !x.endedAt && x.validUntil > now && u.status === "RESERVED"));
      const choices = bloodOrder(shelf, group).map(({ bloodCrossmatches, ...u }) => { const c = { unit: u, group, overrides: r.bloodOverrides, crossmatches: bloodCrossmatches.filter((x) => x.requestId === id) }, v = mayIssue(c, now), fit = bloodFits(u.component as BloodComponent, { abo: u.abo as Abo, rh: u.rh as Rh }, group); return { id: u.id, unitNo: u.unitNo, abo: u.abo, rh: u.rh, volumeMl: u.volumeMl, expiresAt: u.expiresAt, location: u.location, fits: fit.verdict, mayIssue: v.ok, code: v.ok ? null : v.code, why: v.why }; })
        .filter((c) => c.fits !== "NO").slice(0, 40);
      const { grouping, ...g } = group;
      return { r, choices, group: { ...g, canCrossmatch: !!grouping && g.settled, sampleNo: grouping?.sampleNo ?? null }, needsCrossmatch: RED_CELLS.includes(r.component) };
    });
    const { r } = out, who = await staffNames(db, [r.requestedBy, r.closedBy, ...r.bloodOverrides.map((x) => x.doctorId), ...r.bloodGroupings.flatMap((x) => [x.testedBy, x.sampleTakenBy]), ...r.bloodCrossmatches.map((x) => x.testedBy), ...r.bloodIssues.flatMap((x) => [x.issuedBy, x.firstCheckBy, x.secondCheckBy])]);
    const { bloodOverrides, bloodGroupings, bloodCrossmatches, bloodIssues, ...request } = r;
    return { ...request, requestedByName: who(r.requestedBy), group: out.group, needsCrossmatch: out.needsCrossmatch, choices: out.choices, overrides: bloodOverrides.map((x) => ({ ...x, doctorName: who(x.doctorId) })), groupings: bloodGroupings.map((x) => ({ ...x, testedByName: who(x.testedBy), sampleTakenByName: who(x.sampleTakenBy) })), crossmatches: bloodCrossmatches.map((x) => ({ ...x, testedByName: who(x.testedBy) })), issues: bloodIssues.map((x) => ({ ...x, issuedByName: who(x.issuedBy), firstCheckByName: who(x.firstCheckBy), secondCheckByName: who(x.secondCheckBy) })) };
  });

  app.post("/blood/requests/:id/cancel", { ...as("blood:request", "blood:bank"), config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: text(3, 200) }).parse(req.body);
    return run(req, async (tx) => {
      const r = await lockRequest(tx, id, req.access!.branchIds);
      if (r.status !== "OPEN") throw httpError(409, "This request is already closed");
      await releaseRequest(tx, id);
      await auditBlood(tx, req, "blood.request.cancel", "blood_request", id, { reason });
      return tx.bloodRequest.update({ where: { id }, data: { status: "CANCELLED", cancelReason: reason, closedBy: me(req).by, closedAt: new Date() } });
    });
  });

  /** Going past a rule that can be gone past. It has to be a doctor, signed in as themselves, and the reason stays with the request. */
  app.post("/blood/requests/:id/allow", { ...as("blood:request"), config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ kind: z.enum(["UNCROSSMATCHED", "RH_POSITIVE", "PLATELET_GROUP"]), reason: text(10, 500) }).parse(req.body), { tenantId, by } = me(req);
    if ((await db.tenantMembership.count({ where: { tenantId, identityId: by, role: "DOCTOR", pausedAt: null } })) === 0) throw httpError(403, "Only a doctor can allow this, under their own sign-in", { code: "DOCTOR_NEEDED" });
    return reply.code(201).send(await run(req, async (tx) => {
      const r = await lockRequest(tx, id, req.access!.branchIds);
      if (r.status !== "OPEN") throw httpError(409, "This request is already closed");
      if (await tx.bloodOverride.findFirst({ where: { requestId: id, kind: i.kind } })) throw httpError(409, "This is already allowed for this request");
      const o = await tx.bloodOverride.create({ data: { tenantId, requestId: id, kind: i.kind, reason: i.reason, doctorId: by } });
      await auditBlood(tx, req, "blood.allow", "blood_request", id, { kind: i.kind, reason: i.reason });
      return o;
    }));
  });

  app.post("/blood/requests/:id/grouping", { ...bank, config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ sampleNo: number, sampleTakenAt: past, sampleTakenBy: z.string().uuid(), abo, rh, antibodyScreen: z.enum(["NEGATIVE", "POSITIVE", "NOT_DONE"]) }).parse(req.body), { tenantId, by } = me(req);
    return reply.code(201).send(await run(req, async (tx) => {
      const r = await lockRequest(tx, id, req.access!.branchIds), c = await centreOf(tx, r.branchId);
      if ((await db.tenantMembership.count({ where: { tenantId, identityId: i.sampleTakenBy } })) === 0) throw httpError(400, "Choose who took the sample");
      const used = await tx.bloodGrouping.findFirst({ where: { sampleNo: i.sampleNo, patientId: { not: r.patientId } } });
      if (used) throw httpError(409, "This sample number belongs to another patient. Check the label on the tube.", { code: "SAMPLE_OF_ANOTHER" });
      await tx.bloodGrouping.create({ data: { tenantId, branchId: r.branchId, patientId: r.patientId, requestId: id, ...i, testedBy: by } });
      const { grouping: _g, ...group } = await patientGroup(tx, r.patient, c.sampleHours);
      // Bags kept on the strength of a group that is no longer certain are let go.
      if (!group.settled) for (const x of await tx.bloodCrossmatch.findMany({ where: { request: { patientId: r.patientId }, result: "COMPATIBLE", endedAt: null, unit: { status: "RESERVED" } } })) await endReservation(tx, x);
      await auditBlood(tx, req, "blood.group", "blood_request", id, { sampleNo: i.sampleNo, group: groupText(i.abo, i.rh), settled: group.settled });
      return group;
    }));
  });

  app.post("/blood/requests/:id/crossmatch", { ...bank, config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ unitId: z.string().uuid(), method: z.enum(["IMMEDIATE_SPIN", "AHG"]), result: z.enum(["COMPATIBLE", "INCOMPATIBLE"]) }).parse(req.body), { tenantId, by } = me(req);
    return reply.code(201).send(await run(req, async (tx) => {
      await freeLapsed(tx, req.access!.branchIds);
      const r = await lockRequest(tx, id, req.access!.branchIds), u = await lockUnit(tx, i.unitId, req.access!.branchIds), c = await centreOf(tx, r.branchId);
      if (u.component !== r.component) throw httpError(409, "This bag is not the component that was asked for");
      const group = await patientGroup(tx, r.patient, c.sampleHours);
      if (!group.settled || !group.grouping) throw httpError(409, group.warning ?? "Group a fresh sample of the patient first", { code: "GROUP_FIRST" });
      // Also done afterwards, when blood had to go out in a hurry.
      const out = u.status === "ISSUED" ? await tx.bloodIssue.findFirst({ where: { unitId: u.id, requestId: id, status: { not: "RETURNED" } } }) : null;
      const mine = await tx.bloodCrossmatch.findFirst({ where: { unitId: u.id, endedAt: null, result: "COMPATIBLE" } });
      if (!out) {
        if (r.status !== "OPEN") throw httpError(409, "This request is already closed");
        if (!usable(u)) throw httpError(409, u.expiresAt <= new Date() ? "This bag has expired" : "This bag is not on the shelf", { code: "UNIT_NOT_READY" });
        if (mine) throw httpError(409, mine.requestId === id ? "This bag is already cross-matched and kept for this patient" : "This bag is kept for another patient", { code: "KEPT" });
        const fit = bloodFits(u.component as BloodComponent, { abo: u.abo as Abo, rh: u.rh as Rh }, group);
        if (fit.verdict === "NO") throw httpError(409, fit.why, { code: "BLOOD_MISMATCH" });
      }
      const x = await tx.bloodCrossmatch.create({ data: { tenantId, requestId: id, unitId: u.id, groupingId: group.grouping.id, method: i.method, result: i.result, testedBy: by, validUntil: group.validUntil!, ...(out ? { endedAt: new Date() } : {}) } });
      if (!out && i.result === "COMPATIBLE") await tx.bloodUnit.update({ where: { id: u.id }, data: { status: "RESERVED" } });
      await auditBlood(tx, req, "blood.crossmatch", "blood_request", id, { unitNo: u.unitNo, result: i.result, afterIssue: !!out });
      return { ...x, stop: !!out && i.result === "INCOMPATIBLE" && ["ISSUED", "RUNNING"].includes(out.status) ? `Bag ${u.unitNo} is with ${r.patient.fullName} and does not match. Tell the ward now to stop it.` : null };
    }));
  });

  app.post("/blood/requests/:id/issue", { ...bank, config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ unitId: z.string().uuid(), takenBy: text(2, 80) }).parse(req.body), { tenantId, by } = me(req);
    const prefix = (await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { slug: true } })).slug.slice(0, 3).toUpperCase();
    return once(db, req, reply, 201, async (tx) => {
      await freeLapsed(tx, req.access!.branchIds);
      const r = await lockRequest(tx, id, req.access!.branchIds), u = await lockUnit(tx, i.unitId, req.access!.branchIds), c = await centreOf(tx, r.branchId);
      if (r.status !== "OPEN") throw httpError(409, "Everything this request asked for has gone out, or it is closed");
      if (u.component !== r.component) throw httpError(409, "This bag is not the component that was asked for");
      const others = await tx.bloodCrossmatch.findFirst({ where: { unitId: u.id, endedAt: null, result: "COMPATIBLE", requestId: { not: id } } });
      if (others) throw httpError(409, "This bag is kept for another patient", { code: "KEPT" });
      const group = await patientGroup(tx, r.patient, c.sampleHours), overrides = await tx.bloodOverride.findMany({ where: { requestId: id } });
      const v = mayIssue({ unit: u, group, overrides, crossmatches: await tx.bloodCrossmatch.findMany({ where: { requestId: id, unitId: u.id } }) });
      if (!v.ok) throw httpError(409, v.why, { code: v.code });
      const x = await tx.bloodIssue.create({ data: { tenantId, branchId: r.branchId, requestId: id, unitId: u.id, patientId: r.patientId, crossmatchId: v.crossmatchId, overrideId: v.overrideId, component: u.component, unitAbo: u.abo, unitRh: u.rh, recipientAbo: group.abo, recipientRh: group.rh, issuedBy: by, takenBy: i.takenBy } });
      await tx.bloodUnit.update({ where: { id: u.id }, data: { status: "ISSUED" } });
      if (v.crossmatchId) await tx.bloodCrossmatch.update({ where: { id: v.crossmatchId }, data: { endedAt: new Date() } });
      const gone = await tx.bloodIssue.count({ where: { requestId: id, status: { not: "RETURNED" } } });
      if (gone >= r.quantity) { await tx.bloodRequest.update({ where: { id }, data: { status: "DONE", closedBy: by, closedAt: new Date() } }); await releaseRequest(tx, id); }
      const feeItemId = (c.fees as Record<string, string>)[u.component];
      const charge = feeItemId ? await chargeForModule(tx, req, { sourceId: x.id, lines: [{ kind: "BLOOD", feeItemId, quantity: 1, note: `bag ${u.unitNo}` }], patientId: r.patientId, label: r.patient.fullName, erVisitId: r.erVisitId, branch: req.access!.allowed.find((b) => b.id === r.branchId)!, tenantPrefix: prefix, note: `Blood request ${r.requestNo}` }) : null;
      if (charge?.invoiceId) await tx.bloodIssue.update({ where: { id: x.id }, data: { invoiceId: charge.invoiceId } });
      await auditBlood(tx, req, "blood.issue", "blood_issue", x.id, { unitNo: u.unitNo, crossmatched: !!v.crossmatchId, unitGroup: groupText(u.abo, u.rh), patientGroup: groupText(group.abo, group.rh), charged: charge?.where ?? "NO_PRICE_SET" });
      return { ...x, unitNo: u.unitNo, why: v.why, charge };
    });
  });

  // ── at the bedside ──
  app.get("/blood/issues", read, async (req) => {
    const q = z.object({ open: z.enum(["1", "0"]).default("1") }).parse(req.query);
    const rows = await run(req, (tx) => tx.bloodIssue.findMany({ where: { ...inScope(req), status: q.open === "1" ? { in: LIVE_ISSUE } : { notIn: LIVE_ISSUE } }, include: { unit: { select: { unitNo: true, expiresAt: true } }, patient: { select: { id: true, fullName: true, patientNo: true, allergies: true, allergyStatus: true } }, request: { select: { requestNo: true, admissionId: true } }, override: { select: { kind: true, reason: true } }, bloodReactions: { select: { id: true } } }, orderBy: { issuedAt: "desc" }, take: 100 }));
    const who = await staffNames(db, rows.flatMap((r) => [r.issuedBy, r.firstCheckBy, r.secondCheckBy]));
    return rows.map((r) => ({ ...r, issuedByName: who(r.issuedBy), firstCheckByName: who(r.firstCheckBy), secondCheckByName: who(r.secondCheckBy), checkedByMe: r.firstCheckBy === staff(req).sub || r.secondCheckBy === staff(req).sub }));
  });

  /** The compatibility report that travels with the bag (Drugs Rules 1945, Schedule F, Part XII-B). */
  app.get("/blood/issues/:id/slip.pdf", read, async (req, reply) => {
    const { id } = idParam.parse(req.params), { tenantId } = me(req);
    const o = await run(req, async (tx) => {
      const x = await tx.bloodIssue.findFirst({ where: { id, ...inScope(req) }, include: { unit: true, patient: { select: PATIENT }, crossmatch: true, override: true, request: true } });
      if (!x) throw httpError(404, "Issued unit not found");
      return { x, centre: await tx.bloodCentre.findFirst({ where: { branchId: x.branchId } }), hospital: await headOf(tx, tenantId, x.branchId) };
    });
    const who = await staffNames(db, [o.x.issuedBy, o.x.crossmatch?.testedBy, o.x.override?.doctorId, o.x.request.requestedBy]);
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="blood-${o.x.unit.unitNo.replace(/[^\w-]/g, "-")}.pdf"`).send(await compatibilityPdf(o.x, o.centre, o.hospital, who));
  });

  /** Two people, each signed in as themselves, read the wristband and the bag. What they read is compared here and not on the screen. */
  app.post("/blood/issues/:id/check", { ...as("blood:transfuse"), config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ patientNo: text(1, 80), unitNo: text(1, 80) }).parse(req.body), { by } = me(req);
    const same = (a: string, b: string) => a.replace(/\s/g, "").toUpperCase() === b.replace(/\s/g, "").toUpperCase();
    const r = await run(req, async (tx) => {
      const x = await lockIssue(tx, id, req.access!.branchIds);
      if (x.status !== "ISSUED") throw httpError(409, "This bag is past the check at the bedside");
      if (x.unit.expiresAt <= new Date()) throw httpError(409, "This bag has expired. Do not give it. Send it back", { code: "EXPIRED" });
      if (x.secondCheckBy) throw httpError(409, "Both checks are done");
      if (x.firstCheckBy === by) throw httpError(403, "The second check has to be somebody else", { code: "SECOND_PERSON" });
      const wrong = [!same(i.patientNo, x.patient.patientNo) && "patient", !same(i.unitNo, x.unit.unitNo) && "bag"].filter(Boolean) as string[];
      await auditBlood(tx, req, wrong.length ? "blood.check.failed" : "blood.check", "blood_issue", id, wrong.length ? { wrong } : {});
      if (wrong.length) return { wrong }; // answered after the audit entry is kept
      const now = new Date();
      return { issue: await tx.bloodIssue.update({ where: { id }, data: x.firstCheckBy ? { secondCheckBy: by, secondCheckAt: now } : { firstCheckBy: by, firstCheckAt: now } }) };
    });
    if (r.wrong) throw httpError(409, `Stop. The ${r.wrong.join(" and the ")} number does not match. Do not give this blood. Call the blood bank.`, { code: "BEDSIDE_MISMATCH", wrong: r.wrong });
    return r.issue;
  });

  app.post("/blood/issues/:id/start", { ...as("blood:transfuse"), config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return run(req, async (tx) => {
      const x = await lockIssue(tx, id, req.access!.branchIds);
      if (x.status !== "ISSUED") throw httpError(409, "This transfusion has already started or ended");
      if (!x.secondCheckBy) throw httpError(409, "Two people have to check the patient and the bag first", { code: "CHECK_FIRST" });
      if (x.unit.expiresAt <= new Date()) throw httpError(409, "This bag has expired. Do not give it. Send it back", { code: "EXPIRED" });
      if (await tx.bloodCrossmatch.findFirst({ where: { requestId: x.requestId, unitId: x.unitId, result: "INCOMPATIBLE" } })) throw httpError(409, "The blood bank has since found that this bag does not match. Do not give it. Send it back", { code: "INCOMPATIBLE" });
      await auditBlood(tx, req, "blood.start", "blood_issue", id);
      return tx.bloodIssue.update({ where: { id }, data: { status: "RUNNING", startedAt: new Date() } });
    });
  });
  const finish = async (tx: TenantTx, req: FastifyRequest, x: { id: string; unitId: string }, o: { stopped: boolean; volumeMl?: number; note?: string }) => {
    await tx.bloodUnit.update({ where: { id: x.unitId }, data: { status: "TRANSFUSED" } });
    await auditBlood(tx, req, o.stopped ? "blood.stop" : "blood.finish", "blood_issue", x.id);
    return tx.bloodIssue.update({ where: { id: x.id }, data: { status: o.stopped ? "STOPPED" : "DONE", endedAt: new Date(), volumeMl: o.volumeMl, endNote: o.note } });
  };
  app.post("/blood/issues/:id/finish", { ...as("blood:transfuse"), config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ volumeMl: z.number().int().min(0).max(1000), stopped: z.boolean().default(false), note: z.string().trim().max(300).optional() }).refine((v) => !v.stopped || (v.note ?? "").length >= 3, { message: "Say why it was stopped", path: ["note"] }).parse(req.body);
    return run(req, async (tx) => {
      const x = await lockIssue(tx, id, req.access!.branchIds);
      if (x.status !== "RUNNING") throw httpError(409, "This transfusion is not running");
      if (i.volumeMl > x.unit.volumeMl) throw httpError(400, `The bag holds ${x.unit.volumeMl} ml`);
      return finish(tx, req, x, i);
    });
  });

  /** A bag that was not given. It goes back to quarantine, and a second person has to release it again; if it was not kept cold it is destroyed. */
  app.post("/blood/issues/:id/return", { ...bank, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ keptCold: z.boolean(), sealed: z.boolean(), note: text(3, 300) }).parse(req.body), { by } = me(req), good = i.keptCold && i.sealed;
    return run(req, async (tx) => {
      // The request first, then the bag: the same order as when it was issued.
      const at = await tx.bloodIssue.findFirst({ where: { id, ...inScope(req) }, select: { requestId: true } });
      if (!at) throw httpError(404, "Issued unit not found");
      const r = await lockRequest(tx, at.requestId, req.access!.branchIds, false), x = await lockIssue(tx, id, req.access!.branchIds), now = new Date();
      if (x.status !== "ISSUED") throw httpError(409, "Blood that was started cannot come back");
      const c = await centreOf(tx, x.branchId);
      await tx.bloodUnit.update({ where: { id: x.unitId }, data: good ? { status: "QUARANTINE", releasedBy: null, releasedAt: null } : { status: "DISCARDED", discardedBy: by, discardedAt: now, discardReason: !i.sealed ? "Returned with the seal broken" : "Returned without a cold chain" } });
      if (r.status === "DONE") await tx.bloodRequest.update({ where: { id: r.id }, data: { status: "OPEN", closedBy: null, closedAt: null } });
      const charge = await uncharge(tx, req, { kind: "BLOOD", sourceId: id, feeItemId: (c.fees as Record<string, string>)[x.component], erVisitId: r.erVisitId, invoiceId: x.invoiceId, reason: "Blood returned unused" });
      await auditBlood(tx, req, "blood.return", "blood_issue", id, { unitNo: x.unit.unitNo, good, charge });
      return { ...(await tx.bloodIssue.update({ where: { id }, data: { status: "RETURNED", returnedBy: by, returnedAt: now, returnNote: i.note, coldChainOk: i.keptCold } })), bag: good ? "QUARANTINE" : "DISCARDED", charge, minutesOut: Math.round((now.getTime() - x.issuedAt.getTime()) / 60_000) };
    });
  });

  // ── reactions ──
  app.post("/blood/issues/:id/reactions", { ...as("blood:transfuse"), config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = reactionInput.parse(req.body), { tenantId, by } = me(req);
    return reply.code(201).send(await run(req, async (tx) => {
      const x = await lockIssue(tx, id, req.access!.branchIds);
      if (!x.startedAt) throw httpError(409, "This blood was never started");
      // Typed in whole minutes, so the minute it was started in counts.
      if (i.onsetAt.getTime() < x.startedAt.getTime() - (x.startedAt.getTime() % 60_000)) throw httpError(400, "The reaction cannot have begun before the transfusion");
      if (x.status === "RUNNING") await finish(tx, req, x, { stopped: true, volumeMl: i.volumeMl, note: "Stopped for a reaction" });
      const { volumeMl: _v, ...rest } = i;
      const r = await tx.bloodReaction.create({ data: { tenantId, branchId: x.branchId, issueId: id, patientId: x.patientId, ...rest, notedBy: by } });
      await auditBlood(tx, req, "blood.reaction", "blood_reaction", r.id, { unitNo: x.unit.unitNo });
      return r;
    }));
  });
  app.get("/blood/reactions", read, async (req) => {
    const p = z.object(pageParams).parse(req.query), total = p.page ? await run(req, (tx) => tx.bloodReaction.count({ where: inScope(req) })) : 0;
    const rows = await run(req, (tx) => tx.bloodReaction.findMany({ where: inScope(req), include: { patient: { select: PATIENT }, issue: { select: { component: true, issuedAt: true, startedAt: true, volumeMl: true, unit: { select: { id: true, unitNo: true, abo: true, rh: true, expiresAt: true } } } } }, orderBy: [{ notedAt: "desc" }, { id: "desc" }], ...(p.page ? pageOf(p) : { skip: 0, take: 100 }) }));
    const who = await staffNames(db, rows.flatMap((r) => [r.notedBy, r.reviewedBy]));
    const list = rows.map((r) => ({ ...r, reportedOn: dayStr(r.reportedOn), notedByName: who(r.notedBy), reviewedByName: who(r.reviewedBy) }));
    return p.page ? { rows: list, total } : list;
  });
  app.post("/blood/reactions/:id/review", { ...as("blood:release"), config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = reviewInput.parse(req.body);
    return run(req, async (tx) => {
      if (!(await tx.bloodReaction.findFirst({ where: { id, ...inScope(req) } }))) throw httpError(404, "Reaction not found");
      await auditBlood(tx, req, "blood.reaction.review", "blood_reaction", id, { nature: i.nature, imputability: i.imputability });
      return tx.bloodReaction.update({ where: { id }, data: { nature: i.nature, outcome: i.outcome, imputability: i.imputability, clericalCheck: i.clericalCheck, investigations: i.investigations as Prisma.InputJsonObject, reviewNote: i.note, reviewedBy: me(req).by, reviewedAt: new Date(), reportedOn: i.reportedOn ? new Date(i.reportedOn) : undefined, programmeRef: i.programmeRef } });
    });
  });

  // ── registers ──
  app.get("/blood/registers/:name", bank, async (req, reply) => {
    const { name } = z.object({ name: keys(REGISTERS) }).parse(req.params), q = z.object({ from: ymdSchema, to: ymdSchema, format: z.enum(["json", "csv"]).default("json"), ...pageParams }).refine((v) => v.to >= v.from, { message: "The last day is before the first", path: ["to"] }).parse(req.query);
    if (Date.parse(q.to) - Date.parse(q.from) > 366 * 86_400_000) throw httpError(400, "Choose a year at most");
    if (name === "master") await need(req, "blood:results");
    const t = await bloodRegister(db, staff(req).tid, name as RegisterName, { from: startOfDay(q.from), to: endOfDay(q.to), branchIds: req.access!.branchIds });
    // The register is put together as a whole, as the paper one is; the screen is sent a page of it.
    if (q.format === "json" && q.page) { const { skip, take } = pageOf(q); return { name, title: REGISTERS[name as RegisterName], header: t.header, rows: t.rows.slice(skip, skip + take), total: t.rows.length }; }
    if (q.format === "json") return { name, title: REGISTERS[name as RegisterName], ...t };
    await run(req, (tx) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action: "blood.register.download", entity: "register", meta: { name, from: q.from, to: q.to } } }));
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="blood-${name}-${q.from}-${q.to}.csv"`).send(`${CSV_BOM}${[t.header, ...t.rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`);
  });
}
