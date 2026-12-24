import { GST_STATES, stateTaxName } from "@hms/billing-core";
import type { PlatformBuyer } from "@hms/db/platform-billing";
import { barcodePng } from "./codes";
import { stateText } from "./pharmBill";
import type { Seller } from "./tax";
import { a4BillPdf } from "./taxPdf";

type Line = { description: string; quantity: number; unitPaise: number; amountPaise: number };
interface PlatformInvoiceRow {
  invoiceNo: string; docType: string; createdAt: Date; periodStart: Date; periodEnd: Date; dueDate: Date; planCode: string; lines: unknown; subtotalPaise: number; gstPaise: number; totalPaise: number; status: string; paidAt: Date | null; paymentRef: string | null;
  seller: unknown; buyer: unknown; placeOfSupply: string | null; sacCode: string | null; gstPercent: number | null; cgstPaise: number; sgstPaise: number; igstPaise: number;
}
const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/** The operator's invoice to a hospital. It is a tax invoice only if the operator's GSTIN was set when it was made; the paper says what was true that day. */
export async function platformInvoicePdf(inv: PlatformInvoiceRow, tenant: { name: string }): Promise<Buffer> {
  const op = inv.seller as { legalName: string; address: string; stateCode: string; gstin: string | null; email: string | null; phone: string | null } | null;
  const buyer = inv.buyer as PlatformBuyer | null;
  const tax = inv.docType === "TAX_INVOICE";
  const seller: Seller = { name: op?.legalName ?? "Swasthya HMS", branch: "", address: [op?.address, op?.email].filter(Boolean).join("\n"), phone: op?.phone ?? "", gstin: op?.gstin ?? "", status: tax ? "REGISTERED" : "UNREGISTERED", stateCode: op?.stateCode ?? null, drugLicence: "" };
  const rate = inv.gstPercent ?? 0;
  return a4BillPdf({
    title: tax ? "Tax invoice" : "Invoice", number: inv.invoiceNo, date: inv.createdAt, seller, gst: tax, taxed: inv.gstPaise > 0, pricesBeforeTax: true,
    buyer: { name: buyer?.name ?? tenant.name, lines: [buyer?.address ?? "", buyer?.gstin ? `GSTIN ${buyer.gstin}` : "", buyer?.stateCode && GST_STATES[buyer.stateCode] ? `State ${stateText(buyer.stateCode)}` : ""].filter(Boolean) },
    meta: [["Period", `${day(inv.periodStart)} to ${day(inv.periodEnd)}`], ["Pay by", day(inv.dueDate)], ...(tax && inv.placeOfSupply ? ([["Place of supply", stateText(inv.placeOfSupply)!]] as [string, string][]) : [])],
    lines: ((inv.lines as Line[]) ?? []).map((l) => ({ name: l.description, details: [], hsn: inv.sacCode, qty: l.quantity, unit: null, ratePaise: l.unitPaise, discountPaise: 0, valuePaise: l.amountPaise, gstPercent: rate, category: "TAXABLE", taxPaise: 0, amountPaise: l.amountPaise })),
    taxRows: tax && inv.gstPaise ? [{ gstPercent: rate, taxablePaise: inv.subtotalPaise, cgstPaise: inv.cgstPaise, sgstPaise: inv.sgstPaise, igstPaise: inv.igstPaise }] : [], stateTax: stateTaxName(inv.placeOfSupply),
    subtotalPaise: inv.subtotalPaise, discountPaise: 0, totalPaise: inv.totalPaise, taxPaise: inv.gstPaise,
    payments: [], creditedPaise: 0, refundedPaise: 0, duePaise: inv.status === "DUE" ? inv.totalPaise : 0, status: inv.status,
    notes: [inv.status === "PAID" ? `Paid${inv.paidAt ? ` on ${day(inv.paidAt)}` : ""}${inv.paymentRef ? `, reference ${inv.paymentRef}` : ""}.` : "", !tax && inv.gstPaise ? "This older invoice was made before the seller's GSTIN was recorded. Ask for a tax invoice before claiming credit." : ""].filter(Boolean),
    pharmacy: false, scheduled: false,
  }, await barcodePng(inv.invoiceNo, { height: 8, scale: 2 }));
}
