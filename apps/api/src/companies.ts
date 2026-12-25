import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { TenantTx } from "@hms/db";
import { hasPermission } from "./authz";
import { CLAIM_OVER, lockInvoice, receiveFromPayer, rupees } from "./credits";
import { dueOn } from "./billing";
import { today } from "./claims";
import { companyRef } from "./deposits";
import { getMoneySettings, lockPatientMoney } from "./money";
import { paperNumber } from "./tax";
import { httpError } from "./util";

type LineKind = "CONSULTATION" | "CARD_ISSUE" | "CARD_PLAN" | "SERVICE" | "MEDICINE" | "LAB" | "OTHER";
export interface CompanyLine { feeItemId?: string; kind: LineKind; description: string; quantity: number; unitPaise: number }

/** Which employee the bill is for, and how much of it the company takes. */
export const companyShare = {
  memberId: z.string({ error: "Choose the employee or dependant" }).uuid(), sharePaise: z.number().int().min(1).max(1_000_000_000).optional(), sharePercent: z.number().int().min(0).max(100).optional(),
  letterNo: z.string().trim().max(60).optional(), letterDocumentId: z.string().uuid().optional(), overrideReason: z.string().trim().max(300).optional(),
};
export const companyShareInput = z.object({ accountId: z.string().uuid(), ...companyShare });

