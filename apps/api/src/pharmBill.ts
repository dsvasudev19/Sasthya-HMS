import { DOC_TITLE, GST_STATES, linesWithTax, stateTaxName, taxOf, type DocType } from "@hms/billing-core";
import type { PrismaClient, TenantTx } from "@hms/db";
import { dueOn, invoiceInclude } from "./billing";
import { rupees, whoPays } from "./credits";
import { SCHEDULE_LABEL } from "./rule65";
import { issuerOf, logoOf, taxBreakup, type Seller } from "./tax";
import type { Bill, BillLine, CreditNotePaper } from "./taxPdf";
import { httpError } from "./util";

type Tenant = { id: string; name: string };
const include = { ...invoiceInclude, lines: { include: { medicine: { select: { name: true, strength: true, manufacturer: true, hsnCode: true } } } } } as const;
export const stateText = (code: string | null | undefined) => (code && GST_STATES[code] ? `${GST_STATES[code]} (${code})` : null);

async function readInvoice(tx: TenantTx, tenantId: string, id: string, branchIds: string[]) {
  const inv = await tx.invoice.findFirst({ where: { id, tenantId, branchId: { in: branchIds } }, include });
  if (!inv) throw httpError(404, "Invoice not found");
  return inv;
}

/** Everything a printed bill shows. A bill made before this version has no seller on it, so today's details stand in, and it keeps the plain title it had. */
/** For a bill that was made after the sale: when the sale really was. */
const stamp = (d: Date) => d.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

async function billOf(db: PrismaClient, tx: TenantTx, tenant: Tenant, inv: Awaited<ReturnType<typeof readInvoice>>): Promise<Bill> {
  const old = inv.docType === "INVOICE";
  const seller = (inv.seller as unknown as Seller | null) ?? (await issuerOf(tx, tenant.id, inv.branchId)).seller;
  const by = inv.createdBy ? (await db.identity.findUnique({ where: { id: inv.createdBy }, select: { fullName: true } }))?.fullName ?? null : null;
  const lines: BillLine[] = linesWithTax(inv).map((l) => ({
    name: l.description, details: [], hsn: l.hsnSac ?? l.medicine?.hsnCode ?? null, qty: l.quantity, unit: l.unitLabel, ratePaise: l.unitPaise, discountPaise: l.discountPaise,
    valuePaise: l.valuePaise, gstPercent: l.gstPercent, category: l.taxCategory, taxPaise: taxOf(l), amountPaise: l.netPaise,
  }));
  const who = await whoPays(tx, inv), of = (k: string) => who.credits.filter((c) => c.kind === k).reduce((a, c) => a + c.amountPaise, 0);
  const credits = [["RETURN", "Returned goods"], ["TDS", "Tax deducted by payer"], ["WRITE_OFF", "Written off"]].map(([k, label]) => ({ label: label!, amountPaise: of(k!) })).filter((c) => c.amountPaise > 0);
  // The patient is the customer on the bill even when somebody else pays part of it; the payer is named as the payer.
  const payer = who.company?.duePaise ? { name: who.company.name, paise: who.company.duePaise } : null;
  const gst = old ? inv.taxPaise > 0 : inv.docType !== "RECEIPT";
  return {
    title: old && inv.taxPaise > 0 && seller.gstin ? DOC_TITLE.TAX_INVOICE : DOC_TITLE[inv.docType as DocType | "INVOICE"], number: inv.invoiceNo, date: inv.createdAt, seller, logo: await logoOf(tx, tenant.id), gst, taxed: inv.taxPaise > 0,
    buyer: { name: inv.patient?.fullName ?? inv.customerName ?? "Walk-in customer", lines: [inv.patient ? `Patient no. ${inv.patient.patientNo}` : "", inv.patient?.phone ?? inv.customerPhone ?? "", inv.customerAddress ?? "", inv.customerGstin ? `GSTIN ${inv.customerGstin}` : ""].filter(Boolean) },
    meta: [...(inv.provisionalNo && inv.occurredAt ? ([["Provisional no.", inv.provisionalNo], [inv.source === "PHARMACY" ? "Sold" : "Taken", stamp(inv.occurredAt)]] as [string, string][]) : []), ...(inv.placeOfSupply ? ([["Place of supply", stateText(inv.placeOfSupply)!]] as [string, string][]) : []), ...(by ? ([["Billed by", by]] as [string, string][]) : [])],
    lines, taxRows: taxBreakup(inv), stateTax: stateTaxName(seller.stateCode), subtotalPaise: inv.subtotalPaise, discountPaise: inv.discountPaise, totalPaise: inv.totalPaise, taxPaise: inv.taxPaise,
    payments: inv.payments.map((p) => ({ method: p.method, amountPaise: p.amountPaise })), credits, payer: payer ? { label: payer.name, paise: payer.paise } : null, refundedPaise: inv.refundedPaise, duePaise: dueOn(inv), status: inv.status,
    notes: [...(inv.note && !/^Prescriber: /.test(inv.note) ? [inv.note] : []), ...(who.company ? [`${rupees(who.company.sharePaise)} of this bill is for ${who.company.name}${who.company.gstin ? `, GSTIN ${who.company.gstin},` : ""} to pay`] : [])], pharmacy: false, scheduled: false,
  };
}

