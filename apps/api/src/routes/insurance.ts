import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { Prisma, withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { authorize, hasPermission, inScope, need } from "../authz";
import {
  ACTIONS, DONE, addDeductions, checkPolicy, checklistOf, contestable, dayOf, decideDeduction, estimate, lockClaim, missingPapers, MOVES, nextActions, nextClaimNo, policyRoom, policyState, receivable, recoverDeductions,
  settleClaim, stageOf, stillDue, today, undecided, words, type ChecklistItem, type ClaimStatus, type Stage,
} from "../claims";
import { cleanRef, CLAIM_OVER, lockInvoice, rupees } from "../credits";
import { featureGate } from "../gates";
import { once } from "../idempotency";
import { staff, staffGuard } from "../guards";
import { claimPdf } from "../payerPdf";
import { headOf } from "../tax";
import { beneficiaryId } from "@hms/contracts";
import { schemeRoom } from "../schemes";
import { seal } from "../sealed";
import type { FileStore } from "../storage";
import { httpError } from "../util";
import schemeRoutes from "./schemes";
import { pageOf, pageParams } from "../paging";

const idParam = z.object({ id: z.string().uuid() });
const DAY = 86_400_000;
const paise = z.number().int().min(0).max(1_000_000_000);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).transform((s) => new Date(`${s}T00:00:00Z`)).refine((d) => !isNaN(d.getTime()), "Enter a real date");
const text = (max: number) => z.string().trim().max(max);
const reference = text(60).min(3, "Enter the UTR, cheque or advice number");
const hours = z.number().int().min(0).max(720), submitDays = z.number().int().min(0).max(365);
const reasons = z.array(z.object({ amountPaise: paise.min(1), reason: text(200).min(3) })).max(20);

const payerInput = z.object({ name: text(100).min(2), kind: z.enum(["INSURER", "TPA", "GOVERNMENT", "CORPORATE"]), contactEmail: z.string().email().optional(), contactPhone: text(20).optional(), creditDays: z.number().int().min(0).max(365).default(30), preauthHours: hours.optional(), submitDays: submitDays.optional(), queryDays: z.number().int().min(0).max(90).optional() });
const checklistInput = z.array(z.object({ key: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(), label: text(100).min(2), stage: z.enum(["PREAUTH", "CLAIM"]), required: z.boolean().default(true) })).max(40);
const policyFields = {
  policyNo: text(60).min(2), memberId: text(60).optional(), insurerName: text(100).optional(), holderName: text(120).optional(), relationship: z.enum(["SELF", "SPOUSE", "CHILD", "PARENT", "OTHER"]).optional(),
  validFrom: day.optional(), validUntil: day.optional(), sumInsuredPaise: z.number().int().min(0).max(2_000_000_000).optional(), floater: z.boolean().optional(), roomRentLimitPaise: paise.optional(),
  copayPercent: z.number().int().min(0).max(100).optional(), deductiblePaise: paise.optional(), subLimits: z.array(z.object({ label: text(80).min(2), amountPaise: paise })).max(30).optional(), waitingNote: text(500).optional(), cardDocumentId: z.string().uuid().optional(),
};
const policyInput = z.object({ payerId: z.string().uuid(), ...policyFields });
const policyPatch = z.object(Object.fromEntries(Object.entries(policyFields).map(([k, v]) => [k, k === "policyNo" || k === "floater" || k === "subLimits" ? v : v.nullable()])) as unknown as typeof policyFields).partial().extend({ active: z.boolean().optional() });
const claimInput = z.object({
  patientId: z.string().uuid(), payerId: z.string().uuid(), policyId: z.string({ error: "Choose the policy this claim is on" }).uuid(), admissionId: z.string().uuid().optional(), invoiceId: z.string().uuid().optional(), kind: z.enum(["CASHLESS", "REIMBURSEMENT"]),
  payTo: z.enum(["HOSPITAL", "PATIENT"]).optional(), serviceDate: day.optional(), diagnosis: text(300).optional(), preauthRequestedPaise: paise.default(0), packageCode: text(40).optional(), notes: text(500).optional(), overrideReason: text(300).optional(),
});
const actInput = z.object({
  action: z.enum(ACTIONS), amountPaise: paise.optional(), tdsPaise: paise.default(0), note: text(500).optional(), reference: reference.optional(), receivedOn: day.optional(), invoiceId: z.string().uuid().optional(), claimedPaise: paise.min(1).optional(),
  preauthNo: text(60).optional(), payerClaimNo: text(60).optional(), reasons: reasons.optional(), dueOn: day.optional(), assignTo: z.string().uuid().optional(), documentIds: z.array(z.string().uuid()).max(20).default([]), closeShort: z.boolean().optional(), overrideReason: text(300).optional(), missingReason: text(300).optional(),
});
const remittanceLines = z.array(z.object({ claimId: z.string().uuid(), amountPaise: paise, tdsPaise: paise.default(0), final: z.boolean().default(false), reason: text(200).optional() })).max(200);