/** Takes the account for this transaction, so two bills cannot both use the last of a company's credit. */
export async function lockAccount(tx: TenantTx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.company_accounts WHERE id = ${id}::uuid FOR UPDATE`;
  if (!rows.length) throw httpError(404, "Company not found");
  return tx.companyAccount.findUniqueOrThrow({ where: { id }, include: { payer: true } });
}

/** What the company owes now: every open share, billed on a statement or not, in every branch. */
export async function companyOwes(tx: TenantTx, accountId: string) {
  const s = await tx.companyCharge.aggregate({ where: { accountId, status: "OPEN" }, _sum: { sharePaise: true, receivedPaise: true, writtenOffPaise: true } });
  return (s._sum.sharePaise ?? 0) - (s._sum.receivedPaise ?? 0) - (s._sum.writtenOffPaise ?? 0);
}

/** Lines at the prices agreed with the company. A price for the item itself wins over a discount on its kind; anything not agreed keeps the list price. */
export async function contractLines(tx: TenantTx, accountId: string, lines: CompanyLine[], /** Care already given is billed even if its item has left the price list since. */ given = false) {
  const rates = await tx.companyRate.findMany({ where: { accountId } });
  const items = new Map((await tx.feeItem.findMany({ where: { id: { in: lines.flatMap((l) => (l.feeItemId ? [l.feeItemId] : [])) }, ...(given ? {} : { active: true }) } })).map((f) => [f.id, f]));
  return lines.map((l) => {
    const item = l.feeItemId ? items.get(l.feeItemId) : undefined;
    if (l.feeItemId && !item) throw httpError(404, `${l.description} is no longer on the price list`);
    const listPaise = item?.pricePaise ?? l.unitPaise, kind = item?.kind ?? l.kind;
    const r = rates.find((x) => x.feeItemId && x.feeItemId === item?.id) ?? rates.find((x) => x.lineKind === kind);
    return { feeItemId: item?.id, kind, description: l.description, quantity: l.quantity, listPaise, unitPaise: !r ? listPaise : r.fixedPaise ?? Math.round((listPaise * (100 - r.discountPercent!)) / 100), agreed: !!r };
  });
}

/** Puts a company's part of a bill on its account. The bill keeps its total and stays the only record of revenue. */
export async function billToCompany(tx: TenantTx, req: FastifyRequest, o: { accountId: string; invoiceId: string; memberId?: string; sharePaise?: number; sharePercent?: number; letterNo?: string; letterDocumentId?: string; overrideReason?: string }) {
  const tenantId = (req.user as { tid: string }).tid, by = (req.user as { sub: string }).sub;
  // The patient's money first, as everywhere: a payment being taken at the desk must not use up the part the company is about to take.
  await lockPatientMoney(tx, tenantId, (await tx.invoice.findFirst({ where: { id: o.invoiceId }, select: { patientId: true } }))?.patientId);
  await lockInvoice(tx, o.invoiceId);
  const a = await lockAccount(tx, o.accountId);
  if (!a.payer.active) throw httpError(409, `${a.payer.name} is switched off in your payer list`);
  if (a.contractFrom && today() < a.contractFrom) throw httpError(409, `The contract with ${a.payer.name} has not started yet`);
  if (a.contractTo && today() > a.contractTo) throw httpError(409, `The contract with ${a.payer.name} has ended. Renew it on the company's page, or bill the patient`);
  const inv = await tx.invoice.findFirst({ where: { id: o.invoiceId, branchId: { in: req.access!.branchIds } } });
  if (!inv) throw httpError(404, "Invoice not found");
  if (!inv.patientId) throw httpError(400, "A counter sale without a patient record cannot be billed to a company");
  const due = dueOn(inv);
  if (inv.status === "VOID" || inv.status === "REFUNDED" || due <= 0) throw httpError(409, "Nothing is open on this bill");
  if (await tx.claim.count({ where: { invoiceId: inv.id, status: { notIn: CLAIM_OVER } } })) throw httpError(409, "This bill is on an insurance claim");
  if (await tx.companyCharge.count({ where: { invoiceId: inv.id, status: "OPEN" } })) throw httpError(409, "This bill is already billed to a company");

  const m = o.memberId ? await tx.companyMember.findFirst({ where: { id: o.memberId, accountId: a.id } }) : null;
  if (!m) throw httpError(400, `Choose the employee or dependant on ${a.payer.name}'s list`);
  if (!m.active || (m.validUntil && m.validUntil < today())) throw httpError(409, `${m.fullName} is no longer covered by ${a.payer.name}`);
  if (m.employeeId && !a.coversDependants) throw httpError(409, `${a.payer.name} does not cover dependants`);
  if (m.patientId && m.patientId !== inv.patientId) throw httpError(409, `${m.fullName} (${m.employeeNo}) is linked to another patient`);
  if (!m.patientId) await tx.companyMember.update({ where: { id: m.id }, data: { patientId: inv.patientId } });
  if (a.needsLetter && !o.letterNo && !o.letterDocumentId) throw httpError(400, `${a.payer.name} needs an authorisation letter. Enter its number or attach it`, { code: "LETTER_NEEDED" });
  if (o.letterDocumentId && !(await tx.patientDocument.findFirst({ where: { id: o.letterDocumentId, patientId: inv.patientId, removedAt: null } }))) throw httpError(404, "That letter is not in this patient's documents");

  const share = o.sharePaise ?? Math.round((inv.totalPaise * (o.sharePercent ?? m.companyPercent ?? a.companyPercent)) / 100);
  if (share <= 0) throw httpError(400, "The company's part is nothing, so there is no need to bill it");
  if (share > due) throw httpError(400, `The company's part cannot be more than the ${rupees(due)} still open on the bill`);
  const owes = await companyOwes(tx, a.id);
  const over = a.creditLimitPaise !== null && owes + share > a.creditLimitPaise;
  const reason = o.overrideReason?.trim();
  if (over) {
    const why = `${a.payer.name} already owes ${rupees(owes)}. With this bill it goes past its limit of ${rupees(a.creditLimitPaise!)}`;
    if (!hasPermission(req, "insurance:manage")) throw httpError(409, `${why}. Someone who manages company accounts has to approve it with a reason`, { code: "CREDIT_LIMIT" });
    if (!reason || reason.length < 5) throw httpError(409, `${why}. Write why you are going ahead`, { code: "CREDIT_LIMIT", reasonNeeded: true });
  }
  const c = await tx.companyCharge.create({ data: {
    tenantId, branchId: inv.branchId, accountId: a.id, memberId: m.id, patientId: inv.patientId, invoiceId: inv.id, sharePaise: share, buyerName: a.payer.name, buyerGstin: a.gstin, letterNo: o.letterNo, letterDocumentId: o.letterDocumentId, overLimit: over, overrideReason: over ? reason : undefined, createdBy: by,
  } }).catch((e) => { if ((e as { code?: string }).code === "P2002") throw httpError(409, "This bill is already billed to a company"); throw e; });
  await tx.auditLog.create({ data: { tenantId, actorIdentityId: by, action: "company.bill", entity: "invoice", entityId: inv.id, meta: { company: a.payer.name, sharePaise: share, overLimit: over, reason: over ? reason : undefined } } });
  return c;
}

/** The law on cash (packages/db/src/money.ts) counts the company as one person: everything it hands over in a day, whichever patients it is for. */
export async function checkCompanyCash(tx: TenantTx, o: { tenantId: string; accountId: string; amountPaise: number }) {
  const s = await getMoneySettings(tx, o.tenantId);
  if (!s.cashLimitOn) return;
  const from = new Date(Math.floor((Date.now() + 19_800_000) / 86_400_000) * 86_400_000 - 19_800_000);
  const had = (await tx.companyReceipt.aggregate({ where: { accountId: o.accountId, method: "CASH", createdAt: { gte: from } }, _sum: { amountPaise: true } }))._sum.amountPaise ?? 0;
  if (had + o.amountPaise >= s.cashLimitPaise) throw httpError(409, `Cash of ${rupees(s.cashLimitPaise)} or more cannot be taken from one company in a day.${had ? ` ${rupees(had)} has already come today.` : ""} Take it by bank transfer or account payee cheque.`, { code: "CASH_LIMIT", limitPaise: s.cashLimitPaise, alreadyPaise: had });
}

export const chargeDue = (c: { sharePaise: number; receivedPaise: number; writtenOffPaise: number }) => c.sharePaise - c.receivedPaise - c.writtenOffPaise;

