import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { paymentMethodSchema } from "@hms/contracts";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { authorize, hasPermission, inScope } from "../authz";
import { createInvoice, createPatientAdvance, istDay, refundInvoice } from "../billing";
import { CLAIM_OVER, releaseForVoid, rupees } from "../credits";
import { featuresOf, tenantInfo } from "../gates";
import { staff, staffGuard, todayIst } from "../guards";
import { createLabOrder } from "../lab";
import { cancelTerms, cover, previewStay, priceItems, recordUse, releaseUses, saleState, sellPackage, unusedOf, WARD_KINDS } from "../packages";
import { httpError, prefixOf } from "../util";
import { stayDays } from "./ipd";

const idParam = z.object({ id: z.string().uuid() });
const paise = z.number().int().min(0).max(1_000_000_000);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).transform((s) => new Date(`${s}T00:00:00Z`)).refine((d) => !isNaN(d.getTime()), "Enter a real date");
const text = (max: number) => z.string().trim().max(max);
const itemInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("FEE"), feeItemId: z.string().uuid(), quantity: z.number().int().min(1).max(1000).default(1) }),
  z.object({ kind: z.literal("LAB_TEST"), labTestId: z.string().uuid(), quantity: z.number().int().min(1).max(100).default(1) }),
  z.object({ kind: z.literal("ROOM_DAY"), wardKind: z.enum(WARD_KINDS), quantity: z.number().int().min(1).max(365) }),
  z.object({ kind: z.literal("MEDICINE"), limitPaise: paise.min(1) }),
]);
const packageInput = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,30}$/, "Use 2 to 30 letters, digits or dashes"), name: text(120).min(3), kind: z.enum(["PROCEDURE", "CHECKUP"]), pricePaise: paise, gstPercent: z.number().int().min(0).max(100).default(0), validDays: z.number().int().min(1).max(730).default(30),
  onSaleFrom: day.nullable().optional(), onSaleUntil: day.nullable().optional(), branchIds: z.array(z.string().uuid()).max(100).default([]), cancelFeePercent: z.number().int().min(0).max(100).default(0), terms: text(1000).nullable().optional(), items: z.array(itemInput).min(1, "Add at least one item").max(100),
});
const payment = z.object({ method: paymentMethodSchema, amountPaise: paise.min(1).optional(), reference: text(80).optional() });