/** Claims against insurers and TPAs, from the policy to the money arriving. Gated as the "insurance" feature. */
export default async function insuranceRoutes(app: FastifyInstance, { db, store, secret }: { db: PrismaClient; store: FileStore; secret: string }) {
  const gate = featureGate(db, "insurance");
  const read = { preHandler: [gate, staffGuard("insurance:read")] };
  const write = { preHandler: [gate, staffGuard("insurance:write")] };
  const manage = { preHandler: [gate, staffGuard("insurance:manage")] };
  const dup = (e: unknown, m: string): never => { if ((e as { code?: string }).code === "P2002") throw httpError(409, m); throw e; };
  const names = async (ids: (string | null | undefined)[]) => { const m = new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } })).map((x) => [x.id, x.fullName])); return (id: string | null | undefined) => (id ? m.get(id) ?? null : null); };
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId: string, meta: object = {}) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });

  // ── payers ──
  app.get("/insurance/payers", { ...read, config: { care: "commercial" } }, async (req) => withTenant(db, staff(req).tid, (tx) => tx.payer.findMany({ orderBy: { name: "asc" } })));
  app.post("/insurance/payers", { ...manage, config: { care: "normal" } }, async (req, reply) => {
    const i = payerInput.parse(req.body);
    const tenantId = staff(req).tid;
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const p = await tx.payer.create({ data: { tenantId, ...i } }).catch((e) => dup(e, "A payer with that name already exists"));
      if (i.kind === "CORPORATE") await tx.companyAccount.create({ data: { tenantId, payerId: p.id, createdBy: staff(req).sub } });
      await audit(tx, req, "payer.create", "payer", p.id, { name: p.name, kind: p.kind });
      return p;
    }));
  });
  app.patch("/insurance/payers/:id", { ...manage, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ name: text(100).min(2).optional(), creditDays: z.number().int().min(0).max(365).optional(), preauthHours: hours.nullable().optional(), submitDays: submitDays.nullable().optional(), queryDays: z.number().int().min(0).max(90).nullable().optional(), active: z.boolean().optional(), contactEmail: z.string().email().nullable().optional(), contactPhone: text(20).nullable().optional(), checklist: checklistInput.optional() }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const p = await tx.payer.findUnique({ where: { id } });
      if (!p) throw httpError(404, "Payer not found");
      // A line keeps its key when it is reworded, so papers already ticked off stay ticked off.
      const used = new Set<string>();
      const checklist = i.checklist?.map((c): ChecklistItem => {
        const base = c.key ?? (c.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 34) || "paper");
        let key = base; for (let n = 2; used.has(key); n++) key = `${base}-${n}`;
        used.add(key);
        return { key, label: c.label, stage: c.stage, required: c.required };
      });
      const after = await tx.payer.update({ where: { id }, data: { ...i, checklist: checklist as never } }).catch((e) => dup(e, "A payer with that name already exists"));
      await audit(tx, req, "payer.update", "payer", id, { changed: Object.keys(i) });
      return after;
    });
  });

  // ── a patient's policies ──
  const ownCard = async (tx: TenantTx, patientId: string, documentId?: string | null) => { if (documentId && !(await tx.patientDocument.findFirst({ where: { id: documentId, patientId, removedAt: null } }))) throw httpError(404, "That scan is not in this patient's documents"); };
  const shown = <T extends { beneficiarySealed: string | null }>({ beneficiarySealed: _b, ...p }: T) => p;
  /** The number of a beneficiary of a government scheme is an identity number: kept sealed, and only its end is shown. What comes back unchanged from a screen ("••••1234") is left alone. */
  const sealedMember = (kind: string, memberId: string | null | undefined): { memberId?: string | null; beneficiarySealed?: string | null } => {
    if (kind !== "GOVERNMENT") return { memberId };
    if (memberId === undefined || memberId?.startsWith("••••")) return {};
    if (!memberId) return { memberId: null, beneficiarySealed: null };
    const id = beneficiaryId.parse(memberId);
    return { memberId: `••••${id.slice(-4)}`, beneficiarySealed: seal(secret, "scheme-beneficiary", id) };
  };
  const policyInclude = { payer: { select: { id: true, name: true, kind: true, active: true } }, cardDocument: { select: { id: true, title: true, removedAt: true } }, checks: { orderBy: { createdAt: "desc" as const }, take: 5 } };

  app.get("/patients/:id/policies", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const rows = await withTenant(db, staff(req).tid, async (tx) => {
      const ps = await tx.patientPolicy.findMany({ where: { patientId: id }, include: policyInclude, orderBy: [{ active: "desc" }, { createdAt: "desc" }] });
      return Promise.all(ps.map(async (p) => ({ ...shown(p), state: policyState(p, today()), room: await policyRoom(tx, p) })));
    });
    const who = await names(rows.flatMap((r) => r.checks.map((c) => c.byId)));
    return rows.map((r) => ({ ...r, cardDocument: r.cardDocument && !r.cardDocument.removedAt ? r.cardDocument : null, checks: r.checks.map((c) => ({ ...c, by: who(c.byId) })) }));
  });
  app.post("/patients/:id/policies", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = policyInput.parse(req.body);
    const tenantId = staff(req).tid;
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      if (!(await tx.patient.findUnique({ where: { id } }))) throw httpError(404, "Patient not found");
      const payer = await tx.payer.findFirst({ where: { id: i.payerId, active: true } });
      if (!payer) throw httpError(404, "Payer not found");
      if (payer.kind === "CORPORATE") throw httpError(400, "A company's staff are added on the company's page, not as a policy");
      if (i.validFrom && i.validUntil && i.validUntil < i.validFrom) throw httpError(400, "The policy ends before it starts");
      await ownCard(tx, id, i.cardDocumentId);
      const { memberId, ...rest } = i;
      const p = await tx.patientPolicy.create({ data: { tenantId, patientId: id, ...rest, ...sealedMember(payer.kind, memberId), subLimits: i.subLimits as never } }).catch((e) => dup(e, "This policy is already on file"));
      await audit(tx, req, "policy.create", "policy", p.id, { patientId: id, policyNo: p.policyNo });
      return shown(p);
    }));
  });
  app.patch("/insurance/policies/:id", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = policyPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const p = await tx.patientPolicy.findUnique({ where: { id }, include: { payer: { select: { kind: true } } } });
      if (!p) throw httpError(404, "Policy not found");
      const { memberId, ...rest } = i, member = sealedMember(p.payer.kind, memberId);
      const m = { ...p, ...rest };
      if (m.validFrom && m.validUntil && m.validUntil < m.validFrom) throw httpError(400, "The policy ends before it starts");
      await ownCard(tx, p.patientId, i.cardDocumentId);
      const after = await tx.patientPolicy.update({ where: { id }, data: { ...rest, ...member, subLimits: i.subLimits as never } }).catch((e) => dup(e, "This policy is already on file"));
      await audit(tx, req, "policy.update", "policy", id, { before: Object.fromEntries(Object.keys(i).map((k) => [k, (p as Record<string, unknown>)[k] ?? null])), after: { ...rest, ...("memberId" in member ? { memberId: member.memberId } : {}) } });
      return shown(after);
    });
  });
  // What the desk found out by looking it up. There is no live connection to any insurer or TPA.
  app.post("/insurance/policies/:id/checks", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ method: z.enum(["PORTAL", "PHONE", "LETTER", "EMAIL"]), reference: text(80).optional(), checkedOn: day.optional(), result: z.enum(["ELIGIBLE", "NOT_ELIGIBLE", "UNCLEAR"]), availablePaise: z.number().int().min(0).max(2_000_000_000).optional(), note: text(500).optional() }).parse(req.body);
    const tenantId = staff(req).tid;
    if (i.checkedOn && i.checkedOn > today()) throw httpError(400, "The check cannot be in the future");
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const p = await tx.patientPolicy.findUnique({ where: { id } });
      if (!p) throw httpError(404, "Policy not found");
      return tx.eligibilityCheck.create({ data: { tenantId, patientId: p.patientId, policyId: id, ...i, checkedOn: i.checkedOn ?? today(), byId: staff(req).sub } });
    }));
  });

  // ── claims ──
  const listInclude = { patient: { select: { id: true, fullName: true, patientNo: true } }, payer: { select: { id: true, name: true, kind: true, creditDays: true } }, admission: { select: { id: true, admissionNo: true, status: true, invoiceId: true, admittedAt: true, dischargedAt: true } }, queries: { where: { answeredAt: null }, select: { question: true, dueOn: true } }, deductions: { select: { amountPaise: true, patientPaise: true, writtenOffPaise: true, recoveredPaise: true } } };
  type Row = Awaited<ReturnType<TenantTx["claim"]["findFirstOrThrow"]>> & { admission?: { invoiceId: string | null } | null; deductions?: Parameters<typeof undecided>[0][]; queries?: { question: string; dueOn: Date | null }[] };
  const view = ({ tenantId: _t, deductions, queries, ...c }: Row) => {
    const undecidedPaise = c.payTo === "HOSPITAL" ? (deductions ?? []).reduce((a, d) => a + undecided(d), 0) : 0;
    const q = queries?.[0];
    return { ...c, outstandingPaise: receivable(c), undecidedPaise, stage: stageOf({ ...c, toDecide: undecidedPaise > 0 }), ageDays: Math.floor((Date.now() - (c.submittedAt ?? c.createdAt).getTime()) / DAY), query: q ? { question: q.question, dueOn: q.dueOn, overdue: !!q.dueOn && q.dueOn < today() } : null };
  };

  app.get("/insurance/claims", read, async (req) => {
    const q = z.object({ status: z.string().optional(), stage: z.enum(["preauth", "queries", "admitted", "to_submit", "with_payer", "money", "decide", "done"]).optional(), payerId: z.string().uuid().optional(), patientId: z.string().uuid().optional(), admissionId: z.string().uuid().optional(), open: z.enum(["true", "false"]).optional(), q: text(60).optional(), limit: z.coerce.number().int().min(1).max(500).default(200), payTo: z.enum(["HOSPITAL", "PATIENT"]).optional(), ...pageParams }).parse(req.query);
    const IN: Record<Stage, string[]> = { preauth: ["PREAUTH_PENDING", "ENHANCEMENT_PENDING"], queries: ["PREAUTH_QUERY", "ENHANCEMENT_QUERY", "QUERY"], admitted: ["PREAUTH_APPROVED"], to_submit: ["DRAFT", "PREAUTH_APPROVED"], with_payer: ["SUBMITTED", "APPEAL"], money: ["APPROVED"], decide: ["REJECTED", "PREAUTH_REJECTED", "SETTLED"], done: ["SETTLED", "CLOSED"] };
    const where = { ...inScope(req), ...(q.stage ? { status: { in: IN[q.stage] } } : q.status ? { status: q.status } : q.open === "true" ? { status: { notIn: ["SETTLED", ...CLAIM_OVER] } } : {}), ...(q.payerId ? { payerId: q.payerId } : {}), ...(q.patientId ? { patientId: q.patientId } : {}), ...(q.admissionId ? { admissionId: q.admissionId } : {}), ...(q.payTo ? { payTo: q.payTo } : {}),
      ...(q.q ? { OR: [{ claimNo: { contains: q.q, mode: "insensitive" as const } }, { payerClaimNo: { contains: q.q, mode: "insensitive" as const } }, { preauthNo: { contains: q.q, mode: "insensitive" as const } }, { patient: { fullName: { contains: q.q, mode: "insensitive" as const } } }, { patient: { patientNo: { contains: q.q, mode: "insensitive" as const } } }] } : {}) };
    if (!q.page) {
      const rows = await withTenant(db, staff(req).tid, (tx) => tx.claim.findMany({ where, include: listInclude, orderBy: { createdAt: "desc" }, take: q.limit }));
      const out = rows.map((c) => view(c as Row));
      return q.stage ? out.filter((c) => c.stage === q.stage) : out;
    }
    // A page has to be cut by the database, so what `stageOf` works out from a claim is said here as a condition.
    return withTenant(db, staff(req).tid, async (tx) => {
      const stage = q.stage ? await atStage(tx, req, q.stage) : {};
      const all = { AND: [where, stage] };
      const rows = await tx.claim.findMany({ where: all, include: listInclude, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...pageOf(q) });
      return { rows: rows.map((c) => view(c as Row)), total: await tx.claim.count({ where: all }) };
    });
  });
  /** The claims of a step that shares a status with another step. Keep in line with `stageOf`. */
  const atStage = async (tx: TenantTx, req: FastifyRequest, stage: Stage): Promise<Prisma.ClaimWhereInput> => {
    const billed: Prisma.ClaimWhereInput = { OR: [{ invoiceId: { not: null } }, { admission: { is: { invoiceId: { not: null } } } }] };
    if (stage === "admitted") return { invoiceId: null, OR: [{ admissionId: null }, { admission: { is: { invoiceId: null } } }] };
    if (stage === "to_submit") return { OR: [{ status: "DRAFT" }, billed] };
    if (stage !== "decide" && stage !== "done") return {};
    // Settled, but with an amount the payer did not pay that nobody has put on the patient or written off.
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT c.id FROM hms.claims c JOIN hms.claim_deductions d ON d.claim_id = c.id
      WHERE c.status = 'SETTLED' AND c.pay_to = 'HOSPITAL' AND c.branch_id = ANY(${req.access!.branchIds}::uuid[])
      GROUP BY c.id HAVING sum(d.amount_paise - d.patient_paise - d.written_off_paise - d.recovered_paise) > 0`;
    const toDecide = rows.map((r) => r.id);
    return stage === "decide" ? { OR: [{ status: { not: "SETTLED" } }, { id: { in: toDecide } }] } : { id: { notIn: toDecide } };
  };

  interface Past { payerId: string; status: string; n: number; paise: number; settled: number; tds: number; disallowed: number; decided: number; preauthN: number; preauthDays: number; decideN: number; decideDays: number; settleN: number; settleDays: number }
  const OVER = Prisma.sql`(c.status IN ('SETTLED', 'CLOSED', 'REJECTED', 'PREAUTH_REJECTED') AND NOT EXISTS (SELECT 1 FROM hms.claim_queries q WHERE q.claim_id = c.id AND q.answered_at IS NULL)
    AND (c.pay_to <> 'HOSPITAL' OR COALESCE((SELECT sum(d.amount_paise - d.patient_paise - d.written_off_paise - d.recovered_paise) FROM hms.claim_deductions d WHERE d.claim_id = c.id), 0) = 0))`;
  // Money the insurers owe, how old it is, how each one behaves, and how many claims wait at each step.
  app.get("/insurance/summary", { ...read, config: { care: "commercial" } }, async (req) => {
    return withTenant(db, staff(req).tid, async (tx) => {
      // A claim that is over, with nothing left to decide and no question open, only adds to the totals: the database adds those up, however many years there are.
      const past = await tx.$queryRaw<Past[]>`
        SELECT c.payer_id AS "payerId", c.status, count(*)::int AS n, sum(CASE WHEN c.billed_paise <> 0 THEN c.billed_paise ELSE c.preauth_requested_paise END)::float8 AS paise,
          sum(c.settled_paise)::float8 AS settled, sum(c.tds_paise)::float8 AS tds, sum(c.disallowed_paise)::float8 AS disallowed, count(c.decided_at)::int AS decided,
          count(c.preauth_decided_at - c.preauth_requested_at)::int AS "preauthN", COALESCE(sum(extract(epoch FROM c.preauth_decided_at - c.preauth_requested_at)), 0)::float8 / 86400 AS "preauthDays",
          count(c.decided_at - c.submitted_at)::int AS "decideN", COALESCE(sum(extract(epoch FROM c.decided_at - c.submitted_at)), 0)::float8 / 86400 AS "decideDays",
          count(c.closed_at - c.submitted_at)::int AS "settleN", COALESCE(sum(extract(epoch FROM c.closed_at - c.submitted_at)), 0)::float8 / 86400 AS "settleDays"
        FROM hms.claims c WHERE c.branch_id = ANY(${req.access!.branchIds}::uuid[]) AND ${OVER} GROUP BY 1, 2`;
      const live = (await tx.$queryRaw<{ id: string }[]>`SELECT c.id FROM hms.claims c WHERE c.branch_id = ANY(${req.access!.branchIds}::uuid[]) AND NOT ${OVER}`).map((c) => c.id);
      const claims = (await tx.claim.findMany({ where: { id: { in: live } }, include: listInclude })).map((c) => ({ ...view(c as Row), payer: c.payer }));
      const pastPayers = await tx.payer.findMany({ where: { id: { in: [...new Set(past.map((p) => p.payerId))] } }, select: { id: true, name: true, kind: true, creditDays: true } });
      const remit = await tx.payerRemittance.aggregate({ where: inScope(req), _sum: { amountPaise: true, matchedPaise: true } });
      const byStatus: Record<string, { count: number; paise: number }> = {}, stages: Partial<Record<Stage, number>> = {};
      for (const c of claims) {
        const e = (byStatus[c.status] ??= { count: 0, paise: 0 }); e.count++; e.paise += c.status === "APPROVED" ? receivable(c) : c.billedPaise || c.preauthRequestedPaise;
        stages[c.stage] = (stages[c.stage] ?? 0) + 1;
      }
      for (const p of past) { const e = (byStatus[p.status] ??= { count: 0, paise: 0 }); e.count += p.n; e.paise += p.paise; const g = stageOf({ status: p.status, invoiceId: null }); stages[g] = (stages[g] ?? 0) + p.n; }
      const days = (a: Date | null, b: Date | null) => (a && b ? (b.getTime() - a.getTime()) / DAY : null);
      const mean = (v: (number | null)[], n: number, sum: number) => { const x = v.filter((a): a is number => a !== null), all = x.length + n; return all ? Math.round(((x.reduce((a, b) => a + b, 0) + sum) / all) * 10) / 10 : null; };
      const payers = [...new Map([...pastPayers, ...claims.map((c) => c.payer)].map((p) => [p.id, p])).values()].map((p) => {
        const mine = claims.filter((c) => c.payerId === p.id), old = past.filter((x) => x.payerId === p.id), of = (k: Exclude<keyof Past, "payerId" | "status">, only?: string) => old.reduce((a, x) => a + (only && x.status !== only ? 0 : x[k]), 0);
        const decided = mine.filter((c) => c.decidedAt).length + of("decided"), rejected = mine.filter((c) => c.status === "REJECTED").length + of("n", "REJECTED");
        const bucket = (lo: number, hi: number) => mine.reduce((a, c) => a + (c.ageDays >= lo && c.ageDays < hi ? receivable(c) : 0), 0);
        const owed = mine.filter((c) => receivable(c) > 0);
        return {
          id: p.id, name: p.name, creditDays: p.creditDays, claims: mine.length + of("n"), receivablePaise: owed.reduce((a, c) => a + receivable(c), 0), overduePaise: owed.filter((c) => c.submittedAt && Date.now() - c.submittedAt.getTime() > p.creditDays * DAY).reduce((a, c) => a + receivable(c), 0),
          withPayerPaise: mine.filter((c) => ["SUBMITTED", "QUERY"].includes(c.status) && c.payTo === "HOSPITAL").reduce((a, c) => a + c.claimedPaise, 0),
          ageing: { d30: bucket(-1, 31), d60: bucket(31, 61), d90: bucket(61, 91), older: bucket(91, Infinity) },
          settledPaise: mine.reduce((a, c) => a + c.settledPaise, of("settled")), tdsPaise: mine.reduce((a, c) => a + c.tdsPaise, of("tds")), disallowedPaise: mine.reduce((a, c) => a + c.disallowedPaise, of("disallowed")),
          decided, rejected, rejectionPct: decided ? Math.round((rejected / decided) * 1000) / 10 : 0,
          avgPreauthHours: ((h) => (h === null ? null : Math.round(h * 240) / 10))(mean(mine.map((c) => days(c.preauthRequestedAt, c.preauthDecidedAt)), of("preauthN"), of("preauthDays"))),
          avgDaysToDecide: mean(mine.map((c) => days(c.submittedAt, c.decidedAt)), of("decideN"), of("decideDays")), avgDaysToSettle: mean(mine.filter((c) => c.status === "SETTLED").map((c) => days(c.submittedAt, c.closedAt)), of("settleN", "SETTLED"), of("settleDays", "SETTLED")),
        };
      }).sort((a, b) => b.receivablePaise - a.receivablePaise);
      const sum = (f: (c: (typeof claims)[number]) => number) => claims.reduce((a, c) => a + f(c), 0);
      return {
        openClaims: claims.filter((c) => !["SETTLED", ...CLAIM_OVER].includes(c.status)).length, receivablePaise: sum(receivable), overduePaise: payers.reduce((a, p) => a + p.overduePaise, 0), settledPaise: payers.reduce((a, p) => a + p.settledPaise, 0), tdsPaise: payers.reduce((a, p) => a + p.tdsPaise, 0), disallowedPaise: payers.reduce((a, p) => a + p.disallowedPaise, 0),
        undecidedPaise: sum((c) => c.undecidedPaise), unmatchedPaise: (remit._sum.amountPaise ?? 0) - (remit._sum.matchedPaise ?? 0), overdueQueries: claims.filter((c) => c.query?.overdue).length, byStatus, stages, payers,
      };
    });
  });

  app.post("/insurance/claims", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const i = claimInput.parse(req.body);
    if (i.kind === "CASHLESS" && i.preauthRequestedPaise <= 0) throw httpError(400, "Enter the amount you are asking the insurer to pre-authorise");
    const tenantId = staff(req).tid, by = staff(req).sub;
    const created = await withTenant(db, tenantId, async (tx) => {
      if (!(await tx.patient.findUnique({ where: { id: i.patientId } }))) throw httpError(404, "Patient not found");
      const payer = await tx.payer.findUnique({ where: { id: i.payerId } });
      if (!payer) throw httpError(404, "Payer not found");
      if (i.packageCode && payer.kind !== "GOVERNMENT") throw httpError(400, "A scheme package code is only for a government scheme");
      if (i.invoiceId) await lockInvoice(tx, i.invoiceId);
      const inv = i.invoiceId ? await tx.invoice.findFirst({ where: { id: i.invoiceId, patientId: i.patientId, ...inScope(req) } }) : null;
      if (i.invoiceId && (!inv || inv.status === "VOID")) throw httpError(404, "Invoice not found");
      const adm = i.admissionId ? await tx.admission.findFirst({ where: { id: i.admissionId, patientId: i.patientId, ...inScope(req) } }) : null;
      if (i.admissionId && !adm) throw httpError(404, "Admission not found");
      if (inv && adm && inv.branchId !== adm.branchId) throw httpError(400, "The bill and the admission are from different branches");
      if (inv && (await tx.companyCharge.count({ where: { invoiceId: inv.id, status: "OPEN" } }))) throw httpError(409, "Part of this bill is already billed to a company");
      const serviceDate = adm ? dayOf(adm.admittedAt) : i.serviceDate ?? (inv ? dayOf(inv.createdAt) : today());
      const billed = inv?.totalPaise ?? 0;
      const flags = await checkPolicy(tx, req, { policyId: i.policyId, patientId: i.patientId, payerId: i.payerId, serviceDate, amountPaise: i.kind === "CASHLESS" ? i.preauthRequestedPaise : billed, opening: true, reason: i.overrideReason });
      const status = i.kind === "CASHLESS" ? "PREAUTH_PENDING" : "DRAFT";
      const c = await tx.claim.create({ data: {
        tenantId, branchId: adm?.branchId ?? inv?.branchId ?? req.access!.branchId, claimNo: await nextClaimNo(tx, tenantId), patientId: i.patientId, payerId: i.payerId, policyId: i.policyId, admissionId: i.admissionId, invoiceId: i.invoiceId, kind: i.kind, status, diagnosis: i.diagnosis ?? adm?.provisionalDiagnosis,
        payTo: i.payTo ?? (i.kind === "CASHLESS" ? "HOSPITAL" : "PATIENT"), serviceDate, preauthRequestedPaise: i.preauthRequestedPaise, preauthRequestedAt: i.kind === "CASHLESS" ? new Date() : undefined, billedPaise: billed, claimedPaise: billed, packageCode: i.packageCode, notes: i.notes, createdBy: by, ...flags,
      } }).catch((e) => dup(e, "A claim is already open for that invoice"));
      await tx.claimEvent.create({ data: { tenantId, claimId: c.id, status, amountPaise: i.preauthRequestedPaise || billed || null, note: ["Claim opened", flags.overrideReason ? `${flags.overLimit ? "Over the sum insured" : "Against the last eligibility check"}, approved because: ${flags.overrideReason}` : ""].filter(Boolean).join(". "), byId: by } });
      return c;
    });
    return reply.code(201).send(view(created));
  });

  const detail = async (req: FastifyRequest, id: string) => {
    const r = await withTenant(db, staff(req).tid, async (tx) => {
      const c = await tx.claim.findFirst({ where: { id, ...inScope(req) }, include: {
        ...listInclude, patient: { select: { id: true, fullName: true, patientNo: true, phone: true, gender: true, dateOfBirth: true } }, payer: true, policy: { include: { checks: { orderBy: { createdAt: "desc" }, take: 1 } } }, branch: { select: { id: true, name: true, address: true, phone: true } },
        admission: { include: { stays: { orderBy: { fromAt: "asc" } }, bed: { include: { ward: { select: { name: true, dailyRatePaise: true } } } } } }, invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true, createdAt: true, lines: { select: { description: true, amountPaise: true } } } },
        events: { orderBy: { at: "asc" } }, queries: { orderBy: { raisedAt: "desc" } }, documents: { where: { removedAt: null }, orderBy: { addedAt: "asc" }, include: { document: { select: { id: true, title: true, kind: true, fileName: true, mimeType: true, createdAt: true, removedAt: true } } } },
        settlements: { orderBy: { createdAt: "asc" }, include: { remittance: { select: { id: true, reference: true } } } }, deductions: { orderBy: { createdAt: "asc" } }, appeals: { orderBy: { round: "asc" } },
      } });
      if (!c) throw httpError(404, "Claim not found");
      const room = c.policy ? await policyRoom(tx, c.policy, { except: c.id }) : null;
      const finalBill = c.invoice ?? (c.admission?.invoiceId ? await tx.invoice.findUnique({ where: { id: c.admission.invoiceId }, select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true, createdAt: true, lines: { select: { description: true, amountPaise: true } } } }) : null);
      return { c, room, allRoom: c.policy ? await policyRoom(tx, c.policy) : null, finalBill, contestablePaise: await contestable(tx, id) };
    });
    const { c } = r;
    const who = await names([c.createdBy, c.overrideBy, c.admission?.doctorId, ...c.events.map((e) => e.byId), ...c.queries.flatMap((q) => [q.raisedBy, q.answeredBy]), ...c.documents.map((d) => d.addedBy), ...c.deductions.map((d) => d.decidedBy), ...c.settlements.map((s) => s.byId), ...c.appeals.map((a) => a.filedBy)]);
    const roomRate = c.admission ? Math.max(0, ...c.admission.stays.map((s) => s.dailyRatePaise)) : 0;
    const have = new Set(c.documents.map((d) => d.checklistKey));
    const { events, queries, documents, settlements, deductions, appeals, policy, patient, payer, branch, invoice: _i, admission, ...row } = c;
    return {
      ...view({ ...row, admission, deductions, queries: queries.filter((q) => !q.answeredAt) } as Row), patient, payer: { ...payer, checklist: checklistOf(payer) }, branch, createdByName: who(c.createdBy), overrideByName: who(c.overrideBy),
      admission: admission ? { id: admission.id, admissionNo: admission.admissionNo, status: admission.status, admittedAt: admission.admittedAt, dischargedAt: admission.dischargedAt, doctor: who(admission.doctorId), reason: admission.reason, room: admission.stays.map((s) => `${s.wardName}, bed ${s.bedCode}`).join(" → "), roomRatePaise: roomRate } : null,
      policy: policy ? { ...shown(policy), state: policyState(policy, c.serviceDate), room: r.allRoom } : null, invoice: r.finalBill, contestablePaise: r.contestablePaise,
      estimate: policy ? estimate(policy, (r.finalBill?.totalPaise ?? 0) || c.preauthRequestedPaise, r.room?.leftPaise ?? null) : null,
      roomOverLimit: !!policy?.roomRentLimitPaise && roomRate > policy.roomRentLimitPaise ? { ratePaise: roomRate, limitPaise: policy.roomRentLimitPaise } : null,
      checklist: checklistOf(payer).map((i) => ({ ...i, done: have.has(i.key) })),
      documents: documents.map((d) => ({ id: d.id, checklistKey: d.checklistKey, queryId: d.queryId, addedAt: d.addedAt, addedBy: who(d.addedBy), document: d.document.removedAt ? { ...d.document, title: `${d.document.title} (removed from the record)` } : d.document })),
      queries: queries.map((q) => ({ id: q.id, stage: q.stage, question: q.question, dueOn: q.dueOn, raisedAt: q.raisedAt, raisedBy: who(q.raisedBy), answer: q.answer, answeredAt: q.answeredAt, answeredBy: who(q.answeredBy), overdue: !q.answeredAt && !!q.dueOn && q.dueOn < today() })),
      settlements: settlements.map((s) => ({ id: s.id, reference: s.reference, amountPaise: s.amountPaise, tdsPaise: s.tdsPaise, advancePaise: s.advancePaise, receivedOn: s.receivedOn, by: who(s.byId), remittance: s.remittance })),
      deductions: deductions.map((d) => ({ id: d.id, kind: d.kind, reason: d.reason, amountPaise: d.amountPaise, patientPaise: d.patientPaise, writtenOffPaise: d.writtenOffPaise, recoveredPaise: d.recoveredPaise, undecidedPaise: undecided(d), decidedBy: who(d.decidedBy), decidedAt: d.decidedAt })),
      appeals: appeals.map((a) => ({ id: a.id, round: a.round, kind: a.kind, soughtPaise: a.soughtPaise, reason: a.reason, filedAt: a.filedAt, filedBy: who(a.filedBy), outcome: a.outcome, allowedPaise: a.allowedPaise, outcomeNote: a.outcomeNote, closedAt: a.closedAt })),
      events: events.map((e) => ({ id: e.id, status: e.status, amountPaise: e.amountPaise, note: e.note, at: e.at, by: who(e.byId) })), next: nextActions(c.status),
    };
  };
  app.get("/insurance/claims/:id", read, async (req) => detail(req, idParam.parse(req.params).id));

  await app.register(schemeRoutes, { db, store, secret, claimDetail: (req, id) => detail(req, id) });

  // Printable papers in a plain format of our own. They are not an insurer's, a TPA's or the regulator's form.
  for (const kind of ["summary", "preauth"] as const) app.get(`/insurance/claims/:id/${kind}.pdf`, read, async (req, reply: FastifyReply) => {
    const { id } = idParam.parse(req.params);
    const c = await detail(req, id);
    if (kind === "preauth" && c.kind !== "CASHLESS") throw httpError(409, "Only a cashless claim has a pre-authorisation request");
    const bytes = await claimPdf(kind, c, await withTenant(db, staff(req).tid, (tx) => headOf(tx, staff(req).tid, c.branch.id)));
    return reply.header("content-type", "application/pdf").header("cache-control", "private, no-store").header("content-disposition", `inline; filename="${c.claimNo}-${kind}.pdf"`).send(bytes);
  });

  // Details that are not a step: the payer's own number, the admission, the diagnosis, the scheme's package code.
  app.patch("/insurance/claims/:id", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ payerClaimNo: text(60).nullable().optional(), preauthNo: text(60).nullable().optional(), packageCode: text(40).nullable().optional(), diagnosis: text(300).nullable().optional(), notes: text(500).nullable().optional(), admissionId: z.string().uuid().optional() }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const c = await lockClaim(tx, id, req.access!.branchIds);
      if (c.status === "CLOSED") throw httpError(409, "This claim is closed");
      if (i.packageCode && c.payer.kind !== "GOVERNMENT") throw httpError(400, "A scheme package code is only for a government scheme");
      let serviceDate: Date | undefined;
      if (i.admissionId && i.admissionId !== c.admissionId) {
        if (c.admissionId) throw httpError(409, "This claim is already on an admission");
        const a = await tx.admission.findFirst({ where: { id: i.admissionId, patientId: c.patientId, branchId: c.branchId } });
        if (!a) throw httpError(404, "Admission not found");
        serviceDate = dayOf(a.admittedAt);
        // The policy has to cover the day the patient actually came in, not the day the request was made.
        if (c.policyId) await checkPolicy(tx, req, { policyId: c.policyId, patientId: c.patientId, payerId: c.payerId, serviceDate, amountPaise: 0, except: c.id });
      }
      await tx.claimEvent.create({ data: { tenantId: c.tenantId, claimId: id, status: c.status, note: serviceDate ? "Linked to the admission" : `Details changed: ${Object.keys(i).map((k) => ({ payerClaimNo: "insurer's claim number", preauthNo: "pre-auth number", packageCode: "package code", diagnosis: "diagnosis", notes: "notes" })[k] ?? k).join(", ")}`, byId: staff(req).sub } });
      return view(await tx.claim.update({ where: { id }, data: { ...i, serviceDate } }));
    });
  });

  /** Adds papers from the patient's record to a claim. The same paper for the same purpose is added once. */
  const attach = async (tx: TenantTx, c: { id: string; tenantId: string; patientId: string }, ids: string[], by: string, extra: { queryId?: string; checklistKey?: string }) => {
    for (const documentId of new Set(ids)) {
      if (!(await tx.patientDocument.findFirst({ where: { id: documentId, patientId: c.patientId, removedAt: null } }))) throw httpError(404, "That paper is not in this patient's documents");
      if (await tx.claimDocument.findFirst({ where: { claimId: c.id, documentId, removedAt: null, queryId: extra.queryId ?? null, checklistKey: extra.checklistKey ?? null } })) continue;
      await tx.claimDocument.create({ data: { tenantId: c.tenantId, claimId: c.id, documentId, addedBy: by, ...extra } });
    }
  };
  app.post("/insurance/claims/:id/documents", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ documentIds: z.array(z.string().uuid()).min(1).max(20), checklistKey: z.string().max(60).optional() }).parse(req.body);
    await withTenant(db, staff(req).tid, async (tx) => {
      const c = await lockClaim(tx, id, req.access!.branchIds);
      if (c.status === "CLOSED") throw httpError(409, "This claim is closed");
      if (i.checklistKey && !checklistOf(c.payer).some((x) => x.key === i.checklistKey)) throw httpError(400, "That line is not on this payer's checklist");
      await attach(tx, c, i.documentIds, staff(req).sub, { checklistKey: i.checklistKey });
      await tx.claimEvent.create({ data: { tenantId: c.tenantId, claimId: id, status: c.status, note: `${i.documentIds.length} paper${i.documentIds.length > 1 ? "s" : ""} added`, byId: staff(req).sub } });
    });
    return reply.code(201).send({ added: i.documentIds.length });
  });
  app.post("/insurance/claims/:id/documents/:linkId/remove", { ...write, config: { care: "continue" } }, async (req) => {
    const { id, linkId } = z.object({ id: z.string().uuid(), linkId: z.string().uuid() }).parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const c = await lockClaim(tx, id, req.access!.branchIds);
      const n = await tx.claimDocument.updateMany({ where: { id: linkId, claimId: id, removedAt: null }, data: { removedAt: new Date(), removedBy: staff(req).sub } });
      if (n.count === 0) throw httpError(404, "That paper is not on this claim");
      await tx.claimEvent.create({ data: { tenantId: c.tenantId, claimId: id, status: c.status, note: "A paper was taken off the claim", byId: staff(req).sub } });
      return { removed: true };
    });
  });

  app.post("/insurance/claims/:id/act", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = actInput.parse(req.body);
    const tenantId = staff(req).tid, by = staff(req).sub;
    return once(db, req, reply, 200, async (tx) => {
      const c = await lockClaim(tx, id, req.access!.branchIds);
      // A repeat of a settlement already recorded is answered, not refused, even once the claim is settled.
      if (i.action === "settle") {
        if (!i.reference) throw httpError(400, "Enter the UTR, cheque or advice number");
        authorize(req, "insurance:write", { amountPaise: i.amountPaise ?? 0 });
        const r = await settleClaim(tx, c, { amountPaise: i.amountPaise ?? 0, tdsPaise: i.tdsPaise, reference: i.reference, receivedOn: i.receivedOn ?? today(), final: i.closeShort, reasons: i.reasons, note: i.note }, by);
        return { ...view(r.claim), duplicate: r.duplicate, advancePaise: r.advancePaise };
      }
      const lands = MOVES[i.action][c.status as ClaimStatus];
      if (!lands) throw httpError(409, `A claim that is ${words(c.status)} cannot be moved that way`);
      let to: string = lands[0]!, amount = i.amountPaise, note = i.note;
      const data: Record<string, unknown> = {};
      const need = (label: string) => { if (!amount || amount <= 0) throw httpError(400, label); return amount; };
      const why = (label: string) => { if (!i.note || i.note.length < 3) throw httpError(400, label, { code: "REASON_REQUIRED" }); return i.note; };
      /** Any step that asks for, or is given, more money checks what is left of the sum insured again. */
      const room = async (amountPaise: number) => { if (c.policyId) { const f = await checkPolicy(tx, req, { policyId: c.policyId, patientId: c.patientId, payerId: c.payerId, serviceDate: c.serviceDate, amountPaise, except: c.id, reason: i.overrideReason }); if (f.overLimit) { Object.assign(data, f); note = [note, `Over the sum insured, approved because: ${f.overrideReason}`].filter(Boolean).join(". "); } } };
      const papers = async (stage: "PREAUTH" | "CLAIM") => {
        const missing = await missingPapers(tx, id, c.payer, stage);
        if (!missing.length) return;
        if (!i.missingReason || i.missingReason.length < 3) throw httpError(409, `Still missing for ${c.payer.name}: ${missing.map((m) => m.label).join(", ")}`, { code: "PAPERS_MISSING", missing: missing.map((m) => m.label) });
        note = [note, `Sent without ${missing.map((m) => m.label).join(", ")}: ${i.missingReason}`].filter(Boolean).join(". ");
      };
      const openAppeal = () => tx.claimAppeal.findFirst({ where: { claimId: id, closedAt: null }, orderBy: { round: "desc" } });
      const closeAppeal = async (outcome: "ALLOWED" | "PARTLY" | "REFUSED", allowedPaise: number) => { const a = await openAppeal(); if (a) await tx.claimAppeal.update({ where: { id: a.id }, data: { outcome, allowedPaise, outcomeNote: i.note, closedBy: by, closedAt: new Date() } }); return a; };
      const newRound = async (kind: "RESUBMISSION" | "APPEAL", soughtPaise: number, reason: string) => tx.claimAppeal.create({ data: { tenantId, claimId: id, round: (await tx.claimAppeal.count({ where: { claimId: id } })) + 1, kind, fromStatus: c.status, soughtPaise, reason, filedBy: by } });

      switch (i.action) {
        case "approve_preauth": {
          const a = need("Enter the amount the insurer pre-authorised");
          if (c.status === "ENHANCEMENT_PENDING" && a < c.preauthApprovedPaise) throw httpError(400, `Enter the new total. ${rupees(c.preauthApprovedPaise)} was already approved`);
          await room(a);
          Object.assign(data, { preauthApprovedPaise: a, preauthDecidedAt: c.preauthDecidedAt ?? new Date(), ...(i.preauthNo ? { preauthNo: i.preauthNo } : {}) }); break;
        }
        case "reject_preauth": why("Say why the insurer refused"); if (c.status === "PREAUTH_PENDING") data["preauthDecidedAt"] = c.preauthDecidedAt ?? new Date(); else data["preauthRequestedPaise"] = c.preauthApprovedPaise; break;
        case "retry_preauth": { why("Say what has changed since the insurer refused"); const a = need("Enter the amount you are asking for"); await room(a); data["preauthRequestedPaise"] = a; break; }
        case "enhance": { why("Say why more is needed"); const a = need("Enter the new total you are asking for"); if (a <= c.preauthApprovedPaise) throw httpError(400, `Enter a total above the ${rupees(c.preauthApprovedPaise)} already approved`); await room(a); data["preauthRequestedPaise"] = a; break; }
        case "to_reimbursement": why("Say why this is no longer cashless"); Object.assign(data, { kind: "REIMBURSEMENT", payTo: "PATIENT", preauthApprovedPaise: 0, preauthRequestedPaise: 0 }); break;
        case "query": {
          const question = why("Write what the insurer is asking for");
          const dueOn = i.dueOn ?? (c.payer.queryDays !== null ? new Date(today().getTime() + c.payer.queryDays * DAY) : undefined);
          if (i.assignTo && !(await db.tenantMembership.count({ where: { tenantId, identityId: i.assignTo } }))) throw httpError(404, "That person is not on your staff");
          // The reminder is an ordinary task: due at the end of the day, on whoever is to answer.
          const task = await tx.task.create({ data: { tenantId, branchId: c.branchId, patientId: c.patientId, title: `Answer ${c.payer.name} on claim ${c.claimNo}`, details: question, priority: "HIGH", dueAt: dueOn ? new Date(dueOn.getTime() + 18.5 * 3600_000 - 1) : null, assignedTo: i.assignTo ?? by, createdBy: by } });
          await tx.claimQuery.create({ data: { tenantId, claimId: id, stage: c.status === "SUBMITTED" ? "CLAIM" : "PREAUTH", question, dueOn, taskId: task.id, raisedBy: by } }); break;
        }
        case "respond": {
          const answer = why("Write what was sent to the insurer");
          const q = await tx.claimQuery.findFirst({ where: { claimId: id, answeredAt: null } });
          if (q) {
            await tx.claimQuery.update({ where: { id: q.id }, data: { answer, answeredBy: by, answeredAt: new Date() } });
            await attach(tx, c, i.documentIds, by, { queryId: q.id });
            if (q.taskId) await tx.task.updateMany({ where: { id: q.taskId, status: "OPEN" }, data: { status: "DONE", completedAt: new Date(), completedBy: by } });
          }
          break;
        }
        case "submit": {
          const adm = c.admissionId ? await tx.admission.findUnique({ where: { id: c.admissionId }, select: { invoiceId: true, status: true } }) : null;
          const invoiceId = i.invoiceId ?? c.invoiceId ?? adm?.invoiceId;
          if (!invoiceId) throw httpError(400, adm?.status === "ADMITTED" ? "The patient is still admitted. The final bill comes at discharge" : "Attach the final invoice before submitting");
          await lockInvoice(tx, invoiceId);
          const inv = await tx.invoice.findFirst({ where: { id: invoiceId, patientId: c.patientId, branchId: c.branchId } });
          if (!inv || inv.status === "VOID") throw httpError(404, "Invoice not found");
          if (await tx.companyCharge.count({ where: { invoiceId, status: "OPEN" } })) throw httpError(409, "Part of this bill is already billed to a company");
          const claimed = i.claimedPaise ?? inv.totalPaise;
          if (claimed <= 0) throw httpError(400, "There is nothing to claim on this bill");
          if (claimed > inv.totalPaise) throw httpError(400, `The claim cannot be more than the bill of ${rupees(inv.totalPaise)}`);
          await room(claimed); await papers("CLAIM");
          Object.assign(data, { invoiceId, billedPaise: inv.totalPaise, claimedPaise: claimed, submittedAt: c.submittedAt ?? new Date(), ...(i.payerClaimNo ? { payerClaimNo: i.payerClaimNo } : {}) }); amount = claimed; break;
        }
        case "approve": {
          const a = need("Enter the amount the insurer approved");
          if (a > c.claimedPaise) throw httpError(400, "The approved amount cannot be more than what was claimed");
          await room(a);
          await addDeductions(tx, { tenantId, claimId: id, kind: "DISALLOWED", totalPaise: c.claimedPaise - a, parts: i.reasons, note: i.note, by });
          await closeAppeal(a === c.claimedPaise ? "ALLOWED" : "PARTLY", a);
          Object.assign(data, { approvedPaise: a, disallowedPaise: c.disallowedPaise + c.claimedPaise - a, decidedAt: c.decidedAt ?? new Date(), ...(i.payerClaimNo ? { payerClaimNo: i.payerClaimNo } : {}) }); break;
        }
        case "reject":
          await addDeductions(tx, { tenantId, claimId: id, kind: "REJECTED", totalPaise: c.claimedPaise, note: why("Say why the insurer rejected it"), by });
          await closeAppeal("REFUSED", 0);
          Object.assign(data, { disallowedPaise: c.disallowedPaise + c.claimedPaise, decidedAt: c.decidedAt ?? new Date() }); break;
        case "finish_short": {
          const left = stillDue(c);
          await addDeductions(tx, { tenantId, claimId: id, kind: "SHORT_PAID", totalPaise: left, parts: i.reasons, note: i.note, by });
          Object.assign(data, { disallowedPaise: c.disallowedPaise + left, closedAt: new Date() }); amount = left; break;
        }
        case "resubmit": {
          const reason = why("Say what has changed since the insurer rejected it"), sought = await contestable(tx, id);
          if (sought <= 0) throw httpError(409, "Everything on this claim has been written off");
          await room(sought); await papers("CLAIM");
          await recoverDeductions(tx, id, sought); await newRound("RESUBMISSION", sought, reason);
          Object.assign(data, { claimedPaise: sought, disallowedPaise: c.disallowedPaise - sought }); amount = sought; break;
        }
        case "appeal": {
          const reason = why("Write the grounds of the appeal"), most = await contestable(tx, id), sought = amount ?? most;
          if (most <= 0) throw httpError(409, "Nothing on this claim was refused, or it has been written off");
          if (sought <= 0 || sought > most) throw httpError(400, `You can appeal for up to ${rupees(most)}`);
          await newRound("APPEAL", sought, reason); data["closedAt"] = null; amount = sought; break;
        }
        case "appeal_allow": {
          const a = need("Enter the amount allowed on appeal"), ap = await openAppeal();
          if (ap && a > ap.soughtPaise) throw httpError(400, `The appeal was for ${rupees(ap.soughtPaise)}`);
          await room(c.approvedPaise + a);
          await recoverDeductions(tx, id, a); await closeAppeal(ap && a < ap.soughtPaise ? "PARTLY" : "ALLOWED", a);
          Object.assign(data, { approvedPaise: c.approvedPaise + a, disallowedPaise: c.disallowedPaise - a }); break;
        }
        case "appeal_refuse": { why("Write what the insurer said"); const ap = await closeAppeal("REFUSED", 0); to = ap && lands.includes(ap.fromStatus as ClaimStatus) ? ap.fromStatus : "REJECTED"; if (to === "SETTLED") data["closedAt"] = new Date(); break; }
        case "close": {
          why("Say why the claim is being closed");
          const open = await tx.claimQuery.findFirst({ where: { claimId: id, answeredAt: null } });
          if (open?.taskId) await tx.task.updateMany({ where: { id: open.taskId, status: "OPEN" }, data: { status: "CANCELLED" } });
          data["closedAt"] = new Date(); break;
        }
      }
      const updated = await tx.claim.update({ where: { id }, data: { ...data, status: to } }).catch((e) => dup(e, "A claim is already open for that invoice"));
      await tx.claimEvent.create({ data: { tenantId, claimId: id, status: to, amountPaise: amount ?? null, note: [DONE[i.action], note, ...(i.reasons ?? []).map((r) => `${rupees(r.amountPaise)} not paid, ${r.reason}`)].filter(Boolean).join(": ").slice(0, 1000), byId: by } });
      return view(updated);
    });
  });

  app.post("/insurance/claims/:id/deductions/:deductionId/decide", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const p = z.object({ id: z.string().uuid(), deductionId: z.string().uuid() }).parse(req.params);
    const i = z.object({ bearer: z.enum(["PATIENT", "WRITE_OFF"]), amountPaise: paise.min(1).optional(), reason: text(200).min(3, "Say why") }).parse(req.body);
    const allowed = i.bearer === "WRITE_OFF" ? (amountPaise: number) => need(req, "insurance:writeoff", { amountPaise }) : undefined;
    await allowed?.(i.amountPaise ?? 0);
    return once(db, req, reply, 200, async (tx) => {
      const c = await lockClaim(tx, p.id, req.access!.branchIds);
      // What a scheme did not pay is not the patient's, unless it was allowed on the claim.
      if (i.bearer === "PATIENT" && c.payer.kind === "GOVERNMENT" && (c.admissionId || c.invoiceId)) {
        const r = await schemeRoom(tx, c.admissionId ? { admissionId: c.admissionId } : { invoiceId: c.invoiceId! }), all = await tx.claimDeduction.findMany({ where: { claimId: c.id } });
        const d = all.find((x) => x.id === p.deductionId), put = all.reduce((a, x) => a + x.patientPaise, 0);
        if (r && put + (i.amountPaise ?? (d ? undecided(d) : 0)) > r.allowedPaise) throw httpError(409, `${c.payer.name} covers this treatment as a package, so what it did not pay is not put on the patient. Write it off, or allow the amount on the claim with the reason.`, { code: "SCHEME_COVERED", leftPaise: Math.max(0, r.allowedPaise - put) });
      }
      await decideDeduction(tx, c, { deductionId: p.deductionId, ...i, by: staff(req).sub, allowed });
      if (i.bearer === "WRITE_OFF") await audit(tx, req, "claim.write_off", "claim", c.id, { claimNo: c.claimNo, amountPaise: i.amountPaise ?? null, reason: i.reason });
      return { decided: true };
    });
  });

  // ── one payment that covers many claims ──
  const remittanceView = <T extends { tenantId: string; amountPaise: number; matchedPaise: number; tdsPaise: number; matchedTdsPaise: number }>({ tenantId: _t, ...r }: T) => ({ ...r, unmatchedPaise: r.amountPaise - r.matchedPaise, unmatchedTdsPaise: r.tdsPaise - r.matchedTdsPaise });
  /** Matches lines to claims. The payment is locked first, so two people cannot match the same rupee twice; claims are taken in a fixed order. */
  const match = async (tx: TenantTx, req: FastifyRequest, remittanceId: string, lines: z.infer<typeof remittanceLines>) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.payer_remittances WHERE id = ${remittanceId}::uuid AND branch_id = ANY(${req.access!.branchIds}::uuid[]) FOR UPDATE`;
    if (!locked.length) throw httpError(404, "Payment not found");
    const r = await tx.payerRemittance.findUniqueOrThrow({ where: { id: remittanceId } });
    if (new Set(lines.map((l) => l.claimId)).size !== lines.length) throw httpError(400, "The same claim is on two lines");
    let money = 0, tds = 0, repeated = 0;
    for (const l of [...lines].sort((a, b) => a.claimId.localeCompare(b.claimId))) {
      const c = await lockClaim(tx, l.claimId, req.access!.branchIds);
      if (c.payerId !== r.payerId) throw httpError(400, `${c.claimNo} is with another payer`);
      const out = await settleClaim(tx, c, { amountPaise: l.amountPaise, tdsPaise: l.tdsPaise, reference: r.reference, receivedOn: r.receivedOn, remittanceId, final: l.final, note: l.reason }, staff(req).sub);
      if (out.duplicate) repeated++; else { money += l.amountPaise; tds += l.tdsPaise; }
    }
    if (r.matchedPaise + money > r.amountPaise) throw httpError(409, `These lines come to ${rupees(money)}, but only ${rupees(r.amountPaise - r.matchedPaise)} of this payment is unmatched`);
    if (r.matchedTdsPaise + tds > r.tdsPaise) throw httpError(409, `The tax on these lines comes to ${rupees(tds)}, but only ${rupees(r.tdsPaise - r.matchedTdsPaise)} is unmatched`);
    const after = await tx.payerRemittance.update({ where: { id: remittanceId }, data: { matchedPaise: r.matchedPaise + money, matchedTdsPaise: r.matchedTdsPaise + tds } });
    return { ...remittanceView(after), matchedLines: lines.length - repeated, repeatedLines: repeated };
  };
  app.get("/insurance/remittances", read, async (req) => {
    const q = z.object({ payerId: z.string().uuid().optional(), open: z.enum(["true", "false"]).optional(), ...pageParams }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const f = tx.payerRemittance.fields;
      const where = { ...inScope(req), ...(q.payerId ? { payerId: q.payerId } : {}), ...(q.page && q.open === "true" ? { OR: [{ matchedPaise: { lt: f.amountPaise } }, { matchedTdsPaise: { lt: f.tdsPaise } }] } : {}) };
      const rows = await tx.payerRemittance.findMany({ where, include: { payer: { select: { id: true, name: true } }, _count: { select: { settlements: true } } }, orderBy: [{ receivedOn: "desc" }, { createdAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 200 }) });
      const out = rows.map(({ _count, ...r }) => ({ ...remittanceView(r), payer: r.payer, lines: _count.settlements }));
      if (q.page) return { rows: out, total: await tx.payerRemittance.count({ where }) };
      return q.open === "true" ? out.filter((r) => r.unmatchedPaise > 0 || r.unmatchedTdsPaise > 0) : out;
    });
  });
  app.get("/insurance/remittances/:id", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const r = await withTenant(db, staff(req).tid, (tx) => tx.payerRemittance.findFirst({ where: { id, ...inScope(req) }, include: { payer: { select: { id: true, name: true } }, settlements: { orderBy: { createdAt: "asc" }, include: { claim: { select: { id: true, claimNo: true, payerClaimNo: true, status: true, patient: { select: { fullName: true } } } } } } } }));
    if (!r) throw httpError(404, "Payment not found");
    const who = await names([r.createdBy]);
    const { settlements, payer, ...rest } = r;
    return { ...remittanceView(rest), payer, createdByName: who(r.createdBy), lines: settlements.map((s) => ({ id: s.id, amountPaise: s.amountPaise, tdsPaise: s.tdsPaise, advancePaise: s.advancePaise, createdAt: s.createdAt, claim: s.claim })) };
  });
  app.post("/insurance/remittances", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const i = z.object({ payerId: z.string().uuid(), reference, receivedOn: day, amountPaise: paise.min(1), tdsPaise: paise.default(0), note: text(300).optional(), lines: remittanceLines.default([]) }).parse(req.body);
    if (i.receivedOn > today()) throw httpError(400, "The payment cannot be in the future");
    authorize(req, "insurance:write", { amountPaise: i.amountPaise });
    const tenantId = staff(req).tid, ref = cleanRef(i.reference);
    const run = () => once(db, req, reply, (r: { duplicate: boolean }) => (r.duplicate ? 200 : 201), async (tx) => {
      const payer = await tx.payer.findUnique({ where: { id: i.payerId } });
      if (!payer || payer.kind === "CORPORATE") throw httpError(404, "Payer not found");
      const before = await tx.payerRemittance.findUnique({ where: { tenantId_payerId_reference: { tenantId, payerId: i.payerId, reference: ref } } });
      if (before && (before.amountPaise !== i.amountPaise || before.tdsPaise !== i.tdsPaise || !req.access!.branchIds.includes(before.branchId))) throw httpError(409, `${ref} from ${payer.name} is already recorded for ${rupees(before.amountPaise)}`);
      const r = before ?? (await tx.payerRemittance.create({ data: { tenantId, branchId: req.access!.branchId, payerId: i.payerId, reference: ref, receivedOn: i.receivedOn, amountPaise: i.amountPaise, tdsPaise: i.tdsPaise, note: i.note, createdBy: staff(req).sub } }));
      if (!before) await audit(tx, req, "remittance.create", "remittance", r.id, { payer: payer.name, reference: ref, amountPaise: i.amountPaise });
      return { ...(i.lines.length ? await match(tx, req, r.id, i.lines) : remittanceView(r)), duplicate: !!before };
    });
    // Two people entering the same payment at once: the second one finds the first.
    return run().catch((e) => { if ((e as { code?: string }).code === "P2002") return run(); throw e; });
  });
  app.post("/insurance/remittances/:id/lines", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { lines } = z.object({ lines: remittanceLines.min(1) }).parse(req.body);
    return once(db, req, reply, 200, (tx) => match(tx, req, id, lines));
  });
}
