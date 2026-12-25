import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { discountFields, lineKindSchema, paymentMethodSchema, taxCategorySchema } from "@hms/contracts";
import { checkRate, headOf } from "../tax";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { authorize, inScope, need } from "../authz";
import { createInvoice, feeTax, recordPayment } from "../billing";
import { today } from "../claims";
import { allocateReceipt, billToCompany, chargeDue, checkCompanyCash, companyOwes, companyShare, contractLines, issueStatement, lockAccount, statementCharges } from "../companies";
import { addCredit, cleanRef, rupees } from "../credits";
import { allowDiscount, belowList, usedOn } from "../discounts";
import { cell, CSV_BOM, toCsv } from "../exports";
import { featureGate } from "../gates";
import { once } from "../idempotency";
import { staff, staffGuard } from "../guards";
import { statementPdf, type StatementPaper } from "../payerPdf";
import { httpError, prefixOf } from "../util";
import { pageOf, pageParams, searchParam } from "../paging";

const idParam = z.object({ id: z.string().uuid() });
const DAY = 86_400_000;
const paise = z.number().int().min(0).max(1_000_000_000);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).transform((s) => new Date(`${s}T00:00:00Z`)).refine((d) => !isNaN(d.getTime()), "Enter a real date");
const text = (max: number) => z.string().trim().max(max);
const percent = z.number().int().min(0).max(100);
// Fifteen characters: state code, PAN, entity number, Z, check character. The format on the GST portal; whether the number is live is for the hospital to look up.
const gstin = z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "Check the GSTIN: it has 15 letters and digits");

const termsInput = z.object({
  gstin: gstin.nullable(), address: text(300).nullable(), contactName: text(100).nullable(), contractFrom: day.nullable(), contractTo: day.nullable(), creditLimitPaise: z.number().int().min(0).max(2_000_000_000).nullable(), companyPercent: percent,
  needsLetter: z.boolean(), coversDependants: z.boolean(), note: text(500).nullable(), creditDays: z.number().int().min(0).max(365), contactEmail: z.string().email().nullable(), contactPhone: text(20).nullable(), name: text(100).min(2), active: z.boolean(),
}).partial();
const rateInput = z.object({ feeItemId: z.string().uuid().optional(), lineKind: lineKindSchema.optional(), fixedPaise: paise.optional(), discountPercent: percent.optional() })
  .refine((r) => !!r.feeItemId !== !!r.lineKind, "Choose an item or a kind of charge, not both").refine((r) => (r.fixedPaise === undefined) !== (r.discountPercent === undefined), "Give a price or a discount, not both").refine((r) => r.fixedPaise === undefined || !!r.feeItemId, "A fixed price needs an item");
const memberInput = z.object({ employeeNo: text(40).min(1), fullName: text(120).min(2), relationship: z.enum(["SELF", "SPOUSE", "CHILD", "PARENT", "OTHER"]).default("SELF"), employeeId: z.string().uuid().optional(), patientId: z.string().uuid().nullable().optional(), entitlement: text(200).nullable().optional(), companyPercent: percent.nullable().optional(), validUntil: day.nullable().optional() });
const lines = z.array(z.object({ feeItemId: z.string().uuid().optional(), kind: lineKindSchema.default("SERVICE"), description: text(200).min(1), quantity: z.number().int().min(1).max(1000).default(1), unitPaise: paise.default(0), taxCategory: taxCategorySchema.optional(), gstPercent: z.number().int().min(0).max(40).optional() })).min(1).max(30);

