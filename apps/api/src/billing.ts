import { taxInside } from "@hms/billing-core";
import { nextSeq, type TenantTx } from "@hms/db";
import { checkCash, lockPatientMoney } from "./money";
import { httpError } from "./util";

export type LineInput = { kind: "CONSULTATION" | "CARD_ISSUE" | "CARD_PLAN" | "SERVICE" | "MEDICINE" | "LAB" | "OTHER"; description: string; quantity: number; unitPaise: number; gstPercent?: number };
export type Method = "CASH" | "UPI" | "CARD" | "INSURANCE" | "CHEQUE" | "BANK_TRANSFER";

export const invoiceInclude = {
  lines: true,
  payments: { orderBy: { receivedAt: "asc" as const } },
  refunds: { orderBy: { createdAt: "asc" as const } },
  allocations: { orderBy: { createdAt: "asc" as const }, select: { id: true, amountPaise: true, createdAt: true, paymentId: true, refundId: true, advance: { select: { id: true, receiptNo: true, method: true } } } },
  patient: { select: { id: true, fullName: true, patientNo: true, phone: true } },
} as const;

export interface BranchRef { id: string; code: string }

export interface NewInvoice {
  tenantId: string;
  tenantPrefix: string;
  branch: BranchRef;
  /** Omit for a counter sale to a walk-in customer. */
  patientId?: string;
  customerName?: string;
  customerPhone?: string;
  appointmentId?: string;
  source: "MANUAL" | "CONSULTATION" | "HEALTH_CARD" | "PHARMACY" | "LAB" | "IPD";
  lines: LineInput[];
  discountPaise?: number;
  /** Needed with any discount; who may give how much is decided in discounts.ts before this is called. */
  discountReason?: string;
  discountApprovedBy?: string;
  /** The counter shift whose drawer the money goes into. */
  shiftId?: string;
  note?: string;
  createdBy?: string;
  /** One payment (amount defaults to the whole total) or several, for a split tender. */
  payment?: { method: Method; amountPaise?: number; reference?: string };
  payments?: { method: Method; amountPaise: number; reference?: string }[];
}

/** Creates an invoice with a gap-free number and optionally takes payment in the same transaction. */
export async function createInvoice(tx: TenantTx, inv: NewInvoice) {
  // Before the invoice counter: everything that touches one patient's money takes this lock first, so no two requests can wait on each other.
  await lockPatientMoney(tx, inv.tenantId, inv.patientId);
  const subtotal = inv.lines.reduce((sum, l) => sum + l.quantity * l.unitPaise, 0);
  const discount = inv.discountPaise ?? 0;
  if (discount > subtotal) throw httpError(400, "Discount cannot be more than the bill");
  if (discount > 0 && (inv.discountReason?.trim().length ?? 0) < 3) throw httpError(400, "Say why the discount is given", { code: "DISCOUNT_REASON" });
  const total = subtotal - discount;
  // Prices are tax-inclusive. A discount shrinks the taxable value in the same proportion.
  const grossTax = inv.lines.reduce((sum, l) => sum + taxInside(l.quantity * l.unitPaise, l.gstPercent ?? 0), 0);
  const tax = subtotal === 0 ? 0 : Math.round((grossTax * total) / subtotal);
  const year = new Date().getFullYear();
  // The main branch keeps the original numbering; other branches carry their code, with their own sequence.
  const main = inv.branch.code === "MAIN";
  const seq = await nextSeq(tx, inv.tenantId, main ? `invoice:${year}` : `invoice:${inv.branch.code}:${year}`);
  const created = await tx.invoice.create({
    data: {
      tenantId: inv.tenantId,
      branchId: inv.branch.id,
      invoiceNo: `${inv.tenantPrefix}${main ? "" : `-${inv.branch.code}`}-${year}-${String(seq).padStart(5, "0")}`,
      patientId: inv.patientId,
      customerName: inv.customerName,
      customerPhone: inv.customerPhone,
      appointmentId: inv.appointmentId,
      source: inv.source,
      status: total === 0 ? "PAID" : "UNPAID",
      subtotalPaise: subtotal,
      discountPaise: discount,
      totalPaise: total,
      taxPaise: tax,
      note: inv.note,
      createdBy: inv.createdBy,
      discountReason: discount > 0 ? inv.discountReason!.trim() : null,
      discountApprovedBy: discount > 0 ? inv.discountApprovedBy : null,
    },
  });
  await tx.invoiceLine.createMany({
    data: inv.lines.map((l) => ({ tenantId: inv.tenantId, invoiceId: created.id, kind: l.kind, description: l.description, quantity: l.quantity, unitPaise: l.unitPaise, amountPaise: l.quantity * l.unitPaise, gstPercent: l.gstPercent ?? 0 })),
  });
  if (total > 0) {
    const pays = inv.payments ?? (inv.payment ? [{ ...inv.payment, amountPaise: inv.payment.amountPaise ?? total }] : []);
    const sum = pays.reduce((a, p) => a + p.amountPaise, 0);
    if (sum > total) throw httpError(400, "Payments add up to more than the total");
    for (const p of pays) await recordPayment(tx, inv.tenantId, created.id, { method: p.method, amountPaise: p.amountPaise, reference: p.reference, receivedBy: inv.createdBy, shiftId: inv.shiftId });
  }
  return tx.invoice.findUniqueOrThrow({ where: { id: created.id }, include: invoiceInclude });
}

