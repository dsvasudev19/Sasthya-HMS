import type { FastifyRequest } from "fastify";
import type { TenantTx } from "@hms/db";
import { hasPermission } from "./authz";
import { addCredit, cleanRef, receiveFromPayer, rupees } from "./credits";
import { lockPatientMoney } from "./money";
import { paperNumber } from "./tax";
import { httpError } from "./util";

export type ClaimStatus = "DRAFT" | "PREAUTH_PENDING" | "PREAUTH_QUERY" | "PREAUTH_APPROVED" | "PREAUTH_REJECTED" | "ENHANCEMENT_PENDING" | "ENHANCEMENT_QUERY" | "SUBMITTED" | "QUERY" | "APPROVED" | "SETTLED" | "REJECTED" | "APPEAL" | "CLOSED";
export const ACTIONS = ["approve_preauth", "reject_preauth", "retry_preauth", "enhance", "query", "respond", "to_reimbursement", "submit", "approve", "reject", "settle", "finish_short", "resubmit", "appeal", "appeal_allow", "appeal_refuse", "close"] as const;
export type Action = (typeof ACTIONS)[number];

/** Every move a claim may make: from where, and where it can land. Anything not listed here is refused. */
export const MOVES: Record<Action, Partial<Record<ClaimStatus, ClaimStatus[]>>> = {
  approve_preauth: { PREAUTH_PENDING: ["PREAUTH_APPROVED"], ENHANCEMENT_PENDING: ["PREAUTH_APPROVED"] },
  reject_preauth: { PREAUTH_PENDING: ["PREAUTH_REJECTED"], ENHANCEMENT_PENDING: ["PREAUTH_APPROVED"] }, // the earlier approval still stands
  retry_preauth: { PREAUTH_REJECTED: ["PREAUTH_PENDING"] },
  enhance: { PREAUTH_APPROVED: ["ENHANCEMENT_PENDING"] },
  query: { PREAUTH_PENDING: ["PREAUTH_QUERY"], ENHANCEMENT_PENDING: ["ENHANCEMENT_QUERY"], SUBMITTED: ["QUERY"] },
  respond: { PREAUTH_QUERY: ["PREAUTH_PENDING"], ENHANCEMENT_QUERY: ["ENHANCEMENT_PENDING"], QUERY: ["SUBMITTED"] },
  to_reimbursement: { PREAUTH_REJECTED: ["DRAFT"], PREAUTH_APPROVED: ["DRAFT"] },
  submit: { DRAFT: ["SUBMITTED"], PREAUTH_APPROVED: ["SUBMITTED"] },
  approve: { SUBMITTED: ["APPROVED"] },
  reject: { SUBMITTED: ["REJECTED"] },
  settle: { APPROVED: ["APPROVED", "SETTLED"] },
  finish_short: { APPROVED: ["SETTLED"] },
  resubmit: { REJECTED: ["SUBMITTED"] },
  appeal: { REJECTED: ["APPEAL"], APPROVED: ["APPEAL"], SETTLED: ["APPEAL"] },
  appeal_allow: { APPEAL: ["APPROVED"] },
  appeal_refuse: { APPEAL: ["REJECTED", "APPROVED", "SETTLED"] },
  close: { DRAFT: ["CLOSED"], PREAUTH_PENDING: ["CLOSED"], PREAUTH_QUERY: ["CLOSED"], PREAUTH_APPROVED: ["CLOSED"], PREAUTH_REJECTED: ["CLOSED"], ENHANCEMENT_PENDING: ["CLOSED"], ENHANCEMENT_QUERY: ["CLOSED"], SUBMITTED: ["CLOSED"], QUERY: ["CLOSED"], REJECTED: ["CLOSED"] },
};
export const nextActions = (status: string): Action[] => ACTIONS.filter((a) => MOVES[a][status as ClaimStatus]);
/** How each step reads on the claim's timeline. */
export const DONE: Record<Action, string> = {
  approve_preauth: "Pre-authorisation approved", reject_preauth: "Pre-authorisation refused", retry_preauth: "Pre-authorisation asked again", enhance: "More was asked for", query: "Insurer raised a query", respond: "Query answered", to_reimbursement: "Changed to reimbursement", submit: "Claim sent", approve: "Claim approved", reject: "Claim rejected",
  settle: "Money received", finish_short: "Insurer will pay no more", resubmit: "Claim sent again", appeal: "Appeal filed", appeal_allow: "Appeal allowed", appeal_refuse: "Appeal refused", close: "Claim closed",
};
export const words = (s: string) => s.toLowerCase().replace(/_/g, " ");