export async function loadBill(db: PrismaClient, tx: TenantTx, tenant: Tenant, invoiceId: string, branchIds: string[]): Promise<Bill> {
  return billOf(db, tx, tenant, await readInvoice(tx, tenant.id, invoiceId, branchIds));
}

/**
 * A pharmacy sale: the same bill with what the Drugs Rules want on a cash memo (rule 65(4)(3): the shop's name, address and licence, the memo's number, each
 * medicine and quantity), and the maker, batch and expiry that rule 65(3)(1)(f) asks for on scheduled medicines. Null when the invoice is not a sale.
 */
export async function loadPharmBill(db: PrismaClient, tx: TenantTx, tenant: Tenant, invoiceId: string, branchIds: string[]): Promise<Bill | null> {
  const inv = await readInvoice(tx, tenant.id, invoiceId, branchIds);
  const sale = await tx.dispense.findFirst({ where: { invoiceId }, include: { lines: { include: { batch: { select: { batchNo: true, expiryDate: true } }, medicine: { select: { name: true, strength: true, manufacturer: true } } } } } });
  if (!sale) return null;
  const bill = await billOf(db, tx, tenant, inv);
  const mmyy = (d: Date) => d.toLocaleDateString("en-IN", { month: "2-digit", year: "2-digit", timeZone: "UTC" });
  bill.lines.forEach((line, i) => {
    const l = inv.lines[i]!;
    const from = sale.lines.filter((d) => (l.medicineId ? d.medicineId === l.medicineId : `${d.medicine.name}${d.medicine.strength ? ` ${d.medicine.strength}` : ""}` === l.description));
    const cls = from[0]?.scheduleClass;
    line.details = [
      from.map((d) => `Batch ${d.batch.batchNo}, exp ${mmyy(d.batch.expiryDate)}${from.length > 1 ? ` (${d.qty})` : ""}`).join("; "),
      [from[0]?.medicine.manufacturer, cls && cls !== "NONE" ? SCHEDULE_LABEL[cls] : ""].filter(Boolean).join(" · "),
    ].filter(Boolean);
  });
  const name = sale.prescriberName ?? /^Prescriber: (.+)$/.exec(inv.note ?? "")?.[1] ?? null;
  return { ...bill, pharmacy: true, scheduled: sale.lines.some((l) => l.scheduleClass && l.scheduleClass !== "NONE"), prescriber: name ? [name, sale.prescriberRegNo ? `Reg. no. ${sale.prescriberRegNo}` : "", sale.prescriberAddress ?? ""].filter(Boolean).join(", ") : null };
}

export async function loadCreditNote(tx: TenantTx, id: string, branchIds: string[]): Promise<CreditNotePaper> {
  const n = await tx.creditNote.findFirst({ where: { id, branchId: { in: branchIds } }, include: { lines: { include: { invoiceLine: true } }, saleReturn: { select: { returnNo: true } }, invoice: { include: { patient: { select: { fullName: true, patientNo: true, phone: true } } } } } });
  if (!n) throw httpError(404, "Credit note not found");
  const seller = n.seller as unknown as Seller;
  const rows = new Map<number, { gstPercent: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }>();
  for (const l of n.lines) if (taxOf(l) > 0) {
    const r = rows.get(l.invoiceLine.gstPercent) ?? { gstPercent: l.invoiceLine.gstPercent, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
    rows.set(r.gstPercent, { ...r, taxablePaise: r.taxablePaise + l.valuePaise, cgstPaise: r.cgstPaise + l.cgstPaise, sgstPaise: r.sgstPaise + l.sgstPaise, igstPaise: r.igstPaise + l.igstPaise });
  }
  return {
    number: n.noteNo, date: n.createdAt, seller, logo: await logoOf(tx, n.tenantId), against: { title: DOC_TITLE[n.invoice.docType as DocType | "INVOICE"], number: n.invoice.invoiceNo, date: n.invoice.createdAt }, reason: n.reason, returnNo: n.saleReturn?.returnNo ?? null, withinTime: n.withinTime,
    buyer: { name: n.invoice.patient?.fullName ?? n.invoice.customerName ?? "Walk-in customer", lines: [n.invoice.patient ? `Patient no. ${n.invoice.patient.patientNo}` : "", n.invoice.patient?.phone ?? n.invoice.customerPhone ?? "", n.invoice.customerAddress ?? "", n.invoice.customerGstin ? `GSTIN ${n.invoice.customerGstin}` : ""].filter(Boolean) },
    placeOfSupply: stateText(n.invoice.placeOfSupply), stateTax: stateTaxName(seller.stateCode), taxRows: [...rows.values()], valuePaise: n.valuePaise, totalPaise: n.totalPaise, taxPaise: n.cgstPaise + n.sgstPaise + n.igstPaise,
    lines: n.lines.map((l) => ({ name: l.invoiceLine.description, details: [], hsn: l.invoiceLine.hsnSac, qty: l.quantity, unit: l.invoiceLine.unitLabel, ratePaise: l.invoiceLine.unitPaise, discountPaise: 0, valuePaise: l.valuePaise, gstPercent: l.invoiceLine.gstPercent, category: l.invoiceLine.taxCategory, taxPaise: taxOf(l), amountPaise: l.amountPaise })),
  };
}
