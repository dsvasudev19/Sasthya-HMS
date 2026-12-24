import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { discountFields } from "@hms/contracts";
import type { TenantTx } from "@hms/db";
import { SAC, roomRentTax } from "@hms/billing-core";
import { adjustPatientAdvance, createInvoice, dueOn, feeTax, recordPayment, type BranchRef, type LineInput } from "./billing";
import { careTax, moveToAdmission } from "./charges";
import { allowDiscount, usedOn } from "./discounts";
import { staff } from "./guards";
import { lockPatientMoney } from "./money";
import { gstRules } from "./tax";
import { httpError } from "./util";

const HOUR = 3_600_000;
/** Days to charge for one stay: 24-hour blocks, a two-hour grace so a quick bed change is not billed twice, and at least one day. */
export const stayDays = (from: Date, to: Date) => Math.max(1, Math.ceil(((to.getTime() - from.getTime()) / HOUR - 2) / 24));

export const finalBillInput = z.object({
  extraCharges: z.array(z.object({ description: z.string().trim().min(2).max(120), amountPaise: z.number().int().min(1).max(100_000_000), feeItemId: z.string().uuid().optional() })).max(20).default([]),
  customerAddress: z.string().trim().max(300).optional(),
  discountPaise: z.number().int().min(0).default(0), ...discountFields,
  /** Uses the patient's deposits on this bill first, then on the other open bills of the stay. */
  useDeposits: z.boolean().default(true),
  /** Theatre cases that have no charge yet are left off the bill on purpose. */
  theatreUnbilledOk: z.boolean().default(false),
  payment: z.object({ method: z.enum(["CASH", "UPI", "CARD", "CHEQUE", "BANK_TRANSFER"]), amountPaise: z.number().int().min(1).optional(), reference: z.string().trim().max(80).optional() }).optional(),
});
export type FinalBillInput = z.infer<typeof finalBillInput>;

interface Stay { id: string; patientId: string; admittedAt: Date; dischargedAt: Date | null; invoiceId: string | null }