type Claim = Awaited<ReturnType<typeof lockClaim>>;
/** Takes the claim for this transaction. Two people acting on it at once go one after the other, and the second sees what the first did. */
export async function lockClaim(tx: TenantTx, id: string, branchIds: string[]) {
  const at = await tx.claim.findFirst({ where: { id, branchId: { in: branchIds } }, select: { tenantId: true, patientId: true } });
  if (!at) throw httpError(404, "Claim not found");
  await lockPatientMoney(tx, at.tenantId, at.patientId);
  await tx.$queryRaw`SELECT id FROM hms.claims WHERE id = ${id}::uuid FOR UPDATE`;
  return tx.claim.findUniqueOrThrow({ where: { id }, include: { payer: true } });
}

export const stillDue = (c: { approvedPaise: number; settledPaise: number; tdsPaise: number }) => Math.max(0, c.approvedPaise - c.settledPaise - c.tdsPaise);
/** What the hospital can expect from the payer. On a reimbursement the insurer pays the patient, so the hospital is owed nothing. */
export const receivable = (c: { status: string; payTo: string; approvedPaise: number; settledPaise: number; tdsPaise: number }) => (c.status === "APPROVED" && c.payTo === "HOSPITAL" ? stillDue(c) : 0);

// ───────────── the policy and what is left of it ─────────────

const istDate = (d = new Date()) => new Date(new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10));
export const today = () => istDate();
export const dayOf = (d: Date) => istDate(d);
const show = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function policyState(p: { active: boolean; validFrom: Date | null; validUntil: Date | null }, on: Date): "ACTIVE" | "EXPIRED" | "NOT_STARTED" | "STOPPED" | "NO_DATES" {
  if (!p.active) return "STOPPED";
  if (p.validUntil && on > p.validUntil) return "EXPIRED";
  if (p.validFrom && on < p.validFrom) return "NOT_STARTED";
  return p.validUntil ? "ACTIVE" : "NO_DATES";
}

/** How much of the sum insured one claim takes: `used` once the payer has answered, `held` while it is still being asked for. */
export function takes(c: { status: string; preauthRequestedPaise: number; preauthApprovedPaise: number; claimedPaise: number; approvedPaise: number; settledPaise: number; tdsPaise: number }): { used: number; held: number } {
  switch (c.status as ClaimStatus) {
    case "DRAFT": return { used: 0, held: c.claimedPaise || c.preauthRequestedPaise };
    case "PREAUTH_PENDING": case "PREAUTH_QUERY": return { used: 0, held: c.preauthRequestedPaise };
    case "PREAUTH_APPROVED": return { used: c.preauthApprovedPaise, held: 0 };
    case "ENHANCEMENT_PENDING": case "ENHANCEMENT_QUERY": return { used: c.preauthApprovedPaise, held: Math.max(0, c.preauthRequestedPaise - c.preauthApprovedPaise) };
    case "SUBMITTED": case "QUERY": return { used: 0, held: c.claimedPaise };
    case "APPROVED": case "APPEAL": return { used: c.approvedPaise, held: 0 };
    default: return { used: c.settledPaise + c.tdsPaise, held: 0 }; // over: only what was really paid
  }
}