/** The open bills of these Indian calendar days that are on no statement yet, oldest first: what a statement made now would hold. */
export async function statementCharges(tx: TenantTx, o: { accountId: string; branchId: string; from: Date; to: Date }) {
  const from = new Date(o.from.getTime() - 5.5 * 3600_000), until = new Date(o.to.getTime() + 18.5 * 3600_000);
  return (await tx.companyCharge.findMany({ where: { accountId: o.accountId, branchId: o.branchId, status: "OPEN", statementLines: { none: { live: true } }, invoice: { createdAt: { gte: from, lt: until }, status: { notIn: ["VOID", "REFUNDED"] } } }, include: { invoice: { select: { createdAt: true } } } }))
    .filter((c) => chargeDue(c) > 0).sort((x, y) => x.invoice.createdAt.getTime() - y.invoice.createdAt.getTime());
}

/** One statement for a period: every open share on bills of those days in this branch that is not on a statement already. */
export async function issueStatement(tx: TenantTx, o: { tenantId: string; branchId: string; accountId: string; from: Date; to: Date; by: string }) {
  const a = await lockAccount(tx, o.accountId);
  const charges = await statementCharges(tx, { ...o, accountId: a.id });
  if (charges.length === 0) throw httpError(409, "There are no bills in these days that are not already on a statement");
  const s = await tx.companyStatement.create({ data: {
    tenantId: o.tenantId, branchId: o.branchId, accountId: a.id, statementNo: await paperNumber(tx, o.tenantId, "CST"), fromDate: o.from, toDate: o.to, dueOn: new Date(today().getTime() + a.payer.creditDays * 86_400_000),
    totalPaise: charges.reduce((x, c) => x + chargeDue(c), 0), issuedBy: o.by,
  } });
  await tx.companyStatementLine.createMany({ data: charges.map((c) => ({ tenantId: o.tenantId, statementId: s.id, chargeId: c.id, amountPaise: chargeDue(c) })) });
  return s;
}

/**
 * Spreads what is unmatched on a receipt over the company's bills, oldest first (one statement's bills when it was paid against that
 * statement). Money and deducted tax land on the patient bills themselves, so each rupee is counted once, on the day it is matched.
 */
export async function allocateReceipt(tx: TenantTx, o: { tenantId: string; receiptId: string; statementId?: string; branchIds: string[]; by: string }) {
  const locked = await tx.$queryRaw<{ id: string; account_id: string }[]>`SELECT id, account_id FROM hms.company_receipts WHERE id = ${o.receiptId}::uuid AND branch_id = ANY(${o.branchIds}::uuid[]) FOR UPDATE`;
  if (!locked.length) throw httpError(404, "Receipt not found");
  const a = await lockAccount(tx, locked[0]!.account_id);
  const r = await tx.companyReceipt.findUniqueOrThrow({ where: { id: o.receiptId } });
  if (r.chequeStatus === "BOUNCED") throw httpError(409, "The bank returned this cheque, so there is no money to match");
  if (o.statementId && !(await tx.companyStatement.findFirst({ where: { id: o.statementId, accountId: a.id, status: "ISSUED", branchId: { in: o.branchIds } } }))) throw httpError(404, "Statement not found");
  const charges = (await tx.companyCharge.findMany({ where: { accountId: a.id, branchId: r.branchId, status: "OPEN", ...(o.statementId ? { statementLines: { some: { live: true, statementId: o.statementId } } } : {}) }, include: { invoice: { select: { createdAt: true, invoiceNo: true } } } }))
    .filter((c) => chargeDue(c) > 0).sort((x, y) => x.invoice.createdAt.getTime() - y.invoice.createdAt.getTime() || x.id.localeCompare(y.id));
  let money = r.amountPaise - r.matchedPaise, tds = r.tdsPaise - r.matchedTdsPaise;
  const start = { money, tds };
  for (const c of charges) {
    if (money + tds <= 0) break;
    const due = chargeDue(c), t = Math.min(tds, due), m = Math.min(money, due - t);
    const got = await receiveFromPayer(tx, { tenantId: o.tenantId, invoiceId: c.invoiceId, amountPaise: m, tdsPaise: t, method: r.method as Exclude<typeof r.method, "ADVANCE">, reference: companyRef({ ...r, account: a }), payer: a.payer.name, by: o.by });
    await tx.companyCharge.update({ where: { id: c.id }, data: { receivedPaise: c.receivedPaise + m + t } });
    await tx.companyAllocation.create({ data: { tenantId: o.tenantId, receiptId: r.id, chargeId: c.id, paymentId: got.paymentId, amountPaise: m, tdsPaise: t } });
    money -= m; tds -= t;
  }
  return tx.companyReceipt.update({ where: { id: r.id }, data: { matchedPaise: r.matchedPaise + start.money - money, matchedTdsPaise: r.matchedTdsPaise + start.tds - tds } });
}