export interface NewPayment {
  amountPaise: number; method: Method; reference?: string; receivedBy?: string; externalId?: string; shiftId?: string;
  /** This money is a deposit being used: it was counted on the day the deposit was received, so it is not money of today. */
  fromAdvance?: { id: string; receiptNo: string };
}

/**
 * Adds a payment. The balance check and the update are one atomic statement, so two cashiers can never
 * overpay an invoice or pay a void one.
 */
export async function recordPayment(tx: TenantTx, tenantId: string, invoiceId: string, p: NewPayment) {
  const at = await tx.invoice.findUnique({ where: { id: invoiceId }, select: { branchId: true, patientId: true, customerPhone: true } });
  if (!at) throw httpError(404, "Invoice not found");
  await lockPatientMoney(tx, tenantId, at.patientId);
  if (p.method === "CASH" && !p.fromAdvance) await checkCash(tx, { tenantId, patientId: at.patientId, phone: at.customerPhone, invoiceId, amountPaise: p.amountPaise });
  const updated = await tx.$executeRaw`
    UPDATE hms.invoices
    SET paid_paise = paid_paise + ${p.amountPaise},
        status = CASE WHEN paid_paise + credited_paise + ${p.amountPaise} = total_paise THEN 'PAID'::hms."InvoiceStatus" ELSE 'PARTIAL'::hms."InvoiceStatus" END
    WHERE id = ${invoiceId}::uuid AND status NOT IN ('VOID', 'REFUNDED') AND paid_paise + credited_paise + ${p.amountPaise} <= total_paise`;
  if (updated === 0) {
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    if (inv.status === "VOID" || inv.status === "REFUNDED") throw httpError(409, `Invoice is ${inv.status.toLowerCase()}`);
    throw httpError(409, `Payment is more than the balance due (${dueOn(inv)} paise)`);
  }
  return tx.payment.create({
    data: {
      tenantId, invoiceId, branchId: at.branchId, amountPaise: p.amountPaise, receivedBy: p.receivedBy, externalId: p.externalId, shiftId: p.shiftId,
      ...(p.fromAdvance ? { kind: "ADVANCE", method: "ADVANCE" as const, reference: p.fromAdvance.receiptNo } : { method: p.method, reference: p.reference, chequeStatus: p.method === "CHEQUE" ? "PENDING" : undefined }),
    },
  });
}

/** What is still owed on a bill, after payments and returned goods. */
export const dueOn = (i: { totalPaise: number; creditedPaise: number; paidPaise: number }) => i.totalPaise - i.creditedPaise - i.paidPaise;

/** Voids an unpaid invoice (used when a visit is cancelled). Returns false if money was already taken: that has to be refunded by hand. */
export async function voidIfUnpaid(tx: TenantTx, where: { appointmentId: string; by?: string; reason?: string }): Promise<boolean> {
  // Checked and voided in one step, so a payment taken at the desk at the same moment is not lost.
  await tx.invoice.updateMany({ where: { appointmentId: where.appointmentId, status: { not: "VOID" }, paidPaise: 0, dispense: null }, data: { status: "VOID", voidedAt: new Date(), voidedBy: where.by, voidReason: where.reason ?? "Visit cancelled" } });
  const inv = await tx.invoice.findFirst({ where: { appointmentId: where.appointmentId }, select: { status: true } });
  return !inv || inv.status === "VOID";
}