type Policy = NonNullable<Awaited<ReturnType<TenantTx["patientPolicy"]["findUnique"]>>>;
/** What is left of the sum insured in this policy's period, over every claim in the hospital, whichever branch raised it. */
export async function policyRoom(tx: TenantTx, p: Policy, o: { lock?: boolean; except?: string } = {}) {
  const shared = p.floater ? { payerId: p.payerId, policyNo: p.policyNo, floater: true } : { id: p.id };
  if (o.lock) await tx.$queryRaw`SELECT id FROM hms.patient_policies WHERE id = ${p.id}::uuid OR (${p.floater} AND floater AND payer_id = ${p.payerId}::uuid AND policy_no = ${p.policyNo}) ORDER BY id FOR UPDATE`;
  const claims = await tx.claim.findMany({
    where: { policy: shared, ...(o.except ? { id: { not: o.except } } : {}), serviceDate: { ...(p.validFrom ? { gte: p.validFrom } : {}), ...(p.validUntil ? { lte: p.validUntil } : {}) } },
    select: { status: true, preauthRequestedPaise: true, preauthApprovedPaise: true, claimedPaise: true, approvedPaise: true, settledPaise: true, tdsPaise: true },
  });
  const usedPaise = claims.reduce((a, c) => a + takes(c).used, 0), heldPaise = claims.reduce((a, c) => a + takes(c).held, 0);
  return { sumInsuredPaise: p.sumInsuredPaise, usedPaise, heldPaise, leftPaise: p.sumInsuredPaise === null ? null : Math.max(0, p.sumInsuredPaise - usedPaise - heldPaise) };
}

/**
 * The checks before a payer is asked for money: the policy is this patient's, with this payer, running on the day of treatment, and has
 * enough left. An expired policy is always refused. Going past the sum insured, or on after the payer said "not eligible", takes a
 * written reason from someone who manages insurance, and the claim keeps the mark. The policy is locked, so two claims cannot both
 * take the last of it.
 */
export async function checkPolicy(tx: TenantTx, req: FastifyRequest, o: { policyId: string; patientId: string; payerId: string; serviceDate: Date; amountPaise: number; except?: string; opening?: boolean; reason?: string }): Promise<{ overLimit: boolean; overrideReason?: string; overrideBy?: string }> {
  const p = await tx.patientPolicy.findUnique({ where: { id: o.policyId }, include: { payer: true } });
  if (!p || p.patientId !== o.patientId || p.payerId !== o.payerId) throw httpError(400, "That policy is not this patient's with this payer");
  if (o.opening && !p.payer.active) throw httpError(409, `${p.payer.name} is switched off in your payer list`);
  const state = policyState(p, o.serviceDate);
  if (state === "STOPPED") throw httpError(409, `Policy ${p.policyNo} is marked as no longer in use`, { code: "POLICY_STOPPED" });
  if (state === "EXPIRED") throw httpError(409, `Policy ${p.policyNo} ended on ${show(p.validUntil!)}, before ${show(o.serviceDate)}. Update the policy if it was renewed`, { code: "POLICY_EXPIRED" });
  if (state === "NOT_STARTED") throw httpError(409, `Policy ${p.policyNo} starts on ${show(p.validFrom!)}, after ${show(o.serviceDate)}`, { code: "POLICY_NOT_STARTED" });
  const room = await policyRoom(tx, p, { lock: true, except: o.except });
  const last = await tx.eligibilityCheck.findFirst({ where: { policyId: p.id }, orderBy: { createdAt: "desc" } });
  const over = room.leftPaise !== null && o.amountPaise > room.leftPaise;
  const refused = !!o.opening && last?.result === "NOT_ELIGIBLE";
  if (!over && !refused) return { overLimit: false };
  const why = over ? `This asks for ${rupees(o.amountPaise)}, but only ${rupees(room.leftPaise!)} of the ${rupees(p.sumInsuredPaise!)} sum insured is left` : `The last eligibility check on ${show(last!.checkedOn)} said not eligible`;
  const reason = o.reason?.trim();
  if (!hasPermission(req, "insurance:manage")) throw httpError(409, `${why}. Someone who manages insurance has to approve it with a reason`, { code: over ? "SUM_INSURED" : "NOT_ELIGIBLE", leftPaise: room.leftPaise });
  if (!reason || reason.length < 5) throw httpError(409, `${why}. Write why you are going ahead`, { code: over ? "SUM_INSURED" : "NOT_ELIGIBLE", leftPaise: room.leftPaise, reasonNeeded: true });
  return { overLimit: over, overrideReason: reason, overrideBy: (req.user as { sub: string }).sub };
}

