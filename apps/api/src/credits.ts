import type { TenantTx } from "@hms/db";
import { createPatientAdvance, dueOn, recordPayment } from "./billing";
import { lockPatientMoney } from "./money";
import { releaseUses } from "./packages";
import { httpError } from "./util";

export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
/** The same UTR typed with a space or in small letters is still the same UTR. */
export const cleanRef = (s: string) => s.trim().replace(/\s+/g, " ").toUpperCase();

/**
 * Settles part of a bill without money arriving: goods that came back before they were paid for, tax the payer deducted, or an amount the hospital
 * gives up. It is kept apart from payments, so it never shows as collected and can never be refunded. The only place credited_paise moves; the rows
 * of a bill add up to it. A credit note, where goods came back, is written by the caller.
 */
export async function addCredit(tx: TenantTx, o: { tenantId: string; invoiceId: string; kind: "TDS" | "WRITE_OFF" | "RETURN"; amountPaise: number; reason: string; reference?: string; by: string }) {
  const goods = o.kind === "RETURN";
  const done = await tx.$executeRaw`UPDATE hms.invoices SET credited_paise = credited_paise + ${o.amountPaise}, status = CASE
      WHEN paid_paise + credited_paise + ${o.amountPaise} < total_paise THEN CASE WHEN ${goods} THEN status ELSE 'PARTIAL'::hms."InvoiceStatus" END
      WHEN ${goods} AND paid_paise - refunded_paise <= 0 THEN 'REFUNDED'::hms."InvoiceStatus" ELSE 'PAID'::hms."InvoiceStatus" END
    WHERE id = ${o.invoiceId}::uuid AND status NOT IN ('VOID', 'REFUNDED') AND paid_paise + credited_paise + ${o.amountPaise} <= total_paise`;
  if (done === 0) {
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: o.invoiceId } });
    throw httpError(409, inv.status === "VOID" || inv.status === "REFUNDED" ? `Bill ${inv.invoiceNo} is ${inv.status.toLowerCase()}` : `Only ${rupees(dueOn(inv))} is still open on bill ${inv.invoiceNo}`);
  }
  await tx.invoiceCredit.create({ data: { tenantId: o.tenantId, invoiceId: o.invoiceId, kind: o.kind, amountPaise: o.amountPaise, reason: o.reason, reference: o.reference, byId: o.by } });
  if (goods) await trimCompanyShare(tx, o.invoiceId);
}

/** After goods came back or money was refunded, a company is not asked for more than the bill still needs. */
export async function trimCompanyShare(tx: TenantTx, invoiceId: string) {
  const c = await tx.companyCharge.findFirst({ where: { invoiceId, status: "OPEN" }, include: { invoice: true } });
  if (!c) return;
  const due = Math.max(0, dueOn(c.invoice)), settled = c.receivedPaise + c.writtenOffPaise;
  if (c.sharePaise - settled > due) await tx.companyCharge.update({ where: { id: c.id }, data: { sharePaise: settled + due } });
}

/**
 * Puts money from an insurer or a company on a patient's bill, with the tax it deducted. If the patient has already paid part of what
 * the payer now covers, the bill cannot take it: that much goes to the patient's deposit, from where it can be used or handed back.
 */
