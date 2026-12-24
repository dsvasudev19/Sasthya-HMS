import { withTenant, type PrismaClient } from "@hms/db";
import { taxOf, splitTax } from "@hms/billing-core";
import { istDay } from "./billing";
import { gstLedger, gstSummary } from "./gstReports";
import { doctorStatement } from "./payouts";

export const REPORTS = ["COLLECTIONS", "GST_REGISTER", "DOCTOR_SHARE", "RECEIVABLES", "CLAIMS", "GST_B2B", "GST_B2C", "GST_HSN", "GST_EXEMPT", "GST_CREDIT_NOTES", "GST_DOCUMENTS", "GST_PURCHASES"] as const;
export type ReportName = (typeof REPORTS)[number];
export const REPORT_LABEL: Record<ReportName, string> = { COLLECTIONS: "Collections", GST_REGISTER: "GST sales register", DOCTOR_SHARE: "Doctor revenue share", RECEIVABLES: "Unpaid bills", CLAIMS: "Insurance claims",
  GST_B2B: "GST: sales to businesses", GST_B2C: "GST: sales to patients, by rate", GST_HSN: "GST: HSN and SAC summary", GST_EXEMPT: "GST: exempt and nil-rated sales", GST_CREDIT_NOTES: "GST: credit notes", GST_DOCUMENTS: "GST: document numbers used", GST_PURCHASES: "GST on purchases" };

export type Cell = string | number | null;
const DAY = 86_400_000;
const rs = (p: number) => (p / 100).toFixed(2);
const d = (x: Date | null) => (x ? new Date(x.getTime() + 19_800_000).toISOString().slice(0, 10) : "");
export const addDays = (date: string, n: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);

/** Quotes a cell so a name with a comma, or one that starts like a formula, cannot break or hijack a spreadsheet. */
export const cell = (v: Cell) => {
  let s = v === null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && typeof v === "string") s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** Tells a spreadsheet program that the file is UTF-8, so names in Hindi or Kannada open correctly. */
