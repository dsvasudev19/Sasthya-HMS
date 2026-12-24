import { withTenant, type PrismaClient } from "@hms/db";
import { getProfile } from "./routes/billing";
import { invoiceInclude } from "./billing";
import { gstInvoicePdf, patientInvoicePdf } from "./pdf";
import { loadPharmBill } from "./pharmBill";
import { httpError } from "./util";

/** The same printed bill the front desk hands over, for the patient's own phone. The caller has already checked whose bill it is. */
export async function patientBillPdf(db: PrismaClient, tenantId: string, invoiceId: string): Promise<{ pdf: Buffer; name: string }> {
  const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const { inv, profile, pharm } = await withTenant(db, tenantId, async (tx) => {
    const inv = await tx.invoice.findFirst({ where: { id: invoiceId }, include: { ...invoiceInclude, branch: { select: { name: true, address: true, phone: true } } } });
    if (!inv) throw httpError(404, "Bill not found");
    const profile = await getProfile(tx, tenantId, tenant.name);
    return { inv, profile, pharm: inv.source === "PHARMACY" ? await loadPharmBill(db, tx, tenant, invoiceId, [inv.branchId], profile) : null };
  });
  const pdf = pharm ? await gstInvoicePdf(pharm.bill, pharm.seller)
    : await patientInvoicePdf(inv as never, { name: profile.legalName, branchName: inv.branch.name, address: profile.address || inv.branch.address, phone: profile.phone || inv.branch.phone, gstin: profile.gstin });
  return { pdf, name: inv.invoiceNo };
}