/** Consultation invoice created at check-in. A card-covered visit shows the fee with a full discount. */
export async function consultationInvoice(
  tx: TenantTx,
  a: { id: string; tenantId: string; branchId: string; patientId: string; doctorId?: string | null; channel: "IN_PERSON" | "TELE" },
  opts: { tenantPrefix: string; branch: BranchRef; feeWaived: boolean; createdBy: string },
) {
  const existing = await tx.invoice.findFirst({ where: { appointmentId: a.id } });
  if (existing) return existing;
  const code = a.channel === "TELE" ? "CONSULT_TELE" : "CONSULT_IN_PERSON";
  const fee = await tx.feeItem.findUnique({ where: { tenantId_code: { tenantId: a.tenantId, code } } });
  // A doctor with their own fee overrides the hospital's default for the visit type.
  const doctor = a.doctorId ? await tx.doctorProfile.findUnique({ where: { tenantId_identityId: { tenantId: a.tenantId, identityId: a.doctorId } } }) : null;
  const own = a.channel === "TELE" ? doctor?.feeTelePaise : doctor?.feeInPersonPaise;
  const price = own ?? fee?.pricePaise ?? 0;
  return createInvoice(tx, {
    tenantId: a.tenantId,
    tenantPrefix: opts.tenantPrefix,
    branch: opts.branch,
    patientId: a.patientId,
    appointmentId: a.id,
    source: "CONSULTATION",
    lines: [{ kind: "CONSULTATION", description: doctor ? `${fee?.name ?? "Consultation"}: ${doctor.displayName}` : fee?.name ?? "Consultation", quantity: 1, unitPaise: price }],
    discountPaise: opts.feeWaived ? price : 0,
    discountReason: opts.feeWaived ? "Covered by health card" : undefined,
    note: opts.feeWaived ? "Covered by health card" : undefined,
    createdBy: opts.createdBy,
  });
}

/** IST calendar day boundaries for a YYYY-MM-DD date. */
export const istDay = (date: string) => {
  const from = new Date(`${date}T00:00:00+05:30`);
  return { from, to: new Date(from.getTime() + 24 * 3600_000) };
};

export interface NewRefund {
  tenantId: string; invoiceId: string; amountPaise: number; reason: string; by?: string; shiftId?: string;
  /** Back onto the deposit the bill was paid from, or out as money. Has to be said when the bill used a deposit. */
  to?: "MONEY" | "ADVANCE";
  method?: Method;
  otherMethodReason?: string;
  unclearedOk?: boolean;
}
const LABEL: Record<string, string> = { CASH: "cash", UPI: "UPI", CARD: "card", CHEQUE: "cheque", BANK_TRANSFER: "bank transfer", INSURANCE: "insurance" };
const rs = (p: number) => `Rs ${(p / 100).toLocaleString("en-IN")}`;

/** How a bill was paid and what of that is still there to give back, by the way the money first came in. */
async function moneyOn(tx: TenantTx, invoiceId: string) {
  const [payments, refunds, allocations] = [
    await tx.payment.findMany({ where: { invoiceId } }), await tx.refund.findMany({ where: { invoiceId } }),
    await tx.advanceAllocation.findMany({ where: { invoiceId }, include: { advance: { select: { id: true, receiptNo: true, method: true, chequeStatus: true } } }, orderBy: { createdAt: "desc" } }),
  ];
  const left: Record<string, number> = {};
  const add = (m: string, n: number) => { left[m] = (left[m] ?? 0) + n; };
  for (const p of payments) if (p.kind === "RECEIVED") add(p.method, p.amountPaise);
  for (const a of allocations) add(a.advance.method, a.amountPaise);
  for (const r of refunds) if (r.kind === "PAID_OUT") add(r.method, -r.amountPaise);
  const sum = (xs: { amountPaise: number }[]) => xs.reduce((a, x) => a + x.amountPaise, 0);
  // A deposit used before the link was kept: how it was paid is not known, so no way of returning it counts as the wrong one.
  const untraced = sum(payments.filter((p) => p.kind === "ADVANCE")) - sum(refunds.filter((r) => r.kind === "TO_ADVANCE")) - sum(allocations);
  const uncleared = sum(payments.filter((p) => p.kind === "RECEIVED" && p.chequeStatus === "PENDING")) + sum(allocations.filter((a) => a.advance.chequeStatus === "PENDING"));
  return { left, allocations, fromDeposits: sum(allocations), untraced, uncleared };
}

