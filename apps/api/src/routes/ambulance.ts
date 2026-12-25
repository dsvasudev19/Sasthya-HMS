import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { pageOf, pageParams } from "../paging";
import { addDaysTo, istDate, ymdSchema } from "@hms/contracts";
import { nextSeq, withTenant, type Prisma, type AmbulanceTrip, type PrismaClient, type TenantTx } from "@hms/db";
import { inScope } from "../authz";
import { OPEN_ER } from "../care";
import { featureGate } from "../gates";
import { istYear, staff, staffGuard } from "../guards";
import { once } from "../idempotency";
import { chargeForModule } from "../moduleCharge";
import { staffNames } from "../names";
import { inUse } from "../patients";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const phone = z.string().trim().regex(/^\+?[\d -]{6,16}$/, "Check the phone number");
const DOCS = { REGISTRATION: "Registration", INSURANCE: "Insurance", FITNESS: "Fitness certificate", PERMIT: "Permit", POLLUTION: "Pollution certificate", OTHER: "Other paper" } as const;
/** How long before a paper runs out it is shown as due. */
export const REMIND_DAYS = 30;
const STEPS = ["ASSIGNED", "STARTED", "REACHED", "LEFT", "ARRIVED", "CLOSED"] as const;
const STAMP = { ASSIGNED: "assignedAt", STARTED: "startedAt", REACHED: "reachedAt", LEFT: "leftAt", ARRIVED: "arrivedAt", CLOSED: "closedAt" } as const;
export const ON_ROAD = ["ASSIGNED", "STARTED", "REACHED", "LEFT", "ARRIVED"];
interface Charges { baseFeeItemId?: string; includedKm: number; perKmFeeItemId?: string }
const SETTING = "ambulance";
const chargesOf = async (tx: TenantTx, tenantId: string): Promise<Charges> => ({ includedKm: 0, ...((await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: SETTING } } }))?.value as Partial<Charges> | undefined) });
const day = (d: Date | null) => d && d.toISOString().slice(0, 10);
const tripInput = z.object({
  purpose: z.enum(["EMERGENCY", "TRANSFER", "DISCHARGE", "OTHER"]), callerName: z.string().trim().max(80).optional(), callerPhone: phone.optional(), patientId: z.string().uuid().optional(), patientLabel: text(2, 120).optional(), condition: z.string().trim().max(300).optional(),
  pickup: text(3, 300), destination: text(3, 300), toUs: z.boolean(),
});

/** Papers in force: of each kind the one that runs longest. */
export const papersInForce = <D extends { kind: string; expiresOn: Date }>(docs: D[]) => [...docs.reduce((m, d) => { const k = m.get(d.kind); return !k || d.expiresOn > k.expiresOn ? m.set(d.kind, d) : m; }, new Map<string, D>()).values()];
const paperState = (d: Date) => (day(d)! < istDate() ? "EXPIRED" : day(d)! <= addDaysTo(istDate(), REMIND_DAYS) ? "DUE" : "OK");