export async function receiveFromPayer(tx: TenantTx, o: { tenantId: string; invoiceId: string; amountPaise: number; tdsPaise: number; method: "INSURANCE" | "BANK_TRANSFER" | "CHEQUE" | "UPI" | "CARD" | "CASH"; reference: string; payer: string; by: string }): Promise<{ advancePaise: number; paymentId?: string }> {
  const at = await tx.invoice.findUnique({ where: { id: o.invoiceId }, select: { patientId: true } });
  if (!at) throw httpError(404, "Bill not found");
  await lockPatientMoney(tx, o.tenantId, at.patientId);
  await lockInvoice(tx, o.invoiceId);
  const row = await tx.invoice.findUniqueOrThrow({ where: { id: o.invoiceId } });
  const inv = { invoice_no: row.invoiceNo, status: row.status, due: dueOn(row), patient_id: row.patientId };
  if (inv.status === "VOID" || inv.status === "REFUNDED") throw httpError(409, `Bill ${inv.invoice_no} is ${inv.status.toLowerCase()}, so money cannot be put on it`);
  if (o.tdsPaise > inv.due) throw httpError(409, `Only ${rupees(inv.due)} is still open on bill ${inv.invoice_no}, less than the tax deducted`);
  if (o.tdsPaise > 0) await addCredit(tx, { tenantId: o.tenantId, invoiceId: o.invoiceId, kind: "TDS", amountPaise: o.tdsPaise, reason: `Tax deducted by ${o.payer}`, reference: o.reference, by: o.by });
  const onBill = Math.min(o.amountPaise, inv.due - o.tdsPaise);
  const pay = onBill > 0 ? await recordPayment(tx, o.tenantId, o.invoiceId, { amountPaise: onBill, method: o.method, reference: o.reference, receivedBy: o.by, fromPayer: true }) : null;
  const over = o.amountPaise - onBill;
  if (over > 0) {
    if (!inv.patient_id) throw httpError(409, `Bill ${inv.invoice_no} has only ${rupees(onBill)} open`);
    await createPatientAdvance(tx, { tenantId: o.tenantId, branchId: row.branchId, patientId: inv.patient_id, amountPaise: over, method: o.method, reference: o.reference, notes: `${o.payer} paid for bill ${inv.invoice_no}, which the patient had already paid`, receivedBy: o.by });
  }
  return { advancePaise: over, paymentId: pay?.id };
}

/** Holds a bill still while someone decides who it belongs to, so it cannot be voided or handed to a second payer at the same moment. */
export const lockInvoice = (tx: TenantTx, id: string) => tx.$queryRaw`SELECT id FROM hms.invoices WHERE id = ${id}::uuid FOR UPDATE`;

/** Claims in these states no longer hold their bill. */
export const CLAIM_OVER = ["CLOSED", "REJECTED", "PREAUTH_REJECTED"];

type Bill = { id: string; totalPaise: number; paidPaise: number; creditedPaise: number; status: string };
export interface WhoPays {
  company: { chargeId: string; accountId: string; name: string; gstin: string | null; sharePaise: number; receivedPaise: number; duePaise: number; statement: { id: string; no: string } | null } | null;
  claim: { id: string; claimNo: string; payer: string; status: string; payTo: string; /** What the insurer has agreed to, or has been asked for, and has not paid yet. */ expectedPaise: number } | null;
  credits: { id: string; kind: string; amountPaise: number; reason: string; reference: string | null; createdAt: Date }[];
  /** What is left for the patient to pay once the company's part is taken out. */
  patientDuePaise: number;
}

/** What the hospital waits for from the insurer on a claim: what it was asked for until it answers, then what it allowed. Nothing when it pays the patient. */
export const fromInsurer = (c: { status: string; payTo: string; preauthApprovedPaise: number; claimedPaise: number; approvedPaise: number; settledPaise: number; tdsPaise: number }) =>
  c.payTo !== "HOSPITAL" || ["DRAFT", "SETTLED", ...CLAIM_OVER].includes(c.status) ? 0 : ["APPROVED", "APPEAL"].includes(c.status) ? Math.max(0, c.approvedPaise - c.settledPaise - c.tdsPaise) : c.claimedPaise || c.preauthApprovedPaise;

/** Who a bill is waiting for. The bill keeps one total; this says how it divides. */
export async function whoPays(tx: TenantTx, inv: Bill): Promise<WhoPays> {
  const ch = await tx.companyCharge.findFirst({ where: { invoiceId: inv.id, status: "OPEN" }, include: { statementLines: { where: { live: true }, include: { statement: { select: { id: true, statementNo: true } } } } } });
  const c = await tx.claim.findFirst({ where: { OR: [{ invoiceId: inv.id }, { invoiceId: null, admission: { invoiceId: inv.id } }], status: { notIn: CLAIM_OVER } }, include: { payer: { select: { name: true } } }, orderBy: { createdAt: "desc" } });
  const credits = await tx.invoiceCredit.findMany({ where: { invoiceId: inv.id }, orderBy: { createdAt: "asc" }, select: { id: true, kind: true, amountPaise: true, reason: true, reference: true, createdAt: true } });
  const duePaise = ch ? ch.sharePaise - ch.receivedPaise - ch.writtenOffPaise : 0;
  const s = ch?.statementLines[0]?.statement;
  return {
    company: ch ? { chargeId: ch.id, accountId: ch.accountId, name: ch.buyerName, gstin: ch.buyerGstin, sharePaise: ch.sharePaise, receivedPaise: ch.receivedPaise, duePaise, statement: s ? { id: s.id, no: s.statementNo } : null } : null,
    claim: c ? { id: c.id, claimNo: c.claimNo, payer: c.payer.name, status: c.status, payTo: c.payTo, expectedPaise: fromInsurer(c) } : null,
    credits, patientDuePaise: Math.max(0, dueOn(inv) - duePaise),
  };
}