/** What the policy's own terms suggest the patient will bear. A guide for the desk; the payer decides, and nothing is posted from it. */
export function estimate(p: { deductiblePaise: number | null; copayPercent: number | null; sumInsuredPaise: number | null }, billPaise: number, leftPaise: number | null) {
  const deductiblePaise = Math.min(billPaise, p.deductiblePaise ?? 0);
  const copayPaise = Math.round(((billPaise - deductiblePaise) * (p.copayPercent ?? 0)) / 100);
  const payerPaise = Math.min(billPaise - deductiblePaise - copayPaise, leftPaise ?? Infinity);
  return { billPaise, deductiblePaise, copayPaise, payerPaise, patientPaise: billPaise - payerPaise };
}

export const nextClaimNo = (tx: TenantTx, tenantId: string) => paperNumber(tx, tenantId, "CLM");

// ───────────── the payer's papers ─────────────

export interface ChecklistItem { key: string; label: string; stage: "PREAUTH" | "CLAIM"; required: boolean }
export const checklistOf = (payer: { checklist: unknown }) => (Array.isArray(payer.checklist) ? (payer.checklist as ChecklistItem[]) : []);
export async function missingPapers(tx: TenantTx, claimId: string, payer: { checklist: unknown }, stage: "PREAUTH" | "CLAIM") {
  const have = new Set((await tx.claimDocument.findMany({ where: { claimId, removedAt: null, checklistKey: { not: null }, document: { removedAt: null } }, select: { checklistKey: true } })).map((d) => d.checklistKey));
  return checklistOf(payer).filter((i) => i.required && i.stage === stage && !have.has(i.key));
}

// ───────────── money ─────────────

/** What the payer did not allow, with the reasons. The parts must add up to the difference. */
export async function addDeductions(tx: TenantTx, o: { tenantId: string; claimId: string; kind: "DISALLOWED" | "SHORT_PAID" | "REJECTED"; totalPaise: number; parts?: { amountPaise: number; reason: string }[]; note?: string; by: string }) {
  if (o.totalPaise <= 0) return;
  const parts = o.parts?.length ? o.parts : o.note && o.note.length >= 3 ? [{ amountPaise: o.totalPaise, reason: o.note }] : [];
  if (parts.length === 0) throw httpError(400, `Say why ${rupees(o.totalPaise)} was not allowed`, { code: "REASON_REQUIRED" });
  const sum = parts.reduce((a, p) => a + p.amountPaise, 0);
  if (sum !== o.totalPaise) throw httpError(400, `The reasons add up to ${rupees(sum)}, but ${rupees(o.totalPaise)} was not allowed`);
  await tx.claimDeduction.createMany({ data: parts.map((p) => ({ tenantId: o.tenantId, claimId: o.claimId, kind: o.kind, amountPaise: p.amountPaise, reason: p.reason, createdBy: o.by })) });
}

export const undecided = (d: { amountPaise: number; patientPaise: number; writtenOffPaise: number; recoveredPaise: number }) => d.amountPaise - d.patientPaise - d.writtenOffPaise - d.recoveredPaise;

