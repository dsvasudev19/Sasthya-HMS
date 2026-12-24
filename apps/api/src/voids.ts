import type { TenantTx } from "@hms/db";
import { lockPatientMoney } from "./money";
import { restock } from "./stock";
import { issueCreditNote } from "./tax";
import { httpError } from "./util";

/**
 * Voids a bill nobody has paid. When medicines were given out on it, they come back first: every unit not already returned goes back to the
 * batch it was taken from, with a row in the stock ledger, in the same transaction. The person voiding has to say that the medicines are
 * physically back; if they are not, the bill stays, because the stock is really gone. A batch that has expired meanwhile takes its units back
 * too, so shelf and ledger agree, but expired stock is never sold and shows on the expiry list to be written off.
 */
export async function voidInvoice(tx: TenantTx, o: { tenantId: string; invoiceId: string; by: string; reason?: string; medicinesReturned?: boolean }) {
  const at = await tx.invoice.findUniqueOrThrow({ where: { id: o.invoiceId }, select: { patientId: true } });
  await lockPatientMoney(tx, o.tenantId, at.patientId);
  await tx.$queryRaw`SELECT id FROM hms.invoices WHERE id = ${o.invoiceId}::uuid FOR NO KEY UPDATE`;
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: o.invoiceId }, include: { labOrder: { select: { orderNo: true, status: true } }, claims: { where: { status: { notIn: ["CLOSED", "REJECTED", "PREAUTH_REJECTED"] } }, select: { claimNo: true } } } });
  if (inv.status === "VOID") throw httpError(409, "Already void");
  if (inv.paidPaise > 0) throw httpError(409, "Money has been collected on this invoice, so it cannot be voided");
  if (inv.labOrder && ["ORDERED", "COLLECTED"].includes(inv.labOrder.status)) throw httpError(409, `This bill belongs to lab order ${inv.labOrder.orderNo}. Cancel the order in the laboratory; its bill is voided with it.`);
  if (inv.claims[0]) throw httpError(409, `Insurance claim ${inv.claims[0].claimNo} is open on this bill. Close the claim first.`);

  const sale = await tx.dispense.findFirst({ where: { invoiceId: o.invoiceId, voidedAt: null }, include: { lines: { include: { medicine: { select: { name: true, strength: true } }, batch: { select: { batchNo: true, expiryDate: true } } } }, returns: { include: { lines: true } } } });
  let back: { medicine: string; batchNo: string; qty: number; expired: boolean }[] = [];
  if (sale) {
    const returned = new Map<string, number>();
    for (const r of sale.returns) for (const l of r.lines) returned.set(l.dispenseLineId, (returned.get(l.dispenseLineId) ?? 0) + l.qty);
    const out = sale.lines.map((l) => ({ ...l, left: l.qty - (returned.get(l.id) ?? 0) })).filter((l) => l.left > 0)
      .sort((a, b) => a.medicineId.localeCompare(b.medicineId) || a.batch.expiryDate.getTime() - b.batch.expiryDate.getTime() || a.batchId.localeCompare(b.batchId)); // the order sales lock batches in
    const today = new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
    back = out.map((l) => ({ medicine: `${l.medicine.name}${l.medicine.strength ? ` ${l.medicine.strength}` : ""}`, batchNo: l.batch.batchNo, qty: l.left, expired: l.batch.expiryDate <= today }));
    if (out.length && !o.medicinesReturned)
      throw httpError(409, `Medicines were given out on this bill: ${back.map((b) => `${b.medicine} x ${b.qty}`).join(", ")}. It can be voided only when they are back in the pharmacy. If the customer keeps them, the bill stays.`, { code: "MEDICINES_OUT", medicines: back });
    for (const l of out) await restock(tx, { tenantId: o.tenantId, branchId: sale.branchId, batchId: l.batchId, medicineId: l.medicineId, qty: l.left, by: o.by, refType: "void", refId: sale.id });
    await tx.dispense.update({ where: { id: sale.id }, data: { voidedAt: new Date(), voidedBy: o.by }, select: { id: true } });
  }
  // The final bill of a stay: the stay goes back to the list of bills to raise, with its charges free to be billed again.
  await tx.admission.updateMany({ where: { invoiceId: o.invoiceId }, data: { invoiceId: null, billStatus: "PENDING" } });
  await tx.admissionCharge.updateMany({ where: { invoiceId: o.invoiceId }, data: { status: "PENDING", invoiceId: null, decidedBy: null, decidedAt: null } });
  await freeCareCharges(tx, o.invoiceId);
  await tx.invoice.update({ where: { id: o.invoiceId }, data: { status: "VOID", voidedAt: new Date(), voidedBy: o.by, voidReason: o.reason || null } });
  await issueCreditNote(tx, { tenantId: o.tenantId, invoiceId: o.invoiceId, kind: "VOID", reason: o.reason || "Bill cancelled", by: o.by });
  await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: o.by, action: "invoice.void", entity: "invoice", entityId: o.invoiceId, meta: { reason: o.reason ?? null, totalPaise: inv.totalPaise, medicinesReturned: back } } });
  return { returnedToStock: back };
}

/** The emergency or theatre charges on a voided bill wait to be billed again. An item noted afresh in the meantime takes the old quantity as well. */
async function freeCareCharges(tx: TenantTx, invoiceId: string) {
  for (const c of await tx.careCharge.findMany({ where: { invoiceId } })) {
    const again = c.feeItemId ? await tx.careCharge.findFirst({ where: { erVisitId: c.erVisitId, surgeryId: c.surgeryId, feeItemId: c.feeItemId, status: "PENDING" } }) : null;
    if (again && again.unitPaise !== c.unitPaise) throw httpError(409, `${c.description} is on the list again at another price. Bill or remove that first, then void this bill.`);
    if (again) await tx.careCharge.update({ where: { id: again.id }, data: { quantity: again.quantity + c.quantity } });
    await tx.careCharge.update({ where: { id: c.id }, data: again ? { status: "WAIVED", invoiceId: null, reason: "Joined with the same item, noted again" } : { status: "PENDING", invoiceId: null, decidedBy: null, decidedAt: null } });
  }
}