/** What companies still owe on these bills, so a patient's balance does not include it. */
export async function companyDue(tx: TenantTx, invoiceIds: string[]): Promise<Map<string, number>> {
  const rows = invoiceIds.length ? await tx.companyCharge.findMany({ where: { invoiceId: { in: invoiceIds }, status: "OPEN" }, select: { invoiceId: true, sharePaise: true, receivedPaise: true, writtenOffPaise: true } }) : [];
  return new Map(rows.map((r) => [r.invoiceId, r.sharePaise - r.receivedPaise - r.writtenOffPaise]));
}

/** Open bills with what the patient owes on each, a company's part left out. */
export async function withPatientDue<T extends { id: string; totalPaise: number; paidPaise: number; creditedPaise: number }>(tx: TenantTx, bills: T[]): Promise<(T & { duePaise: number })[]> {
  const theirs = await companyDue(tx, bills.map((b) => b.id));
  return bills.map((b) => ({ ...b, duePaise: Math.max(0, dueOn(b) - (theirs.get(b.id) ?? 0)) }));
}

/** The desk may collect the patient's part only: the company's part is received against the company. */
export async function assertPatientPart(tx: TenantTx, inv: Bill, amountPaise: number) {
  const w = await whoPays(tx, inv);
  if (w.company && amountPaise > w.patientDuePaise) throw httpError(409, `${rupees(w.company.duePaise)} of this bill is for ${w.company.name} to pay. The patient owes ${rupees(w.patientDuePaise)}`);
}

/**
 * Before a bill is voided: refuses while a claim, a statement or a package that was sold with it rests on it. Lets go of a company's share that is not
 * yet on a statement, of what packages covered on it, and of a package that was only added to the final bill of a stay.
 */
export async function releaseForVoid(tx: TenantTx, o: { invoiceId: string; by?: string }) {
  await lockInvoice(tx, o.invoiceId);
  const c = await tx.claim.findFirst({ where: { invoiceId: o.invoiceId, status: { notIn: CLAIM_OVER } }, select: { claimNo: true } });
  if (c) throw httpError(409, `This bill is on claim ${c.claimNo}. Close the claim first`);
  const gone = await tx.invoiceCredit.findFirst({ where: { invoiceId: o.invoiceId, kind: { in: ["TDS", "WRITE_OFF"] } }, select: { kind: true } });
  if (gone) throw httpError(409, gone.kind === "TDS" ? "A payer has deducted tax on this bill, so it cannot be voided" : "Part of this bill was written off, so it cannot be voided");
  const p = await tx.patientPackage.findFirst({ where: { invoiceId: o.invoiceId, status: "ACTIVE", billing: "NOW" }, select: { saleNo: true } });
  if (p) throw httpError(409, `This bill is for package ${p.saleNo}. Cancel the package instead`);
  await tx.patientPackage.updateMany({ where: { invoiceId: o.invoiceId, status: "ACTIVE", billing: "AT_DISCHARGE" }, data: { invoiceId: null } });
  await releaseUses(tx, { invoiceId: o.invoiceId }, o.by, "The bill was voided");
  const ch = await tx.companyCharge.findFirst({ where: { invoiceId: o.invoiceId, status: "OPEN" }, include: { statementLines: { where: { live: true }, include: { statement: { select: { statementNo: true } } } } } });
  if (!ch) return;
  await tx.$queryRaw`SELECT id FROM hms.company_accounts WHERE id = ${ch.accountId}::uuid FOR UPDATE`;
  if (await tx.companyStatementLine.count({ where: { chargeId: ch.id, live: true } }) !== ch.statementLines.length) throw httpError(409, "This bill has just gone out on a company statement");
  if (ch.statementLines[0]) throw httpError(409, `This bill is on company statement ${ch.statementLines[0].statement.statementNo}. Cancel the statement first`);
  await tx.companyCharge.update({ where: { id: ch.id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledBy: o.by, cancelReason: "The bill was voided" } });
}