/** Takes the admission for this transaction: of two people discharging, charging or billing one patient, the second sees what the first did. */
export async function lockAdmission(tx: TenantTx, id: string, branchIds: string[]) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.admissions WHERE id = ${id}::uuid AND branch_id = ANY(${branchIds}::uuid[]) FOR NO KEY UPDATE`;
  if (rows.length === 0) throw httpError(404, "Admission not found");
  return tx.admission.findUniqueOrThrow({ where: { id }, include: { branch: { select: { id: true, code: true } } } });
}

/** What was noted in the emergency department or the theatre for this stay and has not been carried over yet. */
const waitingCare = (tx: TenantTx, admissionId: string) =>
  tx.careCharge.findMany({ where: { status: "PENDING", OR: [{ erVisit: { admissionId } }, { surgery: { admissionId } }] }, include: { feeItem: true }, orderBy: { createdAt: "asc" } });

/**
 * Everything this stay has to be paid for, in one view: the beds, what was charged during the stay (ward, laboratory, emergency, theatre), theatre
 * cases nobody has priced, and the bills already raised by the pharmacy, the laboratory and the desk. Those keep their own bills: putting them on
 * the final bill as well would charge the patient twice, so they are listed beside it and settled with it.
 */
export async function stayAccount(tx: TenantTx, a: Stay) {
  const end = a.dischargedAt ?? new Date();
  const stays = await tx.bedStay.findMany({ where: { admissionId: a.id }, orderBy: { fromAt: "asc" } });
  const beds = stays.map((s) => { const days = stayDays(s.fromAt, s.toAt ?? end); return { id: s.id, ward: s.wardName, bed: s.bedCode, wardKind: s.wardKind, description: `${s.wardName}, bed ${s.bedCode}: ${days} day${days > 1 ? "s" : ""}`, quantity: days, unitPaise: s.dailyRatePaise, amountPaise: days * s.dailyRatePaise }; });
  const noted = await tx.admissionCharge.findMany({ where: { admissionId: a.id, status: "PENDING" }, include: { feeItem: true }, orderBy: { createdAt: "asc" } });
  const waiting = (await waitingCare(tx, a.id)).map((c) => ({ ...c, sourceType: c.erVisitId ? "ER" : "OT", chargedOn: c.createdAt }));
  const charges = [...noted, ...waiting].map((c) => ({ id: c.id, description: c.description, quantity: c.quantity, unitPaise: c.unitPaise, amountPaise: c.quantity * c.unitPaise, chargedOn: c.chargedOn, createdAt: c.createdAt, source: c.sourceType, createdBy: c.createdBy, feeItem: c.feeItem, onStay: "admissionId" in c }));
  const cases = await tx.surgery.findMany({ where: { admissionId: a.id, status: { in: ["COMPLETED", "IN_PROGRESS"] }, charges: { none: {} } }, select: { id: true, procedure: true, startedAt: true, scheduledStart: true }, orderBy: { scheduledStart: "asc" } });
  const settled = new Set((await tx.chargeDecision.findMany({ where: { sourceType: "OT", sourceId: { in: cases.map((c) => c.id) } }, select: { sourceId: true } })).map((d) => d.sourceId));
  const theatreUnpriced = cases.filter((c) => !settled.has(c.id)).map((c) => ({ surgeryId: c.id, procedure: c.procedure, on: c.startedAt ?? c.scheduledStart }));
  const open = await tx.invoice.findMany({ where: { patientId: a.patientId, status: { in: ["UNPAID", "PARTIAL"] }, ...(a.invoiceId ? { id: { not: a.invoiceId } } : {}) }, select: { id: true, invoiceNo: true, source: true, status: true, createdAt: true, totalPaise: true, paidPaise: true, creditedPaise: true, lines: { select: { description: true, quantity: true } } }, orderBy: { createdAt: "asc" } });
  const otherBills = open.map((i) => ({ id: i.id, invoiceNo: i.invoiceNo, source: i.source, createdAt: i.createdAt, totalPaise: i.totalPaise, duePaise: dueOn(i), items: i.lines.map((l) => `${l.description}${l.quantity > 1 ? ` x ${l.quantity}` : ""}`), duringStay: i.createdAt >= a.admittedAt }));
  const receipts = await tx.patientAdvance.findMany({ where: { patientId: a.patientId, balancePaise: { gt: 0 } }, select: { id: true, receiptNo: true, amountPaise: true, balancePaise: true, method: true, chequeStatus: true, createdAt: true }, orderBy: { createdAt: "asc" } });
  const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);
  const stayPaise = sum(beds, (b) => b.amountPaise) + sum(charges, (c) => c.amountPaise);
  const otherPaise = sum(otherBills.filter((b) => b.duringStay), (b) => b.duePaise), depositPaise = sum(receipts, (r) => r.balancePaise);
  return { beds, charges, theatreUnpriced, otherBills, deposits: receipts, stayPaise, otherPaise, depositPaise, toPayPaise: Math.max(0, stayPaise + otherPaise - depositPaise), toReturnPaise: Math.max(0, depositPaise - stayPaise - otherPaise) };
}
export type StayAccount = Awaited<ReturnType<typeof stayAccount>>;

/** Raises the one final bill of a stay. The admission must be locked by the caller, so two people cannot raise it twice. */
export async function raiseFinalBill(tx: TenantTx, req: FastifyRequest, a: Stay & { admissionNo: string; branch: BranchRef }, input: FinalBillInput, tenantPrefix: string) {
  const { tid: tenantId, sub: by } = staff(req);
  await lockPatientMoney(tx, tenantId, a.patientId);
  // What the emergency department and the theatre noted for this stay goes on it now, so that it cannot be billed a second time from there.
  for (const s of new Map((await waitingCare(tx, a.id)).map((c) => (c.erVisitId ? [c.erVisitId, "ER" as const] : [c.surgeryId!, "OT" as const])))) await moveToAdmission(tx, req, { kind: s[1], id: s[0] }, a.id);
  const acc = await stayAccount(tx, a);
  if (acc.theatreUnpriced.length && !input.theatreUnbilledOk)
    throw httpError(409, `No charge is noted for ${acc.theatreUnpriced.map((t) => t.procedure).join(", ")}. Add the theatre charge, or confirm that it is not billed.`, { code: "THEATRE_NOT_PRICED", theatre: acc.theatreUnpriced });
  // Each bed is judged on its own room and rate, so a move out of intensive care starts a new line (rate rule: platform.gst_rules, ROOM_RENT).
  const rules = await gstRules(tx), now = new Date();
  const room = (b: (typeof acc.beds)[number]) => { const { category, ...t } = roomRentTax(rules, { wardKind: b.wardKind, dailyRatePaise: b.unitPaise, on: now }); return { taxCategory: category, ...t, unitLabel: "day" }; };
  const fees = await tx.feeItem.findMany({ where: { id: { in: input.extraCharges.flatMap((c) => c.feeItemId ?? []) } } });
  if (input.extraCharges.some((c) => c.feeItemId && !fees.some((f) => f.id === c.feeItemId))) throw httpError(404, "Price list item not found");
  const lines: LineInput[] = [
    ...acc.beds.map((b): LineInput => ({ kind: "SERVICE", description: b.description, quantity: b.quantity, unitPaise: b.unitPaise, ...room(b) })),
    ...acc.charges.map((c): LineInput => ({ kind: c.source === "LAB" ? "LAB" : "SERVICE", description: c.description, quantity: c.quantity, unitPaise: c.unitPaise, ...(c.source === "LAB" ? {} : careTax(c, true)) })),
    // Charges of the treatment itself are exempt with it (CBIC Circular 32/06/2018-GST); one taken from the price list keeps the treatment set there.
    ...input.extraCharges.map((c): LineInput => ({ kind: "SERVICE", description: c.description, quantity: 1, unitPaise: c.amountPaise, taxCategory: "EXEMPT", gstPercent: 0, hsnSac: SAC.INPATIENT, ...feeTax(fees.find((f) => f.id === c.feeItemId)) })),
  ].filter((l) => l.unitPaise > 0);

  let invoiceId: string | null = null;
  const warnings: string[] = [];
  if (lines.length) {
    const subtotalPaise = lines.reduce((n, l) => n + l.quantity * l.unitPaise, 0);
    if (input.discountPaise > subtotalPaise) throw httpError(400, "Discount cannot be more than the bill");
    const allowed = await allowDiscount(req, tx, { context: "IPD", permission: "billing:write", subtotalPaise, discountPaise: input.discountPaise, reason: input.discountReason, approvalId: input.discountApprovalId, patientId: a.patientId });
    const inv = await createInvoice(tx, { tenantId, tenantPrefix, branch: a.branch, patientId: a.patientId, source: "IPD", lines, discountPaise: input.discountPaise, discountReason: allowed.reason, discountApprovedBy: allowed.approvedBy, note: `Inpatient stay ${a.admissionNo}`, customerAddress: input.customerAddress, createdBy: by });
    await usedOn(tx, allowed, inv.id);
    invoiceId = inv.id;
    warnings.push(...inv.taxWarnings);
    await tx.admissionCharge.updateMany({ where: { id: { in: acc.charges.map((c) => c.id) } }, data: { status: "BILLED", invoiceId, decidedBy: by, decidedAt: now } });
  } else if (input.discountPaise > 0) throw httpError(400, "There is nothing to discount");

  // The final bill first, then what else is open from this stay.
  const bills = [...(invoiceId ? [invoiceId] : []), ...acc.otherBills.filter((b) => b.duringStay).map((b) => b.id)];
  const settled: { invoiceId: string; invoiceNo: string; fromDepositPaise: number; paidPaise: number }[] = [];
  let deposits = input.useDeposits ? acc.depositPaise : 0, money = input.payment?.amountPaise;
  for (const id of bills) {
    const i = await tx.invoice.findUniqueOrThrow({ where: { id } });
    const fromDeposit = Math.min(deposits, dueOn(i));
    if (fromDeposit > 0) { await adjustPatientAdvance(tx, tenantId, id, a.patientId, fromDeposit, by); deposits -= fromDeposit; }
    // Without an amount the payment covers what is left on the final bill, and only that.
    const pay = input.payment ? Math.min(money ?? (id === invoiceId ? Infinity : 0), dueOn(i) - fromDeposit) : 0;
    if (pay > 0) { await recordPayment(tx, tenantId, id, { method: input.payment!.method, amountPaise: pay, reference: input.payment!.reference, receivedBy: by }); if (money !== undefined) money -= pay; }
    if (fromDeposit || pay) settled.push({ invoiceId: id, invoiceNo: i.invoiceNo, fromDepositPaise: fromDeposit, paidPaise: pay });
  }
  if (money) throw httpError(400, `That is ${(money / 100).toFixed(2)} more than is due for this stay. Take the extra as a deposit instead.`);

  await tx.admission.update({ where: { id: a.id }, data: { invoiceId, billStatus: invoiceId ? "BILLED" : "NOTHING_TO_BILL" } });
  const invoice = invoiceId ? await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: true } }) : null;
  await tx.auditLog.create({ data: { tenantId, actorIdentityId: by, action: "ipd.bill", entity: "admission", entityId: a.id, meta: { invoiceNo: invoice?.invoiceNo ?? null, billedPaise: invoice?.totalPaise ?? 0, depositsUsedPaise: settled.reduce((n, s) => n + s.fromDepositPaise, 0), theatreLeftOff: acc.theatreUnpriced.map((t) => t.procedure) } } });
  return { invoice: invoice && { ...invoice, taxWarnings: warnings }, settled };
}