/** Companies that pay for their people: contract, prices, employees, the company's part of each bill, statements and receipts. Part of the "insurance" feature. */
export default async function companyRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "insurance");
  const read = { preHandler: [gate, staffGuard("insurance:read")] };
  const write = { preHandler: [gate, staffGuard("insurance:write")] };
  const manage = { preHandler: [gate, staffGuard("insurance:manage")] };
  const bill = { preHandler: [gate, staffGuard("billing:write")] };
  const dup = (e: unknown, m: string): never => { if ((e as { code?: string }).code === "P2002") throw httpError(409, m); throw e; };
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId: string, meta: object = {}) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });
  const account = async (tx: TenantTx, id: string) => { const a = await tx.companyAccount.findUnique({ where: { id }, include: { payer: true } }); if (!a) throw httpError(404, "Company not found"); return a; };
  const contractState = (a: { contractFrom: Date | null; contractTo: Date | null; payer: { active: boolean } }) => (!a.payer.active ? "OFF" : a.contractFrom && today() < a.contractFrom ? "NOT_STARTED" : a.contractTo && today() > a.contractTo ? "ENDED" : a.contractTo && a.contractTo.getTime() - today().getTime() <= 30 * DAY ? "ENDING" : "RUNNING");

  /** What each company owes in these branches, by how far past the statement's due date it is. */
  const ageing = async (tx: TenantTx, req: FastifyRequest, accountId?: string) => {
    const rows = await tx.companyCharge.findMany({ where: { ...inScope(req), status: "OPEN", ...(accountId ? { accountId } : {}) }, select: { accountId: true, sharePaise: true, receivedPaise: true, writtenOffPaise: true, statementLines: { where: { live: true }, select: { statement: { select: { dueOn: true } } } } } });
    const by = new Map<string, { unbilledPaise: number; notDuePaise: number; d30: number; d60: number; older: number; totalPaise: number }>();
    for (const c of rows) {
      const due = chargeDue(c); if (due <= 0) continue;
      const e = by.get(c.accountId) ?? { unbilledPaise: 0, notDuePaise: 0, d30: 0, d60: 0, older: 0, totalPaise: 0 };
      const st = c.statementLines[0]?.statement, late = st ? Math.floor((today().getTime() - st.dueOn.getTime()) / DAY) : null;
      e[late === null ? "unbilledPaise" : late <= 0 ? "notDuePaise" : late <= 30 ? "d30" : late <= 60 ? "d60" : "older"] += due; e.totalPaise += due; by.set(c.accountId, e);
    }
    return by;
  };
  /** A returned cheque has nothing left to match. */
  const receiptView = <T extends { amountPaise: number; matchedPaise: number; tdsPaise: number; matchedTdsPaise: number; chequeStatus: string | null }>(r: T) => ({ ...r, unmatchedPaise: r.chequeStatus === "BOUNCED" ? 0 : r.amountPaise - r.matchedPaise, unmatchedTdsPaise: r.chequeStatus === "BOUNCED" ? 0 : r.tdsPaise - r.matchedTdsPaise });
  const none = { unbilledPaise: 0, notDuePaise: 0, d30: 0, d60: 0, older: 0, totalPaise: 0 };

  app.get("/companies", read, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const { patientId } = z.object({ patientId: z.string().uuid().optional() }).parse(req.query);
    const rows = await tx.companyAccount.findMany({ include: { payer: true, _count: { select: { members: { where: { active: true } } } }, members: { where: { patientId: patientId ?? "00000000-0000-0000-0000-000000000000", active: true } } }, orderBy: { payer: { name: "asc" } } });
    const age = await ageing(tx, req);
    return Promise.all(rows.map(async ({ tenantId: _t, _count, members, payer, ...a }) => ({ ...a, name: payer.name, creditDays: payer.creditDays, active: payer.active, state: contractState({ ...a, payer }), members: _count.members, owedPaise: await companyOwes(tx, a.id), ageing: age.get(a.id) ?? none, member: members[0] ?? null })));
  }));

  const memberRows = async (tx: TenantTx, where: object, page: { skip?: number; take: number }) =>
    (await tx.companyMember.findMany({ where, include: { patient: { select: { id: true, fullName: true, patientNo: true } } }, orderBy: [{ employeeNo: "asc" }, { employeeId: { sort: "asc", nulls: "first" } }, { fullName: "asc" }, { id: "asc" }], ...page })).map(({ tenantId: _x, ...m }) => m);
  const statementInclude = { lines: { where: { live: true }, include: { charge: { select: { sharePaise: true, receivedPaise: true, writtenOffPaise: true } } } } } as const;
  const statementRow = <T extends { tenantId: string; status: string; dueOn: Date; lines: { charge: Parameters<typeof chargeDue>[0] }[] }>({ tenantId: _x, lines: l, ...s }: T) =>
    ({ ...s, bills: l.length, duePaise: l.reduce((x, y) => x + chargeDue(y.charge), 0), overdue: s.status === "ISSUED" && s.dueOn < today() });
  const chargeInclude = { patient: { select: { id: true, fullName: true } }, member: { select: { employeeNo: true } }, invoice: { select: { id: true, invoiceNo: true, createdAt: true, totalPaise: true, status: true } }, statementLines: { where: { live: true }, include: { statement: { select: { id: true, statementNo: true } } } } } as const;
  const chargeRows = async (tx: TenantTx, where: object, take?: number) => (await tx.companyCharge.findMany({ where, include: chargeInclude, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take }))
    .map((c) => ({ id: c.id, patient: c.patient, employeeNo: c.member?.employeeNo ?? null, invoice: c.invoice, sharePaise: c.sharePaise, receivedPaise: c.receivedPaise, writtenOffPaise: c.writtenOffPaise, duePaise: chargeDue(c), letterNo: c.letterNo, overLimit: c.overLimit, overrideReason: c.overrideReason, statement: c.statementLines[0]?.statement ?? null }));
  /** The open charges that still have something to pay, newest first. */
  const openCharges = async (tx: TenantTx, req: FastifyRequest, accountId: string) =>
    (await tx.companyCharge.findMany({ where: { accountId, ...inScope(req), status: "OPEN" }, select: { id: true, sharePaise: true, receivedPaise: true, writtenOffPaise: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] })).filter((c) => chargeDue(c) > 0).map((c) => c.id);

  // `brief` leaves out the lists that grow, which the screen reads page by page below, and counts them instead.
  app.get("/companies/:id", read, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const { brief } = z.object({ brief: z.enum(["true"]).optional() }).parse(req.query);
    const { tenantId: _t, payer, ...a } = await account(tx, idParam.parse(req.params).id);
    const rates = await tx.companyRate.findMany({ where: { accountId: a.id }, include: { feeItem: { select: { id: true, name: true, pricePaise: true, kind: true } } }, orderBy: { createdAt: "asc" } });
    const head = {
      ...a, name: payer.name, active: payer.active, creditDays: payer.creditDays, contactEmail: payer.contactEmail, contactPhone: payer.contactPhone, state: contractState({ ...a, payer }),
      owedPaise: await companyOwes(tx, a.id), ageing: (await ageing(tx, req, a.id)).get(a.id) ?? none, rates: rates.map(({ tenantId: _x, ...r }) => r),
    };
    const theirs = { accountId: a.id, ...inScope(req) };
    if (brief) {
      const loose = await tx.companyReceipt.aggregate({ where: { ...theirs, OR: [{ chequeStatus: null }, { chequeStatus: { not: "BOUNCED" } }] }, _sum: { amountPaise: true, matchedPaise: true, tdsPaise: true, matchedTdsPaise: true } });
      return {
        ...head,
        loosePaise: (loose._sum.amountPaise ?? 0) - (loose._sum.matchedPaise ?? 0) + (loose._sum.tdsPaise ?? 0) - (loose._sum.matchedTdsPaise ?? 0),
        counts: { bills: (await openCharges(tx, req, a.id)).length, statements: await tx.companyStatement.count({ where: theirs }), receipts: await tx.companyReceipt.count({ where: theirs }), people: await tx.companyMember.count({ where: { accountId: a.id } }), employees: await tx.companyMember.count({ where: { accountId: a.id, relationship: "SELF" } }) },
      };
    }
    return {
      ...head,
      members: await memberRows(tx, { accountId: a.id }, { take: 2000 }),
      statements: (await tx.companyStatement.findMany({ where: theirs, include: statementInclude, orderBy: { issuedAt: "desc" }, take: 60 })).map(statementRow),
      receipts: (await tx.companyReceipt.findMany({ where: theirs, orderBy: [{ receivedOn: "desc" }, { createdAt: "desc" }], take: 60 })).map(({ tenantId: _x, ...r }) => receiptView(r)),
      charges: await chargeRows(tx, { ...theirs, status: "OPEN" }, 300),
    };
  }));

  // `for` a patient: the people a bill of theirs can go on, which is those covered and either not yet linked to a patient or linked to this one.
  app.get("/companies/:id/members", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const q = z.object({ q: searchParam, for: z.string().uuid().optional(), relationship: z.enum(["SELF"]).optional(), ...pageParams }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      await account(tx, id);
      const has = (s: string) => ({ contains: s, mode: "insensitive" as const });
      const where = { accountId: id, ...(q.relationship ? { relationship: q.relationship } : {}), AND: [
        ...(q.for ? [{ active: true }, { OR: [{ patientId: null }, { patientId: q.for }] }] : []),
        ...(q.q ? [{ OR: [{ fullName: has(q.q) }, { employeeNo: has(q.q) }] }] : []),
      ] };
      if (!q.page) return memberRows(tx, where, { take: 2000 });
      return { rows: await memberRows(tx, where, pageOf(q)), total: await tx.companyMember.count({ where }) };
    });
  });

  app.get("/companies/:id/charges", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const q = z.object(pageParams).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      await account(tx, id);
      const ids = await openCharges(tx, req, id);
      if (!q.page) return chargeRows(tx, { id: { in: ids } });
      const { skip, take } = pageOf(q);
      return { rows: await chargeRows(tx, { id: { in: ids.slice(skip, skip + take) } }), total: ids.length };
    });
  });

  // `open`: only those the company still owes something on, for choosing what a payment is for.
  app.get("/companies/:id/statements", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const q = z.object({ open: z.enum(["true"]).optional(), ...pageParams }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      await account(tx, id);
      const where = { accountId: id, ...inScope(req), ...(q.open ? { status: "ISSUED" } : {}) }, orderBy = [{ issuedAt: "desc" as const }, { id: "desc" as const }];
      if (q.open) {
        const open = (await tx.companyStatement.findMany({ where, include: statementInclude, orderBy })).map(statementRow).filter((s) => s.duePaise > 0);
        if (!q.page) return open;
        const { skip, take } = pageOf(q);
        return { rows: open.slice(skip, skip + take), total: open.length };
      }
      const rows = (await tx.companyStatement.findMany({ where, include: statementInclude, orderBy, ...(q.page ? pageOf(q) : { skip: 0, take: 60 }) })).map(statementRow);
      return q.page ? { rows, total: await tx.companyStatement.count({ where }) } : rows;
    });
  });

  // What a statement for these days would hold, in the branch being worked in, before it is made.
  app.get("/companies/:id/statement-preview", read, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      await account(tx, id); // before the dates are read: a stranger is told "not found", whatever they sent
      const i = z.object({ from: day, to: day }).parse(req.query);
      const charges = await statementCharges(tx, { accountId: id, branchId: req.access!.branchId, ...i });
      return { bills: charges.length, duePaise: charges.reduce((a, c) => a + chargeDue(c), 0) };
    });
  });

  app.get("/companies/:id/receipts", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const q = z.object(pageParams).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      await account(tx, id);
      const where = { accountId: id, ...inScope(req) };
      const rows = (await tx.companyReceipt.findMany({ where, orderBy: [{ receivedOn: "desc" }, { createdAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 60 }) })).map(({ tenantId: _x, ...r }) => receiptView(r));
      return q.page ? { rows, total: await tx.companyReceipt.count({ where }) } : rows;
    });
  });

  // A company is a payer first: adding one here, or in the payer list, makes the same account.
  app.post("/companies", { ...manage, config: { care: "normal" } }, async (req, reply) => {
    const { name, creditDays, contactEmail, contactPhone, active: _a, ...terms } = termsInput.extend({ name: text(100).min(2) }).parse(req.body);
    const tenantId = staff(req).tid;
    if (terms.contractFrom && terms.contractTo && terms.contractTo < terms.contractFrom) throw httpError(400, "The contract ends before it starts");
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const p = await tx.payer.create({ data: { tenantId, name, kind: "CORPORATE", creditDays: creditDays ?? 30, contactEmail, contactPhone } }).catch((e) => dup(e, "A payer with that name already exists"));
      const a = await tx.companyAccount.create({ data: { tenantId, payerId: p.id, createdBy: staff(req).sub, ...terms } });
      await audit(tx, req, "company.create", "company", a.id, { name });
      return { ...a, name: p.name };
    }));
  });
  app.patch("/companies/:id", { ...manage, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { name, creditDays, contactEmail, contactPhone, active, ...terms } = termsInput.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const a = await account(tx, id), m = { ...a, ...terms };
      if (m.contractFrom && m.contractTo && m.contractTo < m.contractFrom) throw httpError(400, "The contract ends before it starts");
      await tx.payer.update({ where: { id: a.payerId }, data: { name, creditDays, contactEmail, contactPhone, active } }).catch((e) => dup(e, "A payer with that name already exists"));
      const after = await tx.companyAccount.update({ where: { id }, data: terms });
      await audit(tx, req, "company.update", "company", id, { before: Object.fromEntries(Object.keys(terms).map((k) => [k, (a as Record<string, unknown>)[k] ?? null])), after: terms });
      return after;
    });
  });
  // Replaces the whole list of agreed prices. Bills already raised keep the price they were raised at.
  app.put("/companies/:id/rates", { ...manage, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { rates } = z.object({ rates: z.array(rateInput).max(500) }).parse(req.body);
    if (new Set(rates.map((r) => r.feeItemId ?? r.lineKind)).size !== rates.length) throw httpError(400, "The same item is on the list twice");
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      await lockAccount(tx, id);
      const items = rates.flatMap((r) => (r.feeItemId ? [r.feeItemId] : []));
      if ((await tx.feeItem.count({ where: { id: { in: items } } })) !== items.length) throw httpError(404, "An item is no longer on the price list");
      const before = await tx.companyRate.findMany({ where: { accountId: id }, select: { feeItemId: true, lineKind: true, fixedPaise: true, discountPercent: true } });
      await tx.companyRate.deleteMany({ where: { accountId: id } });
      await tx.companyRate.createMany({ data: rates.map((r) => ({ tenantId, accountId: id, createdBy: staff(req).sub, ...r })) });
      await audit(tx, req, "company.rates", "company", id, { before, after: rates });
      return { saved: rates.length };
    });
  });

  // ── employees and dependants ──
  const memberCheck = async (tx: TenantTx, accountId: string, i: { relationship: string; employeeId?: string | null; patientId?: string | null }) => {
    if ((i.relationship === "SELF") === !!i.employeeId) throw httpError(400, i.employeeId ? "A dependant needs a relationship to the employee" : "Choose whose dependant this is");
    const e = i.employeeId ? await tx.companyMember.findFirst({ where: { id: i.employeeId, accountId, relationship: "SELF" } }) : null;
    if (i.employeeId && !e) throw httpError(404, "Employee not found");
    if (i.patientId && !(await tx.patient.findUnique({ where: { id: i.patientId } }))) throw httpError(404, "Patient not found");
    return e;
  };
  app.post("/companies/:id/members", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { members } = z.object({ members: z.array(memberInput).min(1).max(1000) }).parse(req.body);
    const tenantId = staff(req).tid;
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      await account(tx, id);
      const out = [];
      for (const m of members) {
        const e = await memberCheck(tx, id, m);
        out.push(await tx.companyMember.create({ data: { tenantId, accountId: id, ...m, employeeNo: e?.employeeNo ?? m.employeeNo } }).catch((x) => dup(x, `${m.fullName} (${m.employeeNo}) is already on the list`)));
      }
      await audit(tx, req, "company.members", "company", id, { added: out.length });
      return out;
    }));
  });
  app.patch("/companies/:id/members/:memberId", { ...write, config: { care: "continue" } }, async (req) => {
    const p = z.object({ id: z.string().uuid(), memberId: z.string().uuid() }).parse(req.params);
    const i = memberInput.pick({ fullName: true, entitlement: true, companyPercent: true, validUntil: true, patientId: true }).partial().extend({ active: z.boolean().optional() }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const m = await tx.companyMember.findFirst({ where: { id: p.memberId, accountId: p.id } });
      if (!m) throw httpError(404, "Not on this company's list");
      if (i.patientId && !(await tx.patient.findUnique({ where: { id: i.patientId } }))) throw httpError(404, "Patient not found");
      await audit(tx, req, "company.member", "company", p.id, { member: m.fullName, changed: i });
      return tx.companyMember.update({ where: { id: m.id }, data: i }).catch((e) => dup(e, "Someone with that name and number is already on the list"));
    });
  });

  // ── billing ──
  // Prices agreed with this company, before the bill is raised. Changes nothing, so it is a POST only because of the lines it carries.
  app.post("/companies/:id/quote", { ...bill, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ lines }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => { await account(tx, id); const l = await contractLines(tx, id, i.lines); return { lines: l, totalPaise: l.reduce((a, x) => a + x.quantity * x.unitPaise, 0) }; });
  });
  // One bill at the company's prices, split between the company and the patient, in one step.
  app.post("/companies/:id/bills", { ...bill, config: { care: "normal" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ patientId: z.string().uuid(), lines, note: text(300).optional(), customerAddress: text(300).optional(), customerState: z.string().regex(/^\d{2}$/).optional(), payment: z.object({ method: paymentMethodSchema, amountPaise: paise.min(1).optional(), reference: text(80).optional() }).optional(), ...discountFields, ...companyShare }).parse(req.body);
    const tenantId = staff(req).tid, prefix = await prefixOf(db, tenantId);
    return once(db, req, reply, 201, async (tx) => {
      if (!(await tx.patient.findUnique({ where: { id: i.patientId } }))) throw httpError(404, "Patient not found");
      const a = await account(tx, id), priced = await contractLines(tx, id, i.lines), fees = await tx.feeItem.findMany({ where: { id: { in: i.lines.flatMap((l) => l.feeItemId ?? []) } } });
      // An agreed price is a contract, not a discount. A line without one follows the hospital's own price list, and the same limits hold for it as on any bill.
      const typed = priced.filter((l) => !l.agreed), off = await belowList(tx, typed);
      const allowed = await allowDiscount(req, tx, { context: "BILL", permission: "billing:write", subtotalPaise: priced.reduce((s, l) => s + l.quantity * l.unitPaise, 0), discountPaise: 0, ...off, reason: i.discountReason, approvalId: i.discountApprovalId, patientId: i.patientId });
      const typedTax = await Promise.all(i.lines.map((l) => (l.feeItemId ? {} : checkRate(tx, l.kind === "MEDICINE" ? "GOODS_RATE" : "SERVICE_RATE", { taxCategory: l.taxCategory, gstPercent: l.gstPercent }))));
      const inv = await createInvoice(tx, { tenantId, tenantPrefix: prefix, branch: { id: req.access!.branchId, code: req.access!.branchCode }, patientId: i.patientId, source: "MANUAL", createdBy: staff(req).sub, customerAddress: i.customerAddress, customerState: i.customerState, note: [i.note, priced.some((l) => l.agreed) ? `Prices agreed with ${a.payer.name}` : ""].filter(Boolean).join(". ") || undefined, lines: priced.map((l, n) => ({ kind: l.kind, description: l.description, quantity: l.quantity, unitPaise: l.unitPaise, ...typedTax[n], ...feeTax(fees.find((f) => f.id === i.lines[n]!.feeItemId)) })) });
      await usedOn(tx, allowed, inv.id);
      if (off.underPricePaise > 0 || off.freeLine) await audit(tx, req, "invoice.below_list", "invoice", inv.id, { ...off, reason: allowed.reason, approvedBy: allowed.approvedBy ?? null });
      const charge = await billToCompany(tx, req, { accountId: id, invoiceId: inv.id, ...i });
      const patientPart = inv.totalPaise - charge.sharePaise, pay = i.payment ? i.payment.amountPaise ?? patientPart : 0;
      if (pay > patientPart) throw httpError(400, `The patient's part is ${rupees(patientPart)}`);
      if (pay > 0) await recordPayment(tx, tenantId, inv.id, { method: i.payment!.method, amountPaise: pay, reference: i.payment!.reference, receivedBy: staff(req).sub });
      return { invoiceId: inv.id, invoiceNo: inv.invoiceNo, totalPaise: inv.totalPaise, companyPaise: charge.sharePaise, patientPaise: patientPart, chargeId: charge.id, taxWarnings: inv.taxWarnings };
    });
  });
  // A bill that already exists (a discharge bill, a pharmacy bill): the company takes its part of what is still open. Its prices do not change.
  app.post("/invoices/:id/company", { ...bill, config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ accountId: z.string().uuid(), ...companyShare }).parse(req.body);
    return once(db, req, reply, 201, (tx) => billToCompany(tx, req, { invoiceId: id, ...i }));
  });

  /** One company share, locked with its account, in the caller's branches. */
  const lockCharge = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const found = await tx.companyCharge.findFirst({ where: { id, ...inScope(req) }, select: { accountId: true } });
    if (!found) throw httpError(404, "Not found");
    const a = await lockAccount(tx, found.accountId);
    const c = await tx.companyCharge.findUniqueOrThrow({ where: { id }, include: { statementLines: { where: { live: true }, include: { statement: { select: { statementNo: true } } } } } });
    if (c.status !== "OPEN") throw httpError(409, "This bill is no longer on the company's account");
    return { a, c };
  };
  // Back to the patient, before anything was received and before it went out on a statement.
  app.post("/companies/charges/:id/cancel", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { reason } = z.object({ reason: text(200).min(3, "Say why") }).parse(req.body);
    return once(db, req, reply, 200, async (tx) => {
      const { c } = await lockCharge(tx, req, id);
      if (c.statementLines[0]) throw httpError(409, `This bill is on statement ${c.statementLines[0].statement.statementNo}. Cancel the statement first`);
      if (c.receivedPaise > 0 || c.writtenOffPaise > 0) throw httpError(409, "The company has already paid part of this. Move only the rest to the patient");
      await audit(tx, req, "company.charge_cancel", "invoice", c.invoiceId, { reason, sharePaise: c.sharePaise });
      return tx.companyCharge.update({ where: { id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledBy: staff(req).sub, cancelReason: reason } });
    });
  });
  // What the company refuses to pay: the patient pays it, or the hospital writes it off.
  app.post("/companies/charges/:id/short", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ bearer: z.enum(["PATIENT", "WRITE_OFF"]), amountPaise: paise.min(1), reason: text(200).min(3, "Say why") }).parse(req.body);
    if (i.bearer === "WRITE_OFF") await need(req, "insurance:writeoff", { amountPaise: i.amountPaise });
    return once(db, req, reply, 200, async (tx) => {
      const { a, c } = await lockCharge(tx, req, id);
      if (i.amountPaise > chargeDue(c)) throw httpError(409, `Only ${rupees(chargeDue(c))} is still open with ${a.payer.name}`);
      if (i.bearer === "WRITE_OFF") await addCredit(tx, { tenantId: staff(req).tid, invoiceId: c.invoiceId, kind: "WRITE_OFF", amountPaise: i.amountPaise, reason: i.reason, reference: a.payer.name, by: staff(req).sub });
      await audit(tx, req, i.bearer === "WRITE_OFF" ? "company.write_off" : "company.to_patient", "invoice", c.invoiceId, { company: a.payer.name, amountPaise: i.amountPaise, reason: i.reason });
      return tx.companyCharge.update({ where: { id }, data: i.bearer === "WRITE_OFF" ? { writtenOffPaise: c.writtenOffPaise + i.amountPaise } : { sharePaise: c.sharePaise - i.amountPaise } });
    });
  });

  // ── statements ──
  app.post("/companies/:id/statements", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ from: day, to: day }).parse(req.body);
    if (i.to < i.from) throw httpError(400, "The last day is before the first");
    if (i.to > today()) throw httpError(400, "The period cannot end in the future");
    const tenantId = staff(req).tid;
    return once(db, req, reply, 201, async (tx) => {
      const s = await issueStatement(tx, { tenantId, branchId: req.access!.branchId, accountId: id, ...i, by: staff(req).sub }).catch((e) => dup(e, "One of these bills has just gone out on another statement"));
      await audit(tx, req, "company.statement", "company_statement", s.id, { statementNo: s.statementNo, totalPaise: s.totalPaise });
      return s;
    });
  });
  const statement = async (req: FastifyRequest, id: string): Promise<StatementPaper & { id: string; accountId: string; branch: { id: string; name: string; address: string | null; phone: string | null }; lines: (StatementPaper["lines"][number] & { chargeId: string; invoiceId: string })[] }> =>
    withTenant(db, staff(req).tid, async (tx) => {
      const s = await tx.companyStatement.findFirst({ where: { id, ...inScope(req) }, include: { branch: { select: { id: true, name: true, address: true, phone: true } }, account: { include: { payer: true } }, lines: { include: { charge: { include: { invoice: { select: { invoiceNo: true, createdAt: true, totalPaise: true } }, patient: { select: { fullName: true } }, member: { select: { employeeNo: true } }, allocations: { where: { receipt: { OR: [{ chequeStatus: null }, { chequeStatus: { not: "BOUNCED" } }] } }, include: { receipt: true } } } } } } } });
      if (!s) throw httpError(404, "Statement not found");
      const rows = s.lines.sort((x, y) => x.charge.invoice.createdAt.getTime() - y.charge.invoice.createdAt.getTime());
      const receipts = new Map<string, StatementPaper["receipts"][number]>();
      for (const l of rows) for (const al of l.charge.allocations) { if (al.createdAt < s.issuedAt) continue; const e = receipts.get(al.receiptId) ?? { reference: al.receipt.reference, receivedOn: al.receipt.receivedOn, amountPaise: 0, tdsPaise: 0 }; e.amountPaise += al.amountPaise; e.tdsPaise += al.tdsPaise; receipts.set(al.receiptId, e); }
      return {
        id: s.id, accountId: s.accountId, branch: s.branch, statementNo: s.statementNo, fromDate: s.fromDate, toDate: s.toDate, issuedAt: s.issuedAt, dueOn: s.dueOn, status: s.status, totalPaise: s.totalPaise, duePaise: s.status === "CANCELLED" ? 0 : rows.reduce((a, l) => a + Math.min(l.amountPaise, chargeDue(l.charge)), 0),
        company: { name: s.account.payer.name, address: s.account.address, gstin: s.account.gstin, contactName: s.account.contactName },
        lines: rows.map((l) => ({ chargeId: l.chargeId, invoiceId: l.charge.invoiceId, invoiceNo: l.charge.invoice.invoiceNo, date: l.charge.invoice.createdAt, patient: l.charge.patient.fullName, employeeNo: l.charge.member?.employeeNo ?? null, letterNo: l.charge.letterNo, billPaise: l.charge.invoice.totalPaise, amountPaise: l.amountPaise, duePaise: Math.min(l.amountPaise, chargeDue(l.charge)) })),
        receipts: [...receipts.values()],
      };
    });
  app.get("/companies/statements/:id", read, async (req) => statement(req, idParam.parse(req.params).id));
  app.get("/companies/statements/:id/pdf", read, async (req, reply: FastifyReply) => {
    const s = await statement(req, idParam.parse(req.params).id);
    const bytes = await statementPdf(s, await withTenant(db, staff(req).tid, (tx) => headOf(tx, staff(req).tid, s.branch.id)));
    return reply.header("content-type", "application/pdf").header("cache-control", "private, no-store").header("content-disposition", `inline; filename="${s.statementNo}.pdf"`).send(bytes);
  });
  app.get("/companies/statements/:id/csv", read, async (req, reply: FastifyReply) => {
    const s = await statement(req, idParam.parse(req.params).id), rs = (n: number) => (n / 100).toFixed(2);
    const csv = toCsv(["Bill date", "Bill no", "Patient", "Employee no", "Letter no", "Bill total (Rs)", "Company share (Rs)", "Still due (Rs)"], s.lines.map((l) => [new Date(l.date.getTime() + 19_800_000).toISOString().slice(0, 10), l.invoiceNo, l.patient, l.employeeNo ?? "", l.letterNo ?? "", rs(l.billPaise), rs(l.amountPaise), rs(l.duePaise)]));
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${s.statementNo}.csv"`).send(csv);
  });
  app.post("/companies/statements/:id/cancel", { ...manage, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { reason } = z.object({ reason: text(200).min(3, "Say why") }).parse(req.body);
    return once(db, req, reply, 200, async (tx) => {
      const s = await tx.companyStatement.findFirst({ where: { id, ...inScope(req) } });
      if (!s) throw httpError(404, "Statement not found");
      await lockAccount(tx, s.accountId);
      const lines = await tx.companyStatementLine.findMany({ where: { statementId: id, live: true }, include: { charge: { include: { allocations: { where: { createdAt: { gte: s.issuedAt } }, take: 1 } } } } });
      if (!lines.length) throw httpError(409, "This statement is already cancelled");
      if (lines.some((l) => l.charge.allocations.length)) throw httpError(409, "Money has been received against this statement, so it cannot be cancelled");
      await tx.companyStatementLine.updateMany({ where: { statementId: id }, data: { live: false } });
      await audit(tx, req, "company.statement_cancel", "company_statement", id, { reason });
      return tx.companyStatement.update({ where: { id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledBy: staff(req).sub, cancelReason: reason } });
    });
  });

  // ── receipts ──
  app.post("/companies/:id/receipts", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ method: z.enum(["BANK_TRANSFER", "CHEQUE", "UPI", "CARD", "CASH"]), reference: text(60).min(3, "Enter the UTR or cheque number"), receivedOn: day, amountPaise: paise, tdsPaise: paise.default(0), note: text(300).optional(), statementId: z.string().uuid().optional() }).parse(req.body);
    if (i.amountPaise + i.tdsPaise <= 0) throw httpError(400, "Enter the amount received");
    if (i.receivedOn > today()) throw httpError(400, "The payment cannot be in the future");
    authorize(req, "insurance:write", { amountPaise: i.amountPaise });
    const tenantId = staff(req).tid, reference = cleanRef(i.reference), by = staff(req).sub;
    return once(db, req, reply, (r: { duplicate: boolean }) => (r.duplicate ? 200 : 201), async (tx) => {
      await lockAccount(tx, id);
      const before = await tx.companyReceipt.findUnique({ where: { tenantId_accountId_reference: { tenantId, accountId: id, reference } } });
      if (before) {
        if (before.amountPaise === i.amountPaise && before.tdsPaise === i.tdsPaise && req.access!.branchIds.includes(before.branchId)) return { ...receiptView(before), duplicate: true };
        throw httpError(409, `${reference} is already recorded for ${rupees(before.amountPaise)}`);
      }
      if (i.method === "CASH") await checkCompanyCash(tx, { tenantId, accountId: id, amountPaise: i.amountPaise });
      const { statementId, ...row } = i;
      const r = await tx.companyReceipt.create({ data: { tenantId, branchId: req.access!.branchId, accountId: id, createdBy: by, ...row, reference, chequeStatus: i.method === "CHEQUE" ? "PENDING" : undefined } });
      const after = await allocateReceipt(tx, { tenantId, receiptId: r.id, statementId, branchIds: [req.access!.branchId], by });
      // Cash is counted in the drawer on the day it comes, so none of it may wait outside the bills.
      if (i.method === "CASH" && after.matchedPaise < after.amountPaise) throw httpError(409, `Only ${rupees(after.matchedPaise)} is owed here now. Take that much in cash, and the rest by bank transfer or cheque`);
      await audit(tx, req, "company.receipt", "company_receipt", r.id, { reference, amountPaise: i.amountPaise, tdsPaise: i.tdsPaise });
      return { ...receiptView(after), duplicate: false };
    });
  });
  // Money that was more than what was owed at the time, put against bills raised since.
  app.post("/companies/receipts/:id/match", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    return once(db, req, reply, 200, async (tx) => { const r = await allocateReceipt(tx, { tenantId: staff(req).tid, receiptId: id, branchIds: req.access!.branchIds, by: staff(req).sub }); return receiptView(r); });
  });

  app.get("/companies/ageing.csv", read, async (req, reply: FastifyReply) => {
    const { rows, age } = await withTenant(db, staff(req).tid, async (tx) => ({ rows: await tx.companyAccount.findMany({ include: { payer: true }, orderBy: { payer: { name: "asc" } } }), age: await ageing(tx, req) }));
    const rs = (n: number) => (n / 100).toFixed(2), H = ["Company", "Credit days", "Not on a statement (Rs)", "Not yet due (Rs)", "1-30 days late (Rs)", "31-60 days late (Rs)", "Over 60 days late (Rs)", "Total owed (Rs)"];
    const body = rows.map((a) => { const g = age.get(a.id) ?? none; return [a.payer.name, a.payer.creditDays, rs(g.unbilledPaise), rs(g.notDuePaise), rs(g.d30), rs(g.d60), rs(g.older), rs(g.totalPaise)].map(cell).join(","); });
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="company-ageing.csv"`).send(`${CSV_BOM}${[H.join(","), ...body].join("\r\n")}\r\n`);
  });
}