/**
 * Refunds a bill. Atomic: the cap (never more than was paid and not yet refunded) is part of the update, so two cashiers cannot refund the
 * same money twice. A full refund of everything paid closes the invoice as REFUNDED.
 */
export async function refundInvoice(tx: TenantTx, o: NewRefund) {
  const at = await tx.invoice.findUnique({ where: { id: o.invoiceId }, select: { branchId: true, patientId: true } });
  if (!at) throw httpError(404, "Invoice not found");
  await lockPatientMoney(tx, o.tenantId, at.patientId);
  await tx.$queryRaw`SELECT id FROM hms.invoices WHERE id = ${o.invoiceId}::uuid FOR NO KEY UPDATE`;
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: o.invoiceId } });
  const refundable = inv.status === "VOID" ? 0 : inv.paidPaise - inv.refundedPaise;
  if (o.amountPaise > refundable) throw httpError(409, refundable > 0 ? `You can refund at most ${rs(refundable)} on this bill` : "Nothing is left to refund on this bill");

  const m = await moneyOn(tx, o.invoiceId);
  if (!o.to && m.fromDeposits + m.untraced > 0) throw httpError(400, "This bill was paid from the patient's deposit. Choose: back onto the deposit, or paid out as money.", { code: "CHOOSE_REFUND", fromDepositPaise: m.fromDeposits });
  if (o.to === "ADVANCE") {
    if (o.amountPaise > m.fromDeposits) throw httpError(409, m.fromDeposits > 0 ? `Only ${rs(m.fromDeposits)} of this bill came from a deposit` : "No deposit is recorded against this bill. Refund it as money.");
  } else {
    if (!o.method) throw httpError(400, "Choose how the money is returned");
    const insurer = Math.max(0, m.left["INSURANCE"] ?? 0);
    if (o.method === "INSURANCE" ? o.amountPaise > insurer : o.amountPaise > refundable - insurer)
      throw httpError(409, o.method === "INSURANCE" ? `The insurer paid ${rs(insurer)} of this bill` : `The insurer paid ${rs(insurer)} of this bill. That part goes back to the insurer; the patient can get ${rs(refundable - insurer)}.`);
    const same = Math.max(0, m.left[o.method] ?? 0) + Math.max(0, m.untraced);
    if (o.amountPaise > same && (o.otherMethodReason?.trim().length ?? 0) < 5) {
      const paidBy = Object.entries(m.left).filter(([, v]) => v > 0).map(([k, v]) => `${rs(v)} by ${LABEL[k] ?? k}`).join(", ");
      throw httpError(409, `This bill was paid ${paidBy}. Return it the same way, or say why it is returned by ${LABEL[o.method]}.`, { code: "OTHER_METHOD", paidBy: m.left });
    }
  }
  if (o.amountPaise > refundable - m.uncleared && !o.unclearedOk) throw httpError(409, `A cheque for ${rs(m.uncleared)} on this bill has not cleared yet. Wait for the bank, or confirm that you are refunding before it clears.`, { code: "CHEQUE_NOT_CLEARED" });

  const rows = await tx.$executeRaw`UPDATE hms.invoices
    SET refunded_paise = refunded_paise + ${o.amountPaise},
        status = CASE WHEN refunded_paise + ${o.amountPaise} = paid_paise THEN 'REFUNDED'::hms."InvoiceStatus" ELSE status END
    WHERE id = ${o.invoiceId}::uuid AND status <> 'VOID' AND refunded_paise + ${o.amountPaise} <= paid_paise`;
  if (rows === 0) throw httpError(409, "This bill was changed at the same moment. Open it again.");
  const refund = await tx.refund.create({
    data: {
      tenantId: o.tenantId, invoiceId: o.invoiceId, branchId: at.branchId, amountPaise: o.amountPaise, reason: o.reason, createdBy: o.by, shiftId: o.shiftId, otherMethodReason: o.otherMethodReason || null,
      ...(o.to === "ADVANCE" ? { kind: "TO_ADVANCE", method: "ADVANCE" as const } : { method: o.method! }),
    },
  });
  if (o.to === "ADVANCE") {
    // The deposit used last gets its money back first.
    const net = new Map<string, number>();
    for (const a of m.allocations) net.set(a.advanceId, (net.get(a.advanceId) ?? 0) + a.amountPaise);
    let left = o.amountPaise;
    for (const [advanceId, had] of net) {
      const put = Math.min(left, had);
      if (put <= 0) continue;
      await tx.$executeRaw`UPDATE hms.patient_advances SET applied_paise = applied_paise - ${put}, balance_paise = balance_paise + ${put} WHERE id = ${advanceId}::uuid`;
      await tx.advanceAllocation.create({ data: { tenantId: o.tenantId, advanceId, invoiceId: o.invoiceId, refundId: refund.id, amountPaise: -put, createdBy: o.by } });
      left -= put;
    }
    if (left > 0) throw httpError(409, "The deposit this bill was paid from could not be found");
  }
  return refund;
}