/** On an allowed appeal or a resubmission, the deductions give back what is being paid after all: undecided parts first, then the patient's. */
export async function recoverDeductions(tx: TenantTx, claimId: string, amountPaise: number) {
  let left = amountPaise;
  for (const from of ["undecided", "patient"] as const) for (const d of await tx.claimDeduction.findMany({ where: { claimId }, orderBy: { createdAt: "asc" } })) {
    const take = Math.min(left, from === "undecided" ? undecided(d) : d.patientPaise);
    if (take <= 0) continue;
    await tx.claimDeduction.update({ where: { id: d.id }, data: { recoveredPaise: d.recoveredPaise + take, ...(from === "patient" ? { patientPaise: d.patientPaise - take } : {}) } });
    left -= take;
  }
  if (left > 0) throw httpError(409, `${rupees(left)} of this has already been written off, so it cannot be claimed again`);
}
/** What can still be asked for again: everything not paid and not written off. */
export async function contestable(tx: TenantTx, claimId: string) {
  return (await tx.claimDeduction.findMany({ where: { claimId } })).reduce((a, d) => a + undecided(d) + d.patientPaise, 0);
}

export interface Settlement { amountPaise: number; tdsPaise: number; reference: string; receivedOn: Date; remittanceId?: string; final?: boolean; reasons?: { amountPaise: number; reason: string }[]; note?: string }
/**
 * Records money received on a claim and puts it on the patient's bill. The claim must be locked. The same reference with the same amounts
 * is a repeat and changes nothing; with other amounts it is refused. `final` means the payer will send no more: the rest needs a reason.
 */
export async function settleClaim(tx: TenantTx, c: Claim, s: Settlement, by: string): Promise<{ claim: Omit<Claim, "payer">; duplicate: boolean; advancePaise: number }> {
  const reference = cleanRef(s.reference);
  const before = await tx.claimSettlement.findUnique({ where: { tenantId_claimId_reference: { tenantId: c.tenantId, claimId: c.id, reference } } });
  if (before) {
    if (before.amountPaise === s.amountPaise && before.tdsPaise === s.tdsPaise && (before.remittanceId ?? undefined) === s.remittanceId) return { claim: c, duplicate: true, advancePaise: 0 };
    throw httpError(409, `${reference} is already recorded on ${c.claimNo} for ${rupees(before.amountPaise)}${before.tdsPaise ? ` and ${rupees(before.tdsPaise)} tax` : ""}`);
  }
  if (c.status !== "APPROVED") throw httpError(409, `${c.claimNo} is ${words(c.status)}, so money cannot be recorded on it`);
  const total = s.amountPaise + s.tdsPaise, left = stillDue(c) - total;
  if (total <= 0) throw httpError(400, "Enter the amount received");
  if (left < 0) throw httpError(409, `Only ${rupees(stillDue(c))} is still due on ${c.claimNo}`);
  let advancePaise = 0;
  if (c.payTo === "HOSPITAL") {
    if (!c.invoiceId) throw httpError(409, "There is no bill to put the money on");
    ({ advancePaise } = await receiveFromPayer(tx, { tenantId: c.tenantId, invoiceId: c.invoiceId, amountPaise: s.amountPaise, tdsPaise: s.tdsPaise, method: "INSURANCE", reference: `${c.claimNo} ${reference}`, payer: c.payer.name, by }));
  }
  await tx.claimSettlement.create({ data: { tenantId: c.tenantId, claimId: c.id, remittanceId: s.remittanceId, reference, amountPaise: s.amountPaise, tdsPaise: s.tdsPaise, advancePaise, receivedOn: s.receivedOn, byId: by } });
  const done = left === 0 || !!s.final;
  if (left > 0 && s.final) await addDeductions(tx, { tenantId: c.tenantId, claimId: c.id, kind: "SHORT_PAID", totalPaise: left, parts: s.reasons, note: s.note, by });
  const claim = await tx.claim.update({ where: { id: c.id }, data: { settledPaise: c.settledPaise + s.amountPaise, tdsPaise: c.tdsPaise + s.tdsPaise, status: done ? "SETTLED" : "APPROVED", ...(done ? { closedAt: new Date() } : {}), ...(left > 0 && s.final ? { disallowedPaise: c.disallowedPaise + left } : {}) } });
  const bits = [`${rupees(s.amountPaise)} received, ref ${reference}`, s.tdsPaise ? `${rupees(s.tdsPaise)} tax deducted` : "", advancePaise ? `${rupees(advancePaise)} put in the patient's deposit` : "", left > 0 && s.final ? `${rupees(left)} short, no more expected` : "", s.note ?? ""];
  await tx.claimEvent.create({ data: { tenantId: c.tenantId, claimId: c.id, status: claim.status, amountPaise: s.amountPaise, note: bits.filter(Boolean).join(". "), byId: by } });
  return { claim, duplicate: false, advancePaise };
}