/** Procedure and health-check packages: what is in them, who bought one, and what has been used. Separate from health cards. */
export default async function packageRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const read = { preHandler: staffGuard("billing:read") };
  const write = { preHandler: staffGuard("billing:write") };
  const manage = { preHandler: staffGuard("packages:manage") };
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId: string, meta: object = {}) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });
  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
  const branchOf = (req: FastifyRequest, id: string) => ({ id, code: req.access!.allowed.find((b) => b.id === id)?.code ?? req.access!.branchCode });

  // ── what is on offer ──
  app.get("/packages", read, async (req) => {
    const { all } = z.object({ all: z.enum(["true", "false"]).optional() }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const now = new Date(`${todayIst()}T00:00:00Z`);
      const rows = await tx.carePackage.findMany({ where: all === "true" ? {} : { active: true, OR: [{ branchIds: { isEmpty: true } }, { branchIds: { has: req.access!.branchId } }] }, include: { items: true, _count: { select: { sales: true } } }, orderBy: [{ active: "desc" }, { name: "asc" }] });
      return Promise.all(rows.map(async ({ tenantId: _t, items, _count, ...p }) => {
        const priced = await priceItems(tx, items, req.access!.branchId);
        const list = items.map((i, n) => ({ id: i.id, kind: i.kind, feeItemId: i.feeItemId, labTestId: i.labTestId, wardKind: i.wardKind, quantity: i.quantity, limitPaise: i.limitPaise, ...priced[n]! }));
        return { ...p, items: list, sold: _count.sales, listPaise: list.reduce((a, i) => a + (i.kind === "MEDICINE" ? i.limitPaise! : i.quantity * i.listPaise), 0), onSale: p.active && (!p.onSaleFrom || now >= p.onSaleFrom) && (!p.onSaleUntil || now <= p.onSaleUntil) };
      })).then((r) => (all === "true" ? r : r.filter((p) => p.onSale)));
    });
  });
  const check = async (tx: TenantTx, i: Partial<z.infer<typeof packageInput>>) => {
    if (i.onSaleFrom && i.onSaleUntil && i.onSaleUntil < i.onSaleFrom) throw httpError(400, "The last day on sale is before the first");
    if (i.branchIds?.length && (await tx.branch.count({ where: { id: { in: i.branchIds } } })) !== new Set(i.branchIds).size) throw httpError(404, "Branch not found");
    if (!i.items) return;
    const fees = i.items.flatMap((x) => (x.kind === "FEE" ? [x.feeItemId] : [])), tests = i.items.flatMap((x) => (x.kind === "LAB_TEST" ? [x.labTestId] : []));
    for (const [ids, label] of [[fees, "price list item"], [tests, "test"]] as const) if (new Set(ids).size !== ids.length) throw httpError(400, `The same ${label} is in the package twice. Raise its number instead`);
    const rooms = i.items.flatMap((x) => (x.kind === "ROOM_DAY" ? [x.wardKind] : []));
    if (new Set(rooms).size !== rooms.length || i.items.filter((x) => x.kind === "MEDICINE").length > 1) throw httpError(400, "Put each kind of room, and the medicine limit, in the package once");
    if ((await tx.feeItem.count({ where: { id: { in: fees }, active: true } })) !== fees.length) throw httpError(404, "An item is not on the price list");
    if ((await tx.labTest.count({ where: { id: { in: tests }, active: true } })) !== tests.length) throw httpError(404, "A test is not in the lab's list");
  };
  const dup = (e: unknown): never => { if ((e as { code?: string }).code === "P2002") throw httpError(409, "Another package already has that code"); throw e; };
  app.post("/packages", { ...manage, config: { care: "normal" } }, async (req, reply) => {
    const { items, ...i } = packageInput.parse(req.body);
    const tenantId = staff(req).tid;
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      await check(tx, { ...i, items });
      const p = await tx.carePackage.create({ data: { tenantId, createdBy: staff(req).sub, ...i } }).catch(dup);
      await tx.carePackageItem.createMany({ data: items.map((x) => ({ tenantId, packageId: p.id, ...x })) });
      await audit(tx, req, "package.create", "package", p.id, { code: p.code, pricePaise: p.pricePaise });
      return p;
    }));
  });
  // Changes what is sold from now on. Packages already sold keep their price, rules and items.
  app.patch("/packages/:id", { ...manage, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { items, ...i } = packageInput.omit({ code: true, kind: true }).extend({ gstPercent: z.number().int().min(0).max(100), validDays: z.number().int().min(1).max(730), branchIds: z.array(z.string().uuid()).max(100), cancelFeePercent: z.number().int().min(0).max(100), active: z.boolean() }).partial().parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const p = await tx.carePackage.findUnique({ where: { id } });
      if (!p) throw httpError(404, "Package not found");
      await check(tx, { onSaleFrom: p.onSaleFrom, onSaleUntil: p.onSaleUntil, ...i, items });
      if (items) { await tx.carePackageItem.deleteMany({ where: { packageId: id } }); await tx.carePackageItem.createMany({ data: items.map((x) => ({ tenantId, packageId: id, ...x })) }); }
      await audit(tx, req, "package.update", "package", id, { code: p.code, before: { pricePaise: p.pricePaise, active: p.active }, changed: { ...i, items } });
      return tx.carePackage.update({ where: { id }, data: i });
    });
  });

  // ── what one patient bought ──
  const saleInclude = { patient: { select: { id: true, fullName: true, patientNo: true } }, items: { orderBy: { id: "asc" as const } }, invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, refundedPaise: true } }, admission: { select: { id: true, admissionNo: true, status: true, invoiceId: true } } };
  type Sale = Awaited<ReturnType<typeof loadSale>>;
  const loadSale = async (tx: TenantTx, req: FastifyRequest, id: string, lock = false) => {
    if (lock) { await tx.$queryRaw`SELECT id FROM hms.patient_packages WHERE id = ${id}::uuid FOR UPDATE`; await tx.$queryRaw`SELECT id FROM hms.patient_package_items WHERE sale_id = ${id}::uuid ORDER BY id FOR UPDATE`; }
    const s = await tx.patientPackage.findFirst({ where: { id, ...inScope(req) }, include: saleInclude });
    if (!s) throw httpError(404, "Package not found");
    return s;
  };
  const saleView = ({ tenantId: _t, items, ...s }: Sale) => {
    const usedPaise = items.reduce((a, i) => a + i.usedPaise, 0), units = items.filter((i) => i.kind !== "MEDICINE"), total = units.reduce((a, i) => a + i.quantity, 0);
    return { ...s, state: saleState(s), items: items.map(({ tenantId: _x, ...i }) => ({ ...i, ...unusedOf(i) })), usedPaise, marginPaise: s.pricePaise - usedPaise, progressPct: total ? Math.round((units.reduce((a, i) => a + i.usedQty, 0) / total) * 100) : 0 };
  };
  app.get("/patients/:id/packages", read, async (req) => { const { id } = idParam.parse(req.params); return withTenant(db, staff(req).tid, async (tx) => (await tx.patientPackage.findMany({ where: { patientId: id, ...inScope(req) }, include: saleInclude, orderBy: { soldAt: "desc" }, take: 50 })).map(saleView)); });
  app.get("/package-sales", read, async (req) => {
    const q = z.object({ state: z.enum(["ACTIVE", "EXPIRED", "COMPLETED", "CANCELLED"]).optional(), packageId: z.string().uuid().optional(), q: text(60).optional() }).parse(req.query);
    const now = new Date(`${todayIst()}T00:00:00Z`);
    return withTenant(db, staff(req).tid, async (tx) => (await tx.patientPackage.findMany({ where: { ...inScope(req), ...(q.packageId ? { packageId: q.packageId } : {}), ...(q.state === "EXPIRED" ? { status: "ACTIVE", expiresOn: { lt: now } } : q.state === "ACTIVE" ? { status: "ACTIVE", expiresOn: { gte: now } } : q.state ? { status: q.state } : {}), ...(q.q ? { OR: [{ saleNo: { contains: q.q, mode: "insensitive" as const } }, { patient: { fullName: { contains: q.q, mode: "insensitive" as const } } }, { patient: { patientNo: { contains: q.q, mode: "insensitive" as const } } }] } : {}) }, include: saleInclude, orderBy: { soldAt: "desc" }, take: 200 })).map(saleView));
  });
  app.get("/package-sales/:id", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const { s, uses, extras } = await withTenant(db, staff(req).tid, async (tx) => {
      const s = await loadSale(tx, req, id);
      // What was billed beside the package on the same stay: the inpatient bill without the package's own line.
      const stay = s.admission?.invoiceId ? await tx.invoice.findUnique({ where: { id: s.admission.invoiceId }, select: { totalPaise: true, status: true } }) : null;
      return { s, extras: stay && stay.status !== "VOID" ? stay.totalPaise - (s.invoiceId === s.admission!.invoiceId ? s.pricePaise : 0) : 0, uses: await tx.packageUse.findMany({ where: { saleId: id }, include: { item: { select: { label: true } }, labOrder: { select: { id: true, orderNo: true } }, invoice: { select: { invoiceNo: true } }, admission: { select: { id: true, admissionNo: true } }, appointment: { select: { scheduledAt: true } } }, orderBy: { usedAt: "desc" } }) };
    });
    const who = await names([s.soldBy, s.closedBy, ...uses.map((u) => u.byId)]);
    return { ...saleView(s), soldByName: who.get(s.soldBy) ?? null, closedByName: s.closedBy ? who.get(s.closedBy) ?? null : null, extrasPaise: extras, cancelTerms: cancelTerms(s, s.items, (s.invoice?.paidPaise ?? 0) - (s.invoice?.refundedPaise ?? 0), false),
      uses: uses.map((u) => ({ id: u.id, label: u.item.label, quantity: u.quantity, valuePaise: u.valuePaise, usedAt: u.usedAt, by: who.get(u.byId) ?? null, note: u.note, on: u.labOrder ? { kind: "LAB", ref: u.labOrder.orderNo } : u.appointment ? { kind: "VISIT", ref: u.appointment.scheduledAt.toISOString().slice(0, 10) } : u.admission ? { kind: "ADMISSION", ref: u.admission.admissionNo } : u.invoice ? { kind: "BILL", ref: u.invoice.invoiceNo } : null, reversedAt: u.reversedAt, reverseReason: u.reverseReason, byHand: !u.labOrder && !u.appointment && !u.invoice && !u.reversedAt })) };
  });

  // Sells a package: billed now, or as a line on the inpatient bill with an optional deposit. A health check also orders its tests.
  app.post("/patients/:id/packages", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const { id: patientId } = idParam.parse(req.params);
    const i = z.object({ packageId: z.string().uuid(), billing: z.enum(["NOW", "AT_DISCHARGE"]).default("NOW"), payment: payment.optional(), deposit: payment.extend({ amountPaise: paise.min(1) }).optional(), orderTests: z.boolean().optional() }).parse(req.body);
    const tenantId = staff(req).tid, by = staff(req).sub, prefix = await prefixOf(db, tenantId), labOn = featuresOf(await tenantInfo(db, tenantId)).includes("lab");
    if (i.billing === "AT_DISCHARGE" && i.payment) throw httpError(400, "This package is billed at discharge. Take a deposit instead");
    const branch = { id: req.access!.branchId, code: req.access!.branchCode };
    const out = await withTenant(db, tenantId, async (tx) => {
      if (!(await tx.patient.findUnique({ where: { id: patientId } }))) throw httpError(404, "Patient not found");
      const stay = await tx.admission.findFirst({ where: { patientId, status: "ADMITTED", branchId: branch.id }, select: { id: true } });
      const s = await sellPackage(tx, {
        tenantId, branchId: branch.id, patientId, packageId: i.packageId, billing: i.billing, admissionId: stay?.id, by,
        invoiceFor: async (p) => {
          if (i.billing === "AT_DISCHARGE") return undefined;
          authorize(req, "billing:write", { discountPercent: 0, amountPaise: p.pricePaise });
          return (await createInvoice(tx, { tenantId, tenantPrefix: prefix, branch, patientId, source: "PACKAGE", createdBy: by, payment: i.payment, lines: [{ kind: "SERVICE", description: `Package: ${p.name} (${p.saleNo})`, quantity: 1, unitPaise: p.pricePaise, gstPercent: p.gstPercent }] })).id;
        },
      });
      if (i.deposit) await createPatientAdvance(tx, { tenantId, patientId, amountPaise: i.deposit.amountPaise, method: i.deposit.method, reference: i.deposit.reference, notes: `Deposit for package ${s.saleNo}`, receivedBy: by });
      await audit(tx, req, "package.sell", "patient_package", s.id, { saleNo: s.saleNo, pricePaise: s.pricePaise, billing: i.billing });
      const tests = await tx.patientPackageItem.findMany({ where: { saleId: s.id, kind: "LAB_TEST" }, select: { labTestId: true } });
      const order = labOn && tests.length && (i.orderTests ?? s.kind === "CHECKUP") ? await createLabOrder(tx, { tenantId, prefix, branch, patientId, testIds: tests.map((t) => t.labTestId!), orderedBy: by }) : null;
      return { ...saleView(await loadSale(tx, req, s.id)), labOrder: order ? { id: order.id, orderNo: order.orderNo } : null };
    });
    return reply.code(201).send(out);
  });

  const active = (s: Sale) => { const st = saleState(s); if (st !== "ACTIVE") throw httpError(409, `This package is ${st.toLowerCase()}`); };
  // More of the included tests. What the package still holds is free; any other test is billed as usual.
  app.post("/package-sales/:id/lab-orders", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { testIds } = z.object({ testIds: z.array(z.string().uuid()).min(1).max(40) }).parse(req.body);
    const tenantId = staff(req).tid, prefix = await prefixOf(db, tenantId);
    if (!featuresOf(await tenantInfo(db, tenantId)).includes("lab")) throw httpError(402, "Your plan does not include the laboratory module");
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => { const s = await loadSale(tx, req, id); active(s); return createLabOrder(tx, { tenantId, prefix, branch: branchOf(req, s.branchId), patientId: s.patientId, testIds, orderedBy: staff(req).sub }); }));
  });
  // Something from the price list was done. Past what is left it is refused, and goes on a bill as an extra instead.
  app.post("/package-sales/:id/uses", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ itemId: z.string().uuid(), quantity: z.number().int().min(1).max(1000).default(1), note: text(200).optional() }).parse(req.body);
    const tenantId = staff(req).tid;
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const s = await loadSale(tx, req, id, true); active(s);
      const item = s.items.find((x) => x.id === i.itemId);
      if (!item) throw httpError(404, "That is not in this package");
      if (item.kind !== "FEE") throw httpError(400, item.kind === "LAB_TEST" ? "Order the test: that uses it up" : item.kind === "ROOM_DAY" ? "Room days are counted at discharge" : "Choose the package at the pharmacy counter");
      const left = item.quantity - item.usedQty;
      if (i.quantity > left) throw httpError(409, left ? `Only ${left} of ${item.label} is left in this package. Bill the rest as an extra` : `${item.label} is used up in this package. Bill it as an extra`);
      const used = await cover(tx, { patientId: s.patientId, branchId: s.branchId, kind: "FEE", ref: item.feeItemId!, quantity: i.quantity, saleId: s.id });
      if (used.reduce((a, u) => a + u.quantity, 0) !== i.quantity) throw httpError(409, "This package cannot be used here");
      await recordUse(tx, tenantId, staff(req).sub, used, { admissionId: s.admission?.status === "ADMITTED" ? s.admission.id : undefined, note: i.note });
      return saleView(await loadSale(tx, req, id));
    }));
  });
  app.post("/package-sales/:id/uses/:useId/reverse", { ...write, config: { care: "continue" } }, async (req) => {
    const p = z.object({ id: z.string().uuid(), useId: z.string().uuid() }).parse(req.params);
    const { reason } = z.object({ reason: text(200).min(3, "Say why") }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const s = await loadSale(tx, req, p.id, true); active(s);
      const u = await tx.packageUse.findFirst({ where: { id: p.useId, saleId: s.id } });
      if (!u) throw httpError(404, "Not found");
      if (u.labOrderId || u.appointmentId || u.invoiceId) throw httpError(409, "This was used on an order, a visit or a bill. Cancel that instead");
      if (!(await releaseUses(tx, { id: u.id }, staff(req).sub, reason))) throw httpError(409, "Already taken back");
      return saleView(await loadSale(tx, req, p.id));
    });
  });
  app.post("/package-sales/:id/admission", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { admissionId } = z.object({ admissionId: z.string().uuid() }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const s = await loadSale(tx, req, id, true); active(s);
      if (s.admission && s.admission.status === "ADMITTED") throw httpError(409, `Already used for admission ${s.admission.admissionNo}`);
      const a = await tx.admission.findFirst({ where: { id: admissionId, patientId: s.patientId, status: "ADMITTED", ...inScope(req) } });
      if (!a) throw httpError(404, "The patient has no open admission here");
      if (s.branchIds.length && !s.branchIds.includes(a.branchId)) throw httpError(409, "This package is not offered at this branch");
      await tx.patientPackage.update({ where: { id }, data: { admissionId } });
      return saleView(await loadSale(tx, req, id));
    });
  });
  // How the packages tied to a stay will change its bill, so the discharge screen shows the same figure the bill will.
  app.get("/ipd/admissions/:id/packages", { preHandler: staffGuard("ipd:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const a = await tx.admission.findFirst({ where: { id, ...inScope(req) }, include: { stays: true } });
      if (!a) throw httpError(404, "Admission not found");
      const end = a.dischargedAt ?? new Date();
      const sales = await tx.patientPackage.findMany({ where: { patientId: a.patientId, OR: [{ admissionId: id }, { admissionId: null, status: "ACTIVE", expiresOn: { gte: new Date(`${todayIst()}T00:00:00Z`) } }] }, include: saleInclude, orderBy: { soldAt: "asc" } });
      return { sales: sales.map(saleView), ...(a.status === "ADMITTED" ? await previewStay(tx, { admissionId: id, patientId: a.patientId, branchId: a.branchId, stays: a.stays.map((s) => ({ id: s.id, bedId: s.bedId, days: stayDays(s.fromAt, s.toAt ?? end) })) }) : { lines: [], days: {} }) };
    });
  });

  /** A package that was to be billed at discharge, billed now instead. */
  const billNow = async (tx: TenantTx, req: FastifyRequest, s: Sale, prefix: string) => {
    authorize(req, "billing:write", { discountPercent: 0, amountPaise: s.pricePaise });
    const inv = await createInvoice(tx, { tenantId: staff(req).tid, tenantPrefix: prefix, branch: branchOf(req, s.branchId), patientId: s.patientId, source: "PACKAGE", createdBy: staff(req).sub, lines: [{ kind: "SERVICE", description: `Package: ${s.name} (${s.saleNo})`, quantity: 1, unitPaise: s.pricePaise, gstPercent: s.gstPercent }] });
    await tx.patientPackage.update({ where: { id: s.id }, data: { invoiceId: inv.id } });
  };
  app.post("/package-sales/:id/bill", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), prefix = await prefixOf(db, staff(req).tid);
    return withTenant(db, staff(req).tid, async (tx) => {
      const s = await loadSale(tx, req, id, true);
      if (s.status !== "ACTIVE") throw httpError(409, `This package is ${s.status.toLowerCase()}`);
      if (s.invoiceId) throw httpError(409, "This package is already billed");
      await billNow(tx, req, s, prefix);
      return saleView(await loadSale(tx, req, id));
    });
  });
  // Closes a package that is finished with. Whatever was not used is reported, and is not refunded.
  app.post("/package-sales/:id/complete", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const s = await loadSale(tx, req, id, true);
      if (s.status !== "ACTIVE") throw httpError(409, `This package is ${s.status.toLowerCase()}`);
      if (!s.invoiceId) throw httpError(409, s.admission?.status === "ADMITTED" ? "This package goes on the inpatient bill. Discharge the patient first" : "This package has not been billed yet. Bill it first");
      await tx.patientPackage.update({ where: { id }, data: { status: "COMPLETED", closedAt: new Date(), closedBy: staff(req).sub } });
      const left = s.items.map((i) => ({ label: i.label, ...unusedOf(i) })).filter((i) => i.leftPaise > 0 || (i.left ?? 0) > 0);
      await audit(tx, req, "package.complete", "patient_package", id, { unused: left });
      return { ...saleView(await loadSale(tx, req, id)), unused: left };
    });
  });
  // Cancelling keeps what was used at list price and the package's own fee, and hands back the rest. Refunding needs the refund permission.
  app.post("/package-sales/:id/cancel", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ reason: text(200).min(3, "Say why"), waiveFee: z.boolean().default(false), method: paymentMethodSchema.default("CASH") }).parse(req.body);
    const tenantId = staff(req).tid, by = staff(req).sub, prefix = await prefixOf(db, tenantId);
    if (i.waiveFee && !hasPermission(req, "packages:manage")) throw httpError(403, "Only someone who manages packages can waive the cancellation fee");
    return withTenant(db, tenantId, async (tx) => {
      const s = await loadSale(tx, req, id, true);
      if (s.status !== "ACTIVE") throw httpError(409, `This package is already ${s.status.toLowerCase()}`);
      if (s.admission && s.invoiceId && s.invoiceId === s.admission.invoiceId) throw httpError(409, "This package is on the inpatient bill. Refund that bill instead");
      if (s.invoice && ((await tx.claim.count({ where: { invoiceId: s.invoice.id, status: { notIn: CLAIM_OVER } } })) || (await tx.companyCharge.count({ where: { invoiceId: s.invoice.id, status: "OPEN" } })))) throw httpError(409, "An insurer or a company is paying for this package. Take the bill off them first");
      const paid = (s.invoice?.paidPaise ?? 0) - (s.invoice?.refundedPaise ?? 0), t = cancelTerms(s, s.items, paid, i.waiveFee);
      const open = s.invoice ? s.invoice.totalPaise - s.invoice.paidPaise : 0;
      if (paid > 0 && open > 0 && t.keepPaise > 0) throw httpError(409, `${rupees(open)} is still open on the package's bill. Collect it first, then cancel`);
      if (t.refundPaise > 0) { if (!hasPermission(req, "billing:refund")) throw httpError(403, `${rupees(t.refundPaise)} has to be handed back, and that needs the refund permission`); authorize(req, "billing:refund", { amountPaise: t.refundPaise }); }
      await tx.patientPackage.update({ where: { id }, data: { status: "CANCELLED", closedAt: new Date(), closedBy: by, closeReason: i.reason, refundPaise: t.refundPaise, cancelFeePaise: Math.max(0, t.keepPaise - t.usedPaise) } });
      if (t.refundPaise > 0) await refundInvoice(tx, { tenantId, invoiceId: s.invoiceId!, amountPaise: t.refundPaise, method: i.method, reason: `Package ${s.saleNo} cancelled: ${i.reason}`, by });
      let billNo: string | null = null;
      if (paid === 0) {
        if (s.invoice && s.invoice.status !== "VOID") { await releaseForVoid(tx, { invoiceId: s.invoice.id, by }); if ((await tx.invoice.updateMany({ where: { id: s.invoice.id, paidPaise: 0 }, data: { status: "VOID", voidedAt: new Date() } })).count === 0) throw httpError(409, "A payment has just been taken on this bill. Try again"); }
        // Nothing was paid, but something was used: that is billed on its own, at list price.
        const lines = s.items.filter((x) => x.usedPaise > 0).map((x) => ({ kind: x.kind === "LAB_TEST" ? ("LAB" as const) : x.kind === "MEDICINE" ? ("MEDICINE" as const) : ("SERVICE" as const), description: `${x.label}${x.kind === "MEDICINE" ? "" : `, ${x.usedQty} used`}`, quantity: 1, unitPaise: x.usedPaise }));
        if (t.feePaise > 0) lines.push({ kind: "SERVICE", description: "Cancellation fee", quantity: 1, unitPaise: t.feePaise });
        const total = lines.reduce((a, l) => a + l.unitPaise, 0);
        if (total > 0) billNo = (await createInvoice(tx, { tenantId, tenantPrefix: prefix, branch: branchOf(req, s.branchId), patientId: s.patientId, source: "PACKAGE", createdBy: by, note: `Package ${s.saleNo} cancelled`, discountPaise: Math.max(0, total - s.pricePaise), lines })).invoiceNo;
      }
      await audit(tx, req, "package.cancel", "patient_package", id, { reason: i.reason, ...t, billNo });
      return { ...saleView(await loadSale(tx, req, id)), ...t, billNo };
    });
  });

  // Package price against what was really used, at price list value. The system holds no cost of a procedure, so this is not profit.
  app.get("/packages/report", read, async (req) => {
    const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query);
    const to = q.to ?? todayIst(), from = q.from ?? `${to.slice(0, 8)}01`;
    return withTenant(db, staff(req).tid, async (tx) => {
      const rows = await tx.patientPackage.findMany({ where: { ...inScope(req), soldAt: { gte: istDay(from).from, lt: istDay(to).to } }, include: { items: true } });
      const by = new Map<string, typeof rows>(); for (const r of rows) by.set(r.packageId, [...(by.get(r.packageId) ?? []), r]);
      return { from, to, packages: [...by.entries()].map(([packageId, all]) => {
        const kept = all.filter((s) => s.status !== "CANCELLED"), over = kept.filter((s) => saleState(s) !== "ACTIVE");
        const incomePaise = kept.reduce((a, s) => a + s.pricePaise, 0), usedPaise = kept.reduce((a, s) => a + s.items.reduce((x, i) => x + i.usedPaise, 0), 0);
        const unused = new Map<string, number>(); for (const s of over) for (const i of s.items) if (i.kind !== "MEDICINE" && i.quantity > i.usedQty) unused.set(i.label, (unused.get(i.label) ?? 0) + i.quantity - i.usedQty);
        return { packageId, name: all[0]!.name, sold: all.length, cancelled: all.length - kept.length, finished: over.length, incomePaise, usedPaise, differencePaise: incomePaise - usedPaise, refundedPaise: all.reduce((a, s) => a + s.refundPaise, 0), keptOnCancelPaise: all.reduce((a, s) => a + (s.status === "CANCELLED" ? s.cancelFeePaise : 0), 0), unusedPaise: over.reduce((a, s) => a + s.items.reduce((x, i) => x + unusedOf(i).leftPaise, 0), 0), unused: [...unused.entries()].map(([label, quantity]) => ({ label, quantity })).sort((a, b) => b.quantity - a.quantity) };
      }).sort((a, b) => b.incomePaise - a.incomePaise) };
    });
  });
}
