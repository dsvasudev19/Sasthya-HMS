import type { TenantTx } from "@hms/db";
import type { Method } from "./billing";
import { lockPatientMoney } from "./money";
import { paperNumber } from "./tax";
import { httpError } from "./util";

const rs = (p: number) => `Rs ${(p / 100).toLocaleString("en-IN")}`;

const lockAdvance = async (tx: TenantTx, tenantId: string, id: string, branchIds: string[]) => {
  const at = await tx.patientAdvance.findFirst({ where: { id, branchId: { in: branchIds } }, select: { patientId: true } });
  if (!at) throw httpError(404, "Deposit not found");
  await lockPatientMoney(tx, tenantId, at.patientId);
  await tx.$queryRaw`SELECT id FROM hms.patient_advances WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
  return tx.patientAdvance.findUniqueOrThrow({ where: { id } });
};

/** Gives back the unused part of a deposit. The balance check is part of the update; the voucher can never be changed afterwards. */
export async function refundAdvance(tx: TenantTx, o: { tenantId: string; advanceId: string; branchIds: string[]; amountPaise: number; method: Method; reason: string; otherMethodReason?: string; unclearedOk?: boolean; reference?: string; by: string }) {
  const a = await lockAdvance(tx, o.tenantId, o.advanceId, o.branchIds);
  if (o.amountPaise > a.balancePaise) throw httpError(409, a.balancePaise > 0 ? `Only ${rs(a.balancePaise)} of this deposit is unused` : "Nothing is left of this deposit");
  if (o.method !== a.method && (o.otherMethodReason?.length ?? 0) < 5) throw httpError(409, "Return the deposit the way it was paid, or say why it is returned another way.", { code: "OTHER_METHOD", paidBy: { [a.method]: a.balancePaise } });
  if (a.chequeStatus === "PENDING" && !o.unclearedOk) throw httpError(409, "The cheque for this deposit has not cleared yet. Wait for the bank, or confirm that you are refunding before it clears.", { code: "CHEQUE_NOT_CLEARED" });
  const rows = await tx.$executeRaw`UPDATE hms.patient_advances SET balance_paise = balance_paise - ${o.amountPaise}, refunded_paise = refunded_paise + ${o.amountPaise} WHERE id = ${a.id}::uuid AND balance_paise >= ${o.amountPaise}`;
  if (rows !== 1) throw httpError(409, "This deposit was used at the same moment. Open it again.");
  return tx.advanceRefund.create({ data: { tenantId: o.tenantId, voucherNo: await paperNumber(tx, o.tenantId, "DR"), advanceId: a.id, branchId: a.branchId, amountPaise: o.amountPaise, method: o.method, reason: o.reason, otherMethodReason: o.otherMethodReason || null, reference: o.reference, createdBy: o.by } });
}

/** How a company's payment is named on the bills and deposits it reached. */
export const companyRef = (r: { reference: string; account: { payer: { name: string } } }) => `${r.account.payer.name} ${r.reference}`;

/** Takes an amount off a bill again. The first payment stays as it was; a second row with the opposite amount cancels it. */
async function reverse(tx: TenantTx, p: { id: string; tenantId: string; invoiceId: string; branchId: string; amountPaise: number; method: string; kind: string; reference: string | null }, by: string, why: string) {
  const rows = await tx.$executeRaw`UPDATE hms.invoices SET paid_paise = paid_paise - ${p.amountPaise},
      status = CASE WHEN paid_paise - ${p.amountPaise} - refunded_paise > 0 THEN 'PARTIAL'::hms."InvoiceStatus" ELSE 'UNPAID'::hms."InvoiceStatus" END
    WHERE id = ${p.invoiceId}::uuid AND status <> 'VOID' AND paid_paise - ${p.amountPaise} >= refunded_paise`;
  if (rows !== 1) throw httpError(409, "Money from this cheque has already been refunded on the bill. Settle that with the patient first; the cheque cannot be marked as returned until then.");
  return tx.payment.create({ data: { tenantId: p.tenantId, invoiceId: p.invoiceId, branchId: p.branchId, amountPaise: -p.amountPaise, method: p.method as Method, kind: p.kind, reference: why, receivedBy: by, reversesId: p.id } });
}

/**
 * What the bank said about a cheque. Cleared: only the mark changes. Returned unpaid: the money never came, so the bill is due again, today's
 * collections go down by the amount, and a deposit made with it is emptied, bills it had paid included.
 */
export async function decideCheque(tx: TenantTx, o: { tenantId: string; kind: "payment" | "deposit" | "company"; id: string; branchIds: string[]; outcome: "CLEARED" | "BOUNCED"; note?: string; by: string }) {
  if (o.outcome === "BOUNCED" && (o.note?.length ?? 0) < 3) throw httpError(400, "Write what the bank said");
  const why = `Cheque returned: ${o.note}`;
  const mark = { chequeStatus: o.outcome, chequeDecidedBy: o.by, chequeDecidedAt: new Date() };
  const open = (s: string | null) => { if (s !== "PENDING") throw httpError(409, s ? `This cheque is already marked as ${s === "CLEARED" ? "cleared" : "returned"}` : "This is not a cheque waiting to clear"); };
  let amountPaise: number;
  if (o.kind === "payment") {
    const at = await tx.payment.findFirst({ where: { id: o.id, branchId: { in: o.branchIds } }, include: { invoice: { select: { patientId: true } } } });
    if (!at) throw httpError(404, "Payment not found");
    if (await tx.companyAllocation.count({ where: { paymentId: o.id } })) throw httpError(409, "This is part of a company's cheque. Decide the whole cheque, not one bill of it.");
    await lockPatientMoney(tx, o.tenantId, at.invoice.patientId);
    await tx.$queryRaw`SELECT id FROM hms.invoices WHERE id = ${at.invoiceId}::uuid FOR NO KEY UPDATE`;
    const p = await tx.payment.findUniqueOrThrow({ where: { id: o.id } });
    open(p.chequeStatus);
    amountPaise = p.amountPaise;
    await tx.payment.update({ where: { id: p.id }, data: mark });
    if (o.outcome === "BOUNCED") await reverse(tx, p, o.by, why);
  } else if (o.kind === "company") {
    // One cheque from a company, on any number of bills, with what was left over on patients' deposits.
    await tx.$queryRaw`SELECT id FROM hms.company_receipts WHERE id = ${o.id}::uuid AND branch_id = ANY(${o.branchIds}::uuid[]) FOR UPDATE`;
    const r = await tx.companyReceipt.findFirst({ where: { id: o.id, branchId: { in: o.branchIds } }, include: { account: { include: { payer: true } }, allocations: { include: { payment: { include: { invoice: { select: { patientId: true } } } } } } } });
    if (!r) throw httpError(404, "Payment not found");
    open(r.chequeStatus);
    amountPaise = r.amountPaise;
    const pays = r.allocations.flatMap((a) => (a.payment ? [{ ...a.payment, chargeId: a.chargeId }] : [])).sort((a, b) => (a.invoice.patientId ?? "").localeCompare(b.invoice.patientId ?? ""));
    for (const p of pays) await lockPatientMoney(tx, o.tenantId, p.invoice.patientId);
    await tx.$queryRaw`SELECT id FROM hms.company_accounts WHERE id = ${r.accountId}::uuid FOR UPDATE`;
    for (const p of pays) {
      await tx.payment.update({ where: { id: p.id }, data: mark });
      if (o.outcome !== "BOUNCED") continue;
      await reverse(tx, p, o.by, why);
      // The company owes this much again. Tax it deducted stays on the bill: the next cheque comes without it.
      await tx.$executeRaw`UPDATE hms.company_charges SET received_paise = received_paise - ${p.amountPaise} WHERE id = ${p.chargeId}::uuid`;
    }
    await tx.companyReceipt.update({ where: { id: r.id }, data: { ...mark, ...(o.outcome === "BOUNCED" ? { matchedPaise: 0 } : {}) } });
    for (const d of await tx.patientAdvance.findMany({ where: { branchId: r.branchId, method: "CHEQUE", chequeStatus: "PENDING", reference: companyRef(r) }, select: { id: true } })) await decideCheque(tx, { ...o, kind: "deposit", id: d.id });
  } else {
    const a = await lockAdvance(tx, o.tenantId, o.id, o.branchIds);
    open(a.chequeStatus);
    amountPaise = a.amountPaise;
    await tx.patientAdvance.update({ where: { id: a.id }, data: mark });
    if (o.outcome === "BOUNCED") {
      if (a.refundedPaise > 0) throw httpError(409, `${rs(a.refundedPaise)} of this deposit was already given back. Settle that with the patient first; the cheque cannot be marked as returned until then.`);
      const net = new Map<string, number>();
      for (const x of await tx.advanceAllocation.findMany({ where: { advanceId: a.id }, orderBy: { createdAt: "asc" } })) net.set(x.invoiceId, (net.get(x.invoiceId) ?? 0) + x.amountPaise);
      for (const [invoiceId, used] of net) {
        if (used <= 0) continue;
        // The payments this deposit made on that bill, taken back one for one.
        const paid = await tx.payment.findMany({ where: { invoiceId, kind: "ADVANCE", reversesId: null, reversedBy: null, allocations: { some: { advanceId: a.id, amountPaise: { gt: 0 } } } } });
        if (paid.reduce((x, p) => x + p.amountPaise, 0) !== used) throw httpError(409, "Part of this deposit went to a bill and came back. Settle that bill first.");
        for (const p of paid) {
          const r = await reverse(tx, p, o.by, why);
          await tx.advanceAllocation.create({ data: { tenantId: o.tenantId, advanceId: a.id, invoiceId, paymentId: r.id, amountPaise: -p.amountPaise, createdBy: o.by } });
        }
      }
      await tx.$executeRaw`UPDATE hms.patient_advances SET applied_paise = 0, balance_paise = 0, refunded_paise = amount_paise WHERE id = ${a.id}::uuid`;
      await tx.advanceRefund.create({ data: { tenantId: o.tenantId, voucherNo: await paperNumber(tx, o.tenantId, "DR"), advanceId: a.id, branchId: a.branchId, kind: "CHEQUE_RETURNED", amountPaise: a.amountPaise, method: "CHEQUE", reason: why, createdBy: o.by } });
    }
  }
  await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: o.by, action: `cheque.${o.outcome.toLowerCase()}`, entity: { payment: "payment", deposit: "patient_advance", company: "company_receipt" }[o.kind], entityId: o.id, meta: { amountPaise, note: o.note ?? null } } });
  return { id: o.id, outcome: o.outcome, amountPaise };
}