/** Who bears an amount the payer did not pay. The patient's part simply stays on the bill; a write-off closes that much of it. */
export async function decideDeduction(tx: TenantTx, c: Claim, o: { deductionId: string; bearer: "PATIENT" | "WRITE_OFF"; amountPaise?: number; reason: string; by: string; allowed?: (amountPaise: number) => Promise<void> }) {
  const d = await tx.claimDeduction.findFirst({ where: { id: o.deductionId, claimId: c.id } });
  if (!d) throw httpError(404, "That amount is not on this claim");
  if (c.status === "APPEAL") throw httpError(409, "This claim is under appeal. Decide once the payer has answered");
  // What was put on the patient can still be written off later; the other way round needs a new bill.
  const open = undecided(d) + (o.bearer === "WRITE_OFF" ? d.patientPaise : 0);
  const amount = o.amountPaise ?? open;
  if (open <= 0) throw httpError(409, "This amount has already been decided");
  if (amount > open) throw httpError(409, `Only ${rupees(open)} is left to decide`);
  await o.allowed?.(amount); // a limit on write-offs looks at what is really written off, also when no amount was typed
  if (o.bearer === "WRITE_OFF") {
    if (!c.invoiceId || c.payTo !== "HOSPITAL") throw httpError(409, "There is no hospital bill to write this off from");
    await addCredit(tx, { tenantId: c.tenantId, invoiceId: c.invoiceId, kind: "WRITE_OFF", amountPaise: amount, reason: o.reason, reference: c.claimNo, by: o.by });
  }
  const fromPatient = o.bearer === "WRITE_OFF" ? Math.max(0, amount - undecided(d)) : 0;
  await tx.claimDeduction.update({ where: { id: d.id }, data: { ...(o.bearer === "PATIENT" ? { patientPaise: d.patientPaise + amount } : { writtenOffPaise: d.writtenOffPaise + amount, patientPaise: d.patientPaise - fromPatient }), decidedBy: o.by, decidedAt: new Date() } });
  await tx.claimEvent.create({ data: { tenantId: c.tenantId, claimId: c.id, status: c.status, amountPaise: amount, note: `${o.bearer === "PATIENT" ? "Patient to pay" : "Written off"}: ${o.reason}`, byId: o.by } });
}

// ───────────── reading ─────────────

/** Where a claim sits on the desk's worklist. */
export type Stage = "preauth" | "queries" | "admitted" | "to_submit" | "with_payer" | "money" | "decide" | "done";
export function stageOf(c: { status: string; invoiceId: string | null; admission?: { invoiceId: string | null } | null; toDecide?: boolean }): Stage {
  switch (c.status as ClaimStatus) {
    case "PREAUTH_PENDING": case "ENHANCEMENT_PENDING": return "preauth";
    case "PREAUTH_QUERY": case "ENHANCEMENT_QUERY": case "QUERY": return "queries";
    case "PREAUTH_APPROVED": return c.invoiceId || c.admission?.invoiceId ? "to_submit" : "admitted";
    case "DRAFT": return "to_submit";
    case "SUBMITTED": case "APPEAL": return "with_payer";
    case "APPROVED": return "money";
    case "REJECTED": case "PREAUTH_REJECTED": return "decide";
    case "SETTLED": return c.toDecide ? "decide" : "done";
    default: return "done";
  }
}
