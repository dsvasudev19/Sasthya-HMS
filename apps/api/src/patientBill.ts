import { withTenant, type PrismaClient } from "@hms/db";
import { barcodePng } from "./codes";
import { loadBill, loadPharmBill } from "./pharmBill";
import { paymentReceiptPdf } from "./receiptPdf";
import { a4BillPdf } from "./taxPdf";
import { httpError } from "./util";

/** The same printed bill the front desk hands over, for the patient's own phone. The caller has already checked whose bill it is. */
export async function patientBillPdf(db: PrismaClient, tenantId: string, invoiceId: string): Promise<{ pdf: Buffer; name: string }> {
  const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const bill = await withTenant(db, tenantId, async (tx) => {
    const inv = await tx.invoice.findFirst({ where: { id: invoiceId }, select: { branchId: true } });
    if (!inv) throw httpError(404, "Bill not found");
    return (await loadPharmBill(db, tx, tenant, invoiceId, [inv.branchId])) ?? loadBill(db, tx, tenant, invoiceId, [inv.branchId]);
  });
  return { pdf: await a4BillPdf(bill, await barcodePng(bill.number, { height: 8, scale: 2 })), name: bill.number };
}

/** The receipt of one payment, numbered by its place among the bill's payments. The caller has already checked whose it is. */
export async function patientReceiptPdf(db: PrismaClient, tenantId: string, paymentId: string): Promise<{ pdf: Buffer; name: string }> {
  const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const { bill, all, at } = await withTenant(db, tenantId, async (tx) => {
    const one = await tx.payment.findFirst({ where: { id: paymentId }, select: { invoiceId: true, branchId: true, invoice: { select: { branchId: true } } } });
    if (!one) throw httpError(404, "Receipt not found");
    const all = await tx.payment.findMany({ where: { invoiceId: one.invoiceId }, orderBy: [{ receivedAt: "asc" }, { id: "asc" }] });
    const b = one.invoice.branchId;
    return { all, at: all.findIndex((p) => p.id === paymentId), bill: (await loadPharmBill(db, tx, tenant, one.invoiceId, [b])) ?? (await loadBill(db, tx, tenant, one.invoiceId, [b])) };
  });
  const p = all[at]!, number = `${bill.number}/R${at + 1}`;
  const paper = { number, receivedAt: p.receivedAt, amountPaise: p.amountPaise, method: p.method, reference: p.reference, paidSoFarPaise: all.slice(0, at + 1).reduce((sum, x) => sum + x.amountPaise, 0) };
  return { pdf: await paymentReceiptPdf(bill, paper, await barcodePng(number, { height: 8, scale: 2 })), name: number.replace("/", "-") };
}
