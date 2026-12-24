import { withTenant, type PrismaClient } from "@hms/db";
import { dueOn, istDay } from "./billing";
import { MOVES } from "./money";
import { doctorStatement } from "./payouts";

export const REPORTS = ["COLLECTIONS", "DISCOUNTS", "GST_REGISTER", "DOCTOR_SHARE", "RECEIVABLES", "CLAIMS"] as const;
export type ReportName = (typeof REPORTS)[number];
export const REPORT_LABEL: Record<ReportName, string> = { COLLECTIONS: "Collections", DISCOUNTS: "Discounts given", GST_REGISTER: "GST sales register", DOCTOR_SHARE: "Doctor revenue share", RECEIVABLES: "Unpaid bills", CLAIMS: "Insurance claims" };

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

/** Builds one report for a range of days, limited to the branches the caller may see. */
export async function buildReport(db: PrismaClient, tenantId: string, report: ReportName, from: string, to: string, branchIds?: string[]): Promise<{ header: string[]; rows: Cell[][] }> {
  const A = istDay(from).from, Z = istDay(to).to;
  const scope = branchIds ? { branchId: { in: branchIds } } : {};
  return withTenant(db, tenantId, async (tx) => {
    switch (report) {
      // Every movement of money once: bills, deposits and refunds, on the day it counts for. A deposit used on a bill is not money of that day.
      case "COLLECTIONS": {
        const p = await tx.$queryRaw<{ day: Date; code: string; no: string; patient_no: string | null; name: string | null; source: string | null; kind: string; method: string; reference: string | null; amount: number }[]>`
          SELECT m.business_date AS day, b.code, COALESCE(i.invoice_no, a.receipt_no) AS no, t.patient_no, COALESCE(t.full_name, i.customer_name) AS name, i.source::text AS source, m.kind, m.method, m.reference, m.amount
          FROM ${MOVES} m JOIN hms.branches b ON b.id = m.branch_id LEFT JOIN hms.invoices i ON i.id = m.invoice_id LEFT JOIN hms.patient_advances a ON a.id = m.advance_id LEFT JOIN hms.patients t ON t.id = COALESCE(i.patient_id, a.patient_id)
          WHERE m.business_date BETWEEN ${from}::date AND ${to}::date AND (${branchIds === undefined} OR m.branch_id = ANY(${branchIds ?? []}::uuid[])) ORDER BY m.business_date, m.at`;
        const KIND: Record<string, string> = { BILL: "Bill payment", DEPOSIT: "Deposit", REFUND: "Refund", DEPOSIT_REFUND: "Deposit returned", CHEQUE_RETURNED: "Cheque returned" };
        return { header: ["Date", "Branch", "Bill or receipt", "Patient no", "Patient", "Source", "Type", "Method", "Reference", "Amount (Rs)"], rows: p.map((x) => [x.day.toISOString().slice(0, 10), x.code, x.no, x.patient_no ?? "", x.name ?? "Walk-in", x.source ?? "", KIND[x.kind] ?? x.kind, x.method, x.reference ?? "", rs(x.amount)]) };
      }
      case "DISCOUNTS": {
        const i = await tx.invoice.findMany({ where: { ...scope, createdAt: { gte: A, lt: Z }, discountPaise: { gt: 0 } }, include: { patient: { select: { fullName: true } }, branch: { select: { code: true } } }, orderBy: { createdAt: "asc" } });
        const who = new Map((await db.identity.findMany({ where: { id: { in: [...new Set(i.flatMap((x) => [x.createdBy, x.discountApprovedBy]).filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((x) => [x.id, x.fullName]));
        return { header: ["Date", "Branch", "Invoice", "Customer", "Source", "Status", "Bill (Rs)", "Discount (Rs)", "Discount %", "Reason", "Given by", "Approved by"], rows: i.map((x) => [d(x.createdAt), x.branch.code, x.invoiceNo, x.patient?.fullName ?? x.customerName ?? "Walk-in", x.source, x.status, rs(x.subtotalPaise), rs(x.discountPaise), Math.round((x.discountPaise / x.subtotalPaise) * 10_000) / 100, x.discountReason ?? "", who.get(x.createdBy ?? "") ?? "", who.get(x.discountApprovedBy ?? "") ?? ""]) };
      }
      case "GST_REGISTER": {
        const i = await tx.invoice.findMany({ where: { ...scope, createdAt: { gte: A, lt: Z } }, include: { patient: { select: { fullName: true } }, branch: { select: { code: true } } }, orderBy: { createdAt: "asc" } });
        return { header: ["Date", "Branch", "Invoice", "Customer", "Source", "Status", "Taxable value (Rs)", "GST (Rs)", "Total (Rs)"], rows: i.map((x) => [d(x.createdAt), x.branch.code, x.invoiceNo, x.patient?.fullName ?? x.customerName ?? "Walk-in", x.source, x.status, rs(x.status === "VOID" ? 0 : x.totalPaise - x.taxPaise), rs(x.status === "VOID" ? 0 : x.taxPaise), rs(x.status === "VOID" ? 0 : x.totalPaise)]) };
      }
      case "RECEIVABLES": {
        const i = await tx.invoice.findMany({ where: { ...scope, status: { in: ["UNPAID", "PARTIAL"] } }, include: { patient: { select: { fullName: true, phone: true } } }, orderBy: { createdAt: "asc" } });
        return { header: ["Invoice", "Date", "Customer", "Phone", "Source", "Total (Rs)", "Paid (Rs)", "Due (Rs)", "Age (days)", "Bucket"], rows: i.map((x) => { const age = Math.floor((Date.now() - x.createdAt.getTime()) / DAY); return [x.invoiceNo, d(x.createdAt), x.patient?.fullName ?? x.customerName ?? "Walk-in", x.patient?.phone ?? x.customerPhone ?? "", x.source, rs(x.totalPaise - x.creditedPaise), rs(x.paidPaise), rs(dueOn(x)), age, age <= 7 ? "0-7" : age <= 30 ? "8-30" : "30+"]; }) };
      }
      case "CLAIMS": {
        const c = await tx.claim.findMany({ where: { ...scope, createdAt: { gte: A, lt: Z } }, include: { patient: { select: { fullName: true } }, payer: { select: { name: true } } }, orderBy: { createdAt: "asc" } });
        return { header: ["Claim", "Opened", "Patient", "Payer", "Kind", "Status", "Billed (Rs)", "Approved (Rs)", "Settled (Rs)", "Outstanding (Rs)", "Disallowed (Rs)", "Submitted"], rows: c.map((x) => [x.claimNo, d(x.createdAt), x.patient.fullName, x.payer.name, x.kind, x.status, rs(x.billedPaise), rs(x.approvedPaise), rs(x.settledPaise), rs(Math.max(0, x.approvedPaise - x.settledPaise)), rs(x.disallowedPaise), d(x.submittedAt)]) };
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
export async function runDueSchedules(db: PrismaClient, now = new Date(), onlyTenants?: string[]): Promise<number> {
  const tenants = await db.tenant.findMany({ where: { status: { in: ["ACTIVE", "TRIAL"] }, ...(onlyTenants ? { id: { in: onlyTenants } } : {}) }, select: { id: true } });
  let made = 0;
  for (const t of tenants) {
    const due = await withTenant(db, t.id, (tx) => tx.reportSchedule.findMany({ where: { active: true } }));
    for (const s of due) {
      const w = windowFor(s.frequency, now);
      if (s.lastRunAt && new Date(s.lastRunAt.getTime() + 19_800_000).toISOString().slice(0, 10) >= w.key) continue;
      const r = await buildReport(db, t.id, s.report as ReportName, w.from, w.to);
      await withTenant(db, t.id, async (tx) => {
        await tx.reportRun.create({ data: { tenantId: t.id, scheduleId: s.id, report: s.report, fromDate: new Date(w.from), toDate: new Date(w.to), rows: r.rows.length, csv: toCsv(r.header, r.rows) } });
        await tx.reportSchedule.update({ where: { id: s.id }, data: { lastRunAt: now } });
      });
      made++;
    }
  }
  return made;
}
