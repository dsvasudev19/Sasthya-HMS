import { withTenant, type PrismaClient } from "@hms/db";
import { barcodePng } from "./codes";
import { loadBill, loadPharmBill } from "./pharmBill";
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