/** Record a patient advance payment / deposit (e.g. for IPD or planned treatment). It counts as money received today, by the tender it came in. */
export async function createPatientAdvance(
  tx: TenantTx,
  adv: {
    tenantId: string;
    branchId: string;
    patientId: string;
    amountPaise: number;
    method: Method;
    reference?: string;
    notes?: string;
    receivedBy?: string;
    /** Id from the payment gateway, for online money kept as a deposit. */
    externalId?: string;
  }
) {
  await lockPatientMoney(tx, adv.tenantId, adv.patientId);
  if (adv.method === "CASH") await checkCash(tx, { tenantId: adv.tenantId, patientId: adv.patientId, amountPaise: adv.amountPaise });
  const stay = await tx.admission.findFirst({ where: { patientId: adv.patientId, status: "ADMITTED" }, select: { id: true } });
  const year = new Date().getFullYear();
  const seq = await nextSeq(tx, adv.tenantId, `advance:${year}`);
  const receiptNo = `ADV-${year}-${String(seq).padStart(5, "0")}`;

  return tx.patientAdvance.create({
    data: {
      tenantId: adv.tenantId,
      branchId: adv.branchId,
      admissionId: stay?.id,
      receiptNo,
      patientId: adv.patientId,
      amountPaise: adv.amountPaise,
      balancePaise: adv.amountPaise,
      method: adv.method,
      reference: adv.reference,
      notes: adv.notes,
      receivedBy: adv.receivedBy,
      externalId: adv.externalId,
      chequeStatus: adv.method === "CHEQUE" ? "PENDING" : undefined,
    },
    include: {
      patient: { select: { id: true, fullName: true, patientNo: true, phone: true } },
    },
  });
}

/**
 * Pays a bill from the patient's deposits, oldest first. The deposits are locked while they are read and lowered, so the same rupee cannot be
 * spent on two bills. Each deposit used gives one payment and one link, so a bill always shows which receipts paid it.
 */
export async function adjustPatientAdvance(
  tx: TenantTx,
  tenantId: string,
  invoiceId: string,
  patientId: string,
  amountPaise: number,
  receivedBy?: string
) {
  await lockPatientMoney(tx, tenantId, patientId);
  const advances = await tx.$queryRaw<{ id: string; receipt_no: string; balance_paise: number }[]>`
    SELECT id, receipt_no, balance_paise FROM hms.patient_advances WHERE patient_id = ${patientId}::uuid AND balance_paise > 0 ORDER BY created_at, id FOR NO KEY UPDATE`;
  const totalAvail = advances.reduce((s, a) => s + a.balance_paise, 0);
  if (totalAvail < amountPaise) {
    throw httpError(400, `Insufficient advance balance (available: ${totalAvail} paise, required: ${amountPaise} paise)`);
  }

  let remaining = amountPaise;
  for (const a of advances) {
    if (remaining <= 0) break;
    const deduct = Math.min(a.balance_paise, remaining);
    const rows = await tx.$executeRaw`UPDATE hms.patient_advances SET balance_paise = balance_paise - ${deduct}, applied_paise = applied_paise + ${deduct} WHERE id = ${a.id}::uuid AND balance_paise >= ${deduct}`;
    if (rows !== 1) throw httpError(409, "This deposit was used at the same moment. Try again.");
    const payment = await recordPayment(tx, tenantId, invoiceId, { amountPaise: deduct, method: "CASH", receivedBy, fromAdvance: { id: a.id, receiptNo: a.receipt_no } });
    await tx.advanceAllocation.create({ data: { tenantId, advanceId: a.id, invoiceId, paymentId: payment.id, amountPaise: deduct, createdBy: receivedBy } });
    remaining -= deduct;
  }
}