/** Vehicles, drivers, calls and what the emergency department should expect. Positions are not tracked: times are what somebody pressed. Gated as "ambulance". */
export default async function ambulanceRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "ambulance");
  const as = (...p: string[]) => ({ preHandler: [gate, staffGuard(...p)] });
  const read = as("ambulance:read"), write = as("ambulance:write"), manage = as("ambulance:manage");
  const run = <T>(req: FastifyRequest, fn: (tx: TenantTx) => Promise<T>) => withTenant(db, staff(req).tid, fn);
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId?: string, meta?: object) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });
  const lock = async (tx: TenantTx, req: FastifyRequest, id: string): Promise<AmbulanceTrip> => {
    const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.ambulance_trips WHERE id = ${id}::uuid AND branch_id = ANY(${req.access!.branchIds}::uuid[]) FOR UPDATE`;
    if (!r.length) throw httpError(404, "Call not found");
    return tx.ambulanceTrip.findUniqueOrThrow({ where: { id } });
  };

  // ── vehicles, papers, drivers ──
  app.get("/ambulance/setup", read, async (req) => run(req, async (tx) => {
    const vehicles = await tx.ambulanceVehicle.findMany({ where: inScope(req), include: { ambulanceDocuments: true, ambulanceTrips: { where: { status: { in: ON_ROAD } }, select: { id: true, tripNo: true } } }, orderBy: [{ active: "desc" }, { regNo: "asc" }] });
    const drivers = await tx.ambulanceDriver.findMany({ where: inScope(req), include: { ambulanceTrips: { where: { status: { in: ON_ROAD } }, select: { id: true, tripNo: true } } }, orderBy: [{ active: "desc" }, { fullName: "asc" }] });
    return {
      docKinds: DOCS, remindDays: REMIND_DAYS, charges: await chargesOf(tx, staff(req).tid),
      vehicles: vehicles.map(({ ambulanceDocuments, ambulanceTrips, ...v }) => ({ ...v, onTrip: ambulanceTrips[0] ?? null, papers: papersInForce(ambulanceDocuments).map((d) => ({ id: d.id, kind: d.kind, number: d.number, expiresOn: day(d.expiresOn), state: paperState(d.expiresOn) })).sort((a, b) => a.expiresOn!.localeCompare(b.expiresOn!)) })),
      drivers: drivers.map(({ ambulanceTrips, ...d }) => ({ ...d, onTrip: ambulanceTrips[0] ?? null, licenceExpiresOn: day(d.licenceExpiresOn), licenceState: d.licenceExpiresOn ? paperState(d.licenceExpiresOn) : "NOT_ENTERED" })),
    };
  }));
  const vehicleInput = z.object({ regNo: z.string().trim().toUpperCase().transform((v) => v.replace(/[^A-Z0-9]/g, "")).pipe(z.string().min(5, "Enter the registration number").max(12)), name: z.string().trim().max(60).optional(), kind: z.enum(["BASIC", "ADVANCED", "TRANSPORT", "MORTUARY"]), ownership: z.enum(["OWN", "PARTNER"]).default("OWN"), note: z.string().trim().max(200).optional() });
  app.post("/ambulance/vehicles", { ...manage, config: { care: "normal" } }, async (req, reply) => {
    const i = vehicleInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await run(req, async (tx) => {
      if (await tx.ambulanceVehicle.findFirst({ where: { regNo: i.regNo } })) throw httpError(409, "This vehicle is already on the list");
      const v = await tx.ambulanceVehicle.create({ data: { tenantId, branchId: req.access!.branchId, ...i, createdBy: sub } });
      await audit(tx, req, "ambulance.vehicle.add", "ambulance_vehicle", v.id, { regNo: v.regNo });
      return v;
    }));
  });
  app.patch("/ambulance/vehicles/:id", { ...manage, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = vehicleInput.omit({ regNo: true, ownership: true }).extend({ ownership: z.enum(["OWN", "PARTNER"]), active: z.boolean() }).partial().parse(req.body);
    return run(req, async (tx) => {
      const v = await tx.ambulanceVehicle.findFirst({ where: { id, ...inScope(req) }, include: { ambulanceTrips: { where: { status: { in: ON_ROAD } } } } });
      if (!v) throw httpError(404, "Vehicle not found");
      if (i.active === false && v.ambulanceTrips.length) throw httpError(409, "This vehicle is on a call right now");
      return tx.ambulanceVehicle.update({ where: { id }, data: i });
    });
  });
  app.post("/ambulance/vehicles/:id/documents", { ...manage, config: { care: "normal" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ kind: z.enum(Object.keys(DOCS) as [keyof typeof DOCS]), number: z.string().trim().max(60).optional(), expiresOn: ymdSchema, note: z.string().trim().max(200).optional() }).parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await run(req, async (tx) => { if (!(await tx.ambulanceVehicle.findFirst({ where: { id, ...inScope(req) } }))) throw httpError(404, "Vehicle not found"); return tx.ambulanceDocument.create({ data: { tenantId, vehicleId: id, ...i, expiresOn: new Date(i.expiresOn), addedBy: sub } }); }));
  });
  const driverInput = z.object({ fullName: text(2, 80), phone, licenceNo: z.string().trim().max(30).optional(), licenceExpiresOn: ymdSchema.optional() });
  app.post("/ambulance/drivers", { ...manage, config: { care: "normal" } }, async (req, reply) => {
    const i = driverInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await run(req, (tx) => tx.ambulanceDriver.create({ data: { tenantId, branchId: req.access!.branchId, ...i, licenceExpiresOn: i.licenceExpiresOn ? new Date(i.licenceExpiresOn) : null, createdBy: sub } })));
  });
  app.patch("/ambulance/drivers/:id", { ...manage, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params), { licenceExpiresOn, ...i } = driverInput.extend({ active: z.boolean() }).partial().parse(req.body);
    return run(req, async (tx) => {
      const d = await tx.ambulanceDriver.findFirst({ where: { id, ...inScope(req) }, include: { ambulanceTrips: { where: { status: { in: ON_ROAD } } } } });
      if (!d) throw httpError(404, "Driver not found");
      if (i.active === false && d.ambulanceTrips.length) throw httpError(409, "This driver is on a call right now");
      return tx.ambulanceDriver.update({ where: { id }, data: { ...i, ...(licenceExpiresOn ? { licenceExpiresOn: new Date(licenceExpiresOn) } : {}) } });
    });
  });
  app.put("/ambulance/charges", { ...manage, config: { care: "normal" } }, async (req) => {
    const i = z.object({ baseFeeItemId: z.string().uuid().optional(), includedKm: z.number().int().min(0).max(1000).default(0), perKmFeeItemId: z.string().uuid().optional() }).parse(req.body), tenantId = staff(req).tid;
    return run(req, async (tx) => {
      const ids = [...new Set([i.baseFeeItemId, i.perKmFeeItemId].filter(Boolean) as string[])];
      if ((await tx.feeItem.count({ where: { id: { in: ids }, active: true } })) !== ids.length) throw httpError(404, "That item is no longer on the price list");
      await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: SETTING } }, create: { tenantId, key: SETTING, value: i }, update: { value: i } });
      await audit(tx, req, "ambulance.charges", "tenant_settings", undefined, i);
      return i;
    });
  });

  // ── calls ──
  const show = { vehicle: { select: { regNo: true, name: true, kind: true } }, driver: { select: { fullName: true, phone: true } }, patient: { select: { id: true, fullName: true, patientNo: true } }, erVisit: { select: { id: true, arrivalNo: true, status: true } }, invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true } } } as const;
  app.get("/ambulance/trips", read, async (req) => {
    const q = z.object({ open: z.enum(["1", "0"]).default("1"), from: ymdSchema.optional(), q: z.string().trim().max(60).optional(), ...pageParams }).parse(req.query);
    const where: Prisma.AmbulanceTripWhereInput = { ...inScope(req), ...(q.open === "1" ? { OR: [{ status: { notIn: ["CLOSED", "CANCELLED"] } }, { status: "CLOSED", billStatus: "OPEN" }] } : { status: { in: ["CLOSED", "CANCELLED"] } }), ...(q.q ? { AND: [{ OR: [{ patientLabel: { contains: q.q, mode: "insensitive" } }, { tripNo: { contains: q.q, mode: "insensitive" } }, { callerPhone: { contains: q.q } }] }] } : {}), ...(q.from ? { calledAt: { gte: new Date(`${q.from}T00:00:00+05:30`) } } : {}) };
    return run(req, async (tx) => {
      const rows = await tx.ambulanceTrip.findMany({ where, include: show, orderBy: [{ calledAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 100 }) });
      return q.page ? { rows, total: await tx.ambulanceTrip.count({ where }) } : rows;
    });
  });
  app.get("/ambulance/trips/:id", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const t = await run(req, (tx) => tx.ambulanceTrip.findFirst({ where: { id, ...inScope(req) }, include: show }));
    if (!t) throw httpError(404, "Call not found");
    return { ...t, createdByName: (await staffNames(db, [t.createdBy]))(t.createdBy) };
  });
  app.post("/ambulance/trips", { ...write, config: { care: "always" } }, async (req, reply) => {
    const i = tripInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    if (!i.patientId && !i.patientLabel) throw httpError(400, "Give the patient's name, or describe them");
    return once(db, req, reply, 201, async (tx) => {
      const p = i.patientId ? await tx.patient.findFirst({ where: { id: i.patientId, ...inUse }, select: { fullName: true } }) : null;
      if (i.patientId && !p) throw httpError(404, "Patient not found");
      const year = istYear();
      const t = await tx.ambulanceTrip.create({ data: { tenantId, branchId: req.access!.branchId, tripNo: `AMB-${year}-${String(await nextSeq(tx, tenantId, `ambulance:${year}`)).padStart(5, "0")}`, ...i, patientLabel: p?.fullName ?? i.patientLabel!, createdBy: sub } });
      await audit(tx, req, "ambulance.call", "ambulance_trip", t.id, { purpose: i.purpose });
      return t;
    });
  });
  app.patch("/ambulance/trips/:id", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = tripInput.omit({ purpose: true }).partial().parse(req.body);
    return run(req, async (tx) => {
      const t = await lock(tx, req, id);
      if (["CLOSED", "CANCELLED"].includes(t.status)) throw httpError(409, "This call is closed");
      const p = i.patientId ? await tx.patient.findFirst({ where: { id: i.patientId, ...inUse }, select: { fullName: true } }) : null;
      if (i.patientId && !p) throw httpError(404, "Patient not found");
      await audit(tx, req, "ambulance.change", "ambulance_trip", id, { fields: Object.keys(i) });
      return tx.ambulanceTrip.update({ where: { id }, data: { ...i, ...(p ? { patientLabel: p.fullName } : {}) } });
    });
  });

  /** Gives the call to a vehicle and a driver. A paper that has run out is pointed out and written down, but never keeps an ambulance from an emergency. */
  app.post("/ambulance/trips/:id/assign", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ vehicleId: z.string().uuid(), driverId: z.string().uuid(), attendant: z.string().trim().max(80).optional() }).parse(req.body);
    return run(req, async (tx) => {
      const t = await lock(tx, req, id);
      if (!["REQUESTED", "ASSIGNED"].includes(t.status)) throw httpError(409, "The ambulance has already left. Close this call and take a new one");
      const v = await tx.ambulanceVehicle.findFirst({ where: { id: i.vehicleId, branchId: t.branchId, active: true }, include: { ambulanceDocuments: true, ambulanceTrips: { where: { status: { in: ON_ROAD }, id: { not: id } }, select: { tripNo: true } } } });
      const d = await tx.ambulanceDriver.findFirst({ where: { id: i.driverId, branchId: t.branchId, active: true }, include: { ambulanceTrips: { where: { status: { in: ON_ROAD }, id: { not: id } }, select: { tripNo: true } } } });
      if (!v) throw httpError(404, "Vehicle not found");
      if (!d) throw httpError(404, "Driver not found");
      if (v.ambulanceTrips[0]) throw httpError(409, `${v.regNo} is on call ${v.ambulanceTrips[0].tripNo}`, { code: "BUSY_VEHICLE" });
      if (d.ambulanceTrips[0]) throw httpError(409, `${d.fullName} is on call ${d.ambulanceTrips[0].tripNo}`, { code: "BUSY_DRIVER" });
      const warnings = [...papersInForce(v.ambulanceDocuments).filter((x) => paperState(x.expiresOn) === "EXPIRED").map((x) => `${v.regNo}: ${DOCS[x.kind as keyof typeof DOCS].toLowerCase()} ran out on ${day(x.expiresOn)}`), ...(d.licenceExpiresOn && paperState(d.licenceExpiresOn) === "EXPIRED" ? [`${d.fullName}: driving licence ran out on ${day(d.licenceExpiresOn)}`] : [])];
      await audit(tx, req, "ambulance.assign", "ambulance_trip", id, { vehicle: v.regNo, warnings });
      // Two people sending the same vehicle at the same moment: the index in the database lets only one through.
      const out = await tx.ambulanceTrip.update({ where: { id }, data: { vehicleId: v.id, driverId: d.id, attendant: i.attendant || null, status: "ASSIGNED", assignedAt: t.assignedAt ?? new Date() } }).catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "That vehicle or driver was just sent on another call", { code: "BUSY_VEHICLE" }) : e; });
      return { ...out, warnings };
    });
  });

  app.post("/ambulance/trips/:id/step", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ step: z.enum(["STARTED", "REACHED", "LEFT", "ARRIVED", "CLOSED"]), km: z.number().int().min(0).max(5_000_000).optional(), distanceKm: z.number().int().min(0).max(5_000).optional(), expectedAt: z.coerce.date().optional() }).parse(req.body);
    return run(req, async (tx) => {
      const t = await lock(tx, req, id), now = new Date();
      if (t.status === "REQUESTED") throw httpError(409, "Choose a vehicle and a driver first");
      if (STEPS.indexOf(i.step) <= STEPS.indexOf(t.status as (typeof STEPS)[number]) || t.status === "CANCELLED") throw httpError(409, "This step is already done");
      const startKm = i.step === "STARTED" ? i.km ?? null : t.startKm, endKm = ["ARRIVED", "CLOSED"].includes(i.step) ? i.km ?? t.endKm : t.endKm;
      if (endKm !== null && startKm === null) throw httpError(400, "The reading at the start was not entered. Enter the distance instead");
      if (endKm !== null && startKm !== null && endKm < startKm) throw httpError(400, `The reading at the start was ${startKm} km. The end cannot be lower`);
      const distanceKm = endKm !== null && startKm !== null ? endKm - startKm : i.distanceKm ?? t.distanceKm;
      if (distanceKm !== null && distanceKm > 5_000) throw httpError(400, "That is more than 5,000 km. Check the readings");
      await audit(tx, req, `ambulance.${i.step.toLowerCase()}`, "ambulance_trip", id);
      return tx.ambulanceTrip.update({ where: { id }, data: { status: i.step, [STAMP[i.step]]: now, startKm, endKm, distanceKm, ...(i.expectedAt ? { expectedAt: i.expectedAt } : {}) } });
    });
  });
  app.post("/ambulance/trips/:id/cancel", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: text(3, 200) }).parse(req.body);
    return run(req, async (tx) => {
      const t = await lock(tx, req, id);
      if (["ARRIVED", "CLOSED", "CANCELLED"].includes(t.status)) throw httpError(409, "This call is already over");
      await audit(tx, req, "ambulance.cancel", "ambulance_trip", id, { reason });
      return tx.ambulanceTrip.update({ where: { id }, data: { status: "CANCELLED", cancelReason: reason, closedAt: new Date(), billStatus: "NO_CHARGE", billReason: "Call cancelled" } });
    });
  });

  // ── the emergency department ──
  /** Tells the emergency department who is on the way, how bad it is and when they should be here. */
  app.post("/ambulance/trips/:id/alert", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ triage: z.number().int().min(1).max(5), note: text(3, 300), expectedAt: z.coerce.date() }).parse(req.body);
    if (i.expectedAt.getTime() < Date.now() - 5 * 60_000 || i.expectedAt.getTime() > Date.now() + 12 * 3_600_000) throw httpError(400, "The expected time has to be within the next 12 hours");
    return run(req, async (tx) => {
      const t = await lock(tx, req, id);
      if (["CLOSED", "CANCELLED"].includes(t.status) || t.erVisitId) throw httpError(409, "This patient has already arrived, or the call is over");
      if (!t.toUs) throw httpError(409, "This call goes to another hospital");
      await audit(tx, req, "ambulance.alert", "ambulance_trip", id, { triage: i.triage });
      return tx.ambulanceTrip.update({ where: { id }, data: { alertTriage: i.triage, alertNote: i.note, expectedAt: i.expectedAt } });
    });
  });
  /** What the emergency board shows above the patients who are already here. */
  app.get("/ambulance/incoming", as("ambulance:read", "er:read"), async (req) => run(req, async (tx) => (await tx.ambulanceTrip.findMany({ where: { ...inScope(req), toUs: true, erVisitId: null, alertTriage: { not: null }, status: { in: ["REQUESTED", ...ON_ROAD] } }, include: { vehicle: { select: { regNo: true } } }, orderBy: [{ alertTriage: "asc" }, { expectedAt: "asc" }] })).map((t) => ({ id: t.id, tripNo: t.tripNo, patientId: t.patientId, patientLabel: t.patientLabel, triage: t.alertTriage, note: t.alertNote, expectedAt: t.expectedAt, status: t.status, vehicle: t.vehicle?.regNo ?? null }))));
  /** The patient is at the door: opens the emergency visit with what the crew reported, and ties the two together. */
  app.post("/ambulance/trips/:id/arrival", { ...as("er:write"), config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ triage: z.number().int().min(1).max(5).optional(), complaint: text(2, 300).optional() }).parse(req.body ?? {}), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await run(req, async (tx) => {
      const t = await lock(tx, req, id), now = new Date();
      if (t.status === "CANCELLED") throw httpError(409, "This call was cancelled");
      if (t.erVisitId) throw httpError(409, "This arrival is already registered", { code: "ALREADY_ARRIVED", erVisitId: t.erVisitId });
      if (!t.toUs) throw httpError(409, "This call goes to another hospital");
      const triage = i.triage ?? t.alertTriage, complaint = i.complaint ?? t.alertNote ?? t.condition;
      if (!triage || !complaint) throw httpError(400, "Give the triage level and what is wrong");
      if (t.patientId && (await tx.erVisit.count({ where: { patientId: t.patientId, status: { in: OPEN_ER } } }))) throw httpError(409, "This patient is already in the emergency department");
      const year = istYear();
      const v = await tx.erVisit.create({ data: { tenantId, branchId: t.branchId, arrivalNo: `ER-${year}-${String(await nextSeq(tx, tenantId, `er:${year}`)).padStart(5, "0")}`, patientId: t.patientId, patientLabel: t.patientLabel, complaint, triage, arrivalMode: "AMBULANCE", notes: `Ambulance call ${t.tripNo}`, createdBy: sub } });
      const here = ["ASSIGNED", "STARTED", "REACHED", "LEFT"].includes(t.status);
      await tx.ambulanceTrip.update({ where: { id }, data: { erVisitId: v.id, ...(here ? { status: "ARRIVED", arrivedAt: now } : {}) } });
      await audit(tx, req, "er.register", "er_visit", v.id, { triage, trip: t.tripNo });
      return v;
    }));
  });

  // ── charges ──
  app.post("/ambulance/trips/:id/bill", { ...write, config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), tenantId = staff(req).tid;
    const prefix = (await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { slug: true } })).slug.slice(0, 3).toUpperCase();
    return once(db, req, reply, 201, async (tx) => {
      const t = await lock(tx, req, id), c = await chargesOf(tx, tenantId);
      if (t.billStatus !== "OPEN") throw httpError(409, "This call is already charged, or was marked as free");
      if (!["ARRIVED", "CLOSED"].includes(t.status)) throw httpError(409, "Charge it when the ambulance has arrived");
      if (!c.baseFeeItemId) throw httpError(409, "Choose what an ambulance call costs first, under Vehicles and charges", { code: "NO_PRICE" });
      if (c.perKmFeeItemId && t.distanceKm === null) throw httpError(409, "Enter the distance first. The charge depends on it", { code: "DISTANCE" });
      const extra = c.perKmFeeItemId ? Math.max(0, t.distanceKm! - c.includedKm) : 0;
      const r = await chargeForModule(tx, req, { sourceId: id, patientId: t.patientId, label: t.patientLabel, erVisitId: t.erVisitId, branch: req.access!.allowed.find((b) => b.id === t.branchId)!, tenantPrefix: prefix, note: `Ambulance call ${t.tripNo}`, lines: [{ kind: "AMBULANCE", feeItemId: c.baseFeeItemId, quantity: 1, note: t.tripNo }, ...(extra ? [{ kind: "AMBULANCE_KM", feeItemId: c.perKmFeeItemId!, quantity: extra, note: `${t.distanceKm} km, ${c.includedKm} included` }] : [])] });
      if (r.unpriced.length || r.where === "NONE") throw httpError(409, `${r.unpriced.map((x) => `“${x}”`).join(" and ")} has no price yet. Set it in Settings, under Price list.`, { code: "NO_PRICE" });
      await tx.ambulanceTrip.update({ where: { id }, data: { billStatus: r.where === "BILL" ? "BILLED" : "ON_CARE", invoiceId: r.invoiceId } });
      await audit(tx, req, "ambulance.bill", "ambulance_trip", id, { where: r.where, amountPaise: r.amountPaise });
      return r;
    });
  });
  app.post("/ambulance/trips/:id/no-charge", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: text(3, 200) }).parse(req.body);
    return run(req, async (tx) => {
      const t = await lock(tx, req, id);
      if (t.billStatus !== "OPEN") throw httpError(409, "This call is already charged, or was marked as free");
      await audit(tx, req, "ambulance.no_charge", "ambulance_trip", id, { reason });
      return tx.ambulanceTrip.update({ where: { id }, data: { billStatus: "NO_CHARGE", billReason: reason } });
    });
  });
}