export const CSV_BOM = "\uFEFF";
export const toCsv = (header: string[], rows: Cell[][]) => `${CSV_BOM}${[header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;

const CATEGORY: Record<string, string> = { TAXABLE: "Taxable", NIL: "Nil-rated", EXEMPT: "Exempt", UNSPECIFIED: "Not decided" };
/** The register lists every bill and credit note by rate; the others are its summaries, in the shape of FORM GSTR-1. All add up to the same money. */
function gstReport(report: ReportName, l: Awaited<ReturnType<typeof gstLedger>>): { header: string[]; rows: Cell[][] } {
  const s = gstSummary(l), day = (iso: string) => d(new Date(iso));
  const TAX = ["Taxable value (Rs)", "CGST (Rs)", "SGST/UTGST (Rs)", "IGST (Rs)", "Total (Rs)"];
  const tax = (x: { valuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number }) => [rs(x.valuePaise), rs(x.cgstPaise), rs(x.sgstPaise), rs(x.igstPaise), rs(x.totalPaise)];
  switch (report) {
    case "GST_B2B": return { header: ["Our GSTIN", "Customer GSTIN", "Customer", "Bill", "Date", "Place of supply", "Reverse charge", "GST %", ...TAX], rows: [...s.b2b, ...s.b2cLarge].map((x) => [x.gstin, x.customerGstin ?? "", x.customer, x.docNo, day(x.date), x.place, "N", x.gstPercent, ...tax(x)]) };
    case "GST_B2C": return { header: ["Our GSTIN", "Place of supply", "GST %", ...TAX], rows: s.b2c.map((x) => [x.gstin, x.place, x.gstPercent, ...tax(x)]) };
    case "GST_HSN": return { header: ["Our GSTIN", "Buyer", "HSN or SAC", "Unit", "Quantity", "GST %", ...TAX], rows: s.hsn.map((x) => [x.gstin, x.buyer, x.hsn || "not entered", x.unit, x.quantity, x.gstPercent, ...tax(x)]) };
    case "GST_EXEMPT": return { header: ["Our GSTIN", "Buyer", "Treatment", "Value (Rs)"], rows: s.exempt.map((x) => [x.gstin, x.buyer, CATEGORY[x.category] ?? x.category, rs(x.valuePaise)]) };
    case "GST_CREDIT_NOTES": return { header: ["Our GSTIN", "Credit note", "Date", "Against bill", "Customer", "Customer GSTIN", "GST %", ...TAX], rows: s.creditNotes.map((x) => [x.gstin, x.docNo, day(x.date), x.against, x.customer, x.customerGstin ?? "", x.gstPercent, ...tax(x)]) };
    case "GST_DOCUMENTS": return { header: ["Our GSTIN", "Document", "From", "To", "Total", "Cancelled", "Net issued"], rows: s.documents.map((x) => [x.gstin, x.nature, x.first, x.last, x.count, x.cancelled, x.count - x.cancelled]) };
    default: {
      const by = new Map<string, { r: (typeof l.rows)[number]; t: ReturnType<typeof zeroSum> }>();
      for (const r of [...l.rows, ...l.receiptRows]) { const k = `${r.docId}|${r.category}|${r.gstPercent}`; const g = by.get(k) ?? { r, t: zeroSum() }; g.t.valuePaise += r.sign * r.valuePaise; g.t.cgstPaise += r.sign * r.cgstPaise; g.t.sgstPaise += r.sign * r.sgstPaise; g.t.igstPaise += r.sign * r.igstPaise; g.t.totalPaise += r.sign * (r.valuePaise + taxOf(r)); by.set(k, g); }
      const live: Cell[][] = [...by.values()].map(({ r, t }) => [d(r.date), r.branch, r.gstin, r.docTitle, r.docNo, r.against ?? "", r.customer, r.customerGstin ?? "", r.source, r.sign === -1 ? "" : r.status, CATEGORY[r.category] ?? r.category, r.gstPercent, ...tax(t)]);
      const kept = new Set([...l.rows, ...l.receiptRows].map((r) => r.docNo));
      const gone: Cell[][] = l.cancelled.filter((c) => !kept.has(c.docNo)).map((c) => [d(c.date), c.branch, "", c.docTitle, c.docNo, "", "", "", "", "VOID", "", 0, "0.00", "0.00", "0.00", "0.00", "0.00"]);
      return { header: ["Date", "Branch", "Our GSTIN", "Document", "Number", "Against", "Customer", "Customer GSTIN", "Source", "Status", "Treatment", "GST %", "Value before tax (Rs)", "CGST (Rs)", "SGST/UTGST (Rs)", "IGST (Rs)", "Total (Rs)"], rows: [...live, ...gone].sort((a, b) => String(a[0]).localeCompare(String(b[0])) || String(a[4]).localeCompare(String(b[4]))) };
    }
  }
}
const zeroSum = () => ({ valuePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 0 });

/** Builds one report for a range of days, limited to the branches the caller may see. */
export async function buildReport(db: PrismaClient, tenantId: string, report: ReportName, from: string, to: string, branchIds?: string[]): Promise<{ header: string[]; rows: Cell[][] }> {
  if (report.startsWith("GST_") && report !== "GST_PURCHASES") return gstReport(report, await gstLedger(db, tenantId, from, to, branchIds));
  const A = istDay(from).from, Z = istDay(to).to;
  const scope = branchIds ? { branchId: { in: branchIds } } : {};
  return withTenant(db, tenantId, async (tx) => {
    switch (report as Exclude<ReportName, "GST_REGISTER" | "GST_B2B" | "GST_B2C" | "GST_HSN" | "GST_EXEMPT" | "GST_CREDIT_NOTES" | "GST_DOCUMENTS">) {
      case "COLLECTIONS": {
        const p = await tx.payment.findMany({ where: { receivedAt: { gte: A, lt: Z }, invoice: scope }, include: { invoice: { select: { invoiceNo: true, source: true, customerName: true, patient: { select: { fullName: true, patientNo: true } }, branch: { select: { code: true } } } } }, orderBy: { receivedAt: "asc" } });
        return { header: ["Date", "Branch", "Invoice", "Patient no", "Patient", "Source", "Method", "Reference", "Amount (Rs)"], rows: p.map((x) => [d(x.receivedAt), x.invoice.branch.code, x.invoice.invoiceNo, x.invoice.patient?.patientNo ?? "", x.invoice.patient?.fullName ?? x.invoice.customerName ?? "Walk-in", x.invoice.source, x.method, x.reference ?? "", rs(x.amountPaise)]) };
      }
      case "RECEIVABLES": {
        const i = await tx.invoice.findMany({ where: { ...scope, status: { in: ["UNPAID", "PARTIAL"] } }, include: { patient: { select: { fullName: true, phone: true } } }, orderBy: { createdAt: "asc" } });
        return { header: ["Invoice", "Date", "Customer", "Phone", "Source", "Total (Rs)", "Paid (Rs)", "Due (Rs)", "Age (days)", "Bucket"], rows: i.map((x) => { const age = Math.floor((Date.now() - x.createdAt.getTime()) / DAY); return [x.invoiceNo, d(x.createdAt), x.patient?.fullName ?? x.customerName ?? "Walk-in", x.patient?.phone ?? x.customerPhone ?? "", x.source, rs(x.totalPaise), rs(x.paidPaise), rs(x.totalPaise - x.paidPaise), age, age <= 7 ? "0-7" : age <= 30 ? "8-30" : "30+"]; }) };
      }
      case "CLAIMS": {
        const c = await tx.claim.findMany({ where: { ...scope, createdAt: { gte: A, lt: Z } }, include: { patient: { select: { fullName: true } }, payer: { select: { name: true } } }, orderBy: { createdAt: "asc" } });
        return { header: ["Claim", "Opened", "Patient", "Payer", "Kind", "Status", "Billed (Rs)", "Approved (Rs)", "Settled (Rs)", "Outstanding (Rs)", "Disallowed (Rs)", "Submitted"], rows: c.map((x) => [x.claimNo, d(x.createdAt), x.patient.fullName, x.payer.name, x.kind, x.status, rs(x.billedPaise), rs(x.approvedPaise), rs(x.settledPaise), rs(Math.max(0, x.approvedPaise - x.settledPaise)), rs(x.disallowedPaise), d(x.submittedAt)]) };
      }
      case "GST_PURCHASES": {
        const g = await tx.goodsReceipt.findMany({ where: { ...scope, createdAt: { gte: A, lt: Z } }, include: { supplier: { select: { name: true, gstin: true } }, branch: { select: { code: true } }, lines: { include: { medicine: { select: { name: true, strength: true, hsnCode: true } } } } }, orderBy: { createdAt: "asc" } });
        // The cost typed from the supplier's bill includes the tax. A line without a rate is left blank rather than guessed.
        return { header: ["Received", "Branch", "Goods receipt", "Supplier", "Supplier GSTIN", "Supplier bill", "Bill date", "Medicine", "HSN", "Quantity", "GST %", "Value before tax (Rs)", "GST (Rs)", "Total (Rs)"], rows: g.flatMap((x) => x.lines.map((l): Cell[] => {
          const total = l.qty * l.costPaise, t = l.gstPercent === null ? null : splitTax(total, l.gstPercent, true);
          return [d(x.createdAt), x.branch.code, x.grnNo, x.supplier.name, x.supplier.gstin ?? "", x.billNo ?? "", x.billDate ? x.billDate.toISOString().slice(0, 10) : "", `${l.medicine.name}${l.medicine.strength ? ` ${l.medicine.strength}` : ""}`, l.hsnCode ?? l.medicine.hsnCode ?? "", l.qty, l.gstPercent ?? "not entered", t ? rs(t.valuePaise) : "", t ? rs(t.igstPaise) : "", rs(total)];
        })) };
      }
      case "DOCTOR_SHARE": {
        const rows: Cell[][] = [];
        for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 1)).toISOString().slice(0, 7)) {
          for (const s of await doctorStatement(db, tenantId, m)) for (const l of s.lines) rows.push([m, s.doctor ?? "Doctor", l.source, l.bills, rs(l.receivedPaise), rs(l.refundedPaise), rs(l.netPaise), l.percent, rs(l.sharePaise)]);
        }
        return { header: ["Month", "Doctor", "Source", "Bills", "Received (Rs)", "Refunded (Rs)", "Net (Rs)", "Share %", "Share (Rs)"], rows };
      }
    }
  });
}

/** Where a schedule's reporting window falls: yesterday, last week (Mon to Sun) or last month. */
export function windowFor(frequency: string, now = new Date()): { from: string; to: string; key: string } {
  const today = new Date(now.getTime() + 19_800_000).toISOString().slice(0, 10);
  if (frequency === "DAILY") return { from: addDays(today, -1), to: addDays(today, -1), key: today };
  if (frequency === "WEEKLY") { const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; const monday = addDays(today, -dow); return { from: addDays(monday, -7), to: addDays(monday, -1), key: monday }; }
  const first = `${today.slice(0, 7)}-01`; const prev = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1)).toISOString().slice(0, 10);
  return { from: prev, to: addDays(first, -1), key: first };
}

/** Produces every report that is due. Safe to run often: a schedule runs once per period. */
export async function runDueSchedules(db: PrismaClient, now = new Date(), onlyTenants?: string[], ready?: (r: { tenantId: string; report: ReportName; from: string; to: string; createdBy: string }) => Promise<void>): Promise<number> {
  const tenants = await db.tenant.findMany({ where: { status: { in: ["ACTIVE", "TRIAL"] }, ...(onlyTenants ? { id: { in: onlyTenants } } : {}) }, select: { id: true } });
  let made = 0;
  for (const t of tenants) {
    const due = await withTenant(db, t.id, (tx) => tx.reportSchedule.findMany({ where: { active: true } }));
    for (const s of due) {
      const w = windowFor(s.frequency, now);
      if (s.lastRunAt && new Date(s.lastRunAt.getTime() + 19_800_000).toISOString().slice(0, 10) >= w.key) continue;
      const r = await buildReport(db, t.id, s.report as ReportName, w.from, w.to);
      const won = await withTenant(db, t.id, async (tx) => {
        // Whoever moves the schedule on first keeps its copy; a second worker that built the same report drops it.
        if ((await tx.reportSchedule.updateMany({ where: { id: s.id, active: true, lastRunAt: s.lastRunAt }, data: { lastRunAt: now } })).count === 0) return false;
        await tx.reportRun.create({ data: { tenantId: t.id, scheduleId: s.id, report: s.report, fromDate: new Date(w.from), toDate: new Date(w.to), rows: r.rows.length, csv: toCsv(r.header, r.rows) } });
        return true;
      });
      if (!won) continue;
      made++;
      // The report is there either way; a mail that cannot be sent is not a reason to build it again.
      if (s.notifyEmail) await ready?.({ tenantId: t.id, report: s.report as ReportName, from: w.from, to: w.to, createdBy: s.createdBy }).catch(() => undefined);
    }
  }
  return made;
}
