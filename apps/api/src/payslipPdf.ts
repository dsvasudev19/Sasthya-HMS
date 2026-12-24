import type { PayslipLine } from "@hms/db";
import type { FullSlip } from "./payrollRun";
import { Paper } from "./paper";
import type { Seller } from "./tax";

const rs = (p: number) => (p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthName = (period: string) => new Date(`${period}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const days = (half: number) => (half % 2 ? `${(half - 1) / 2}½` : String(half / 2));

/**
 * What the wage slip of the Code on Wages (Central) Rules, 2026 (rule 52, Form V) asks for: the establishment, the employee with designation, UAN and bank account,
 * the wage period, attendance, each earning, each deduction, and the net wages paid. The account number is shown by its last four digits.
 */
export function payslipPdf(s: FullSlip, o: { seller: Seller; uan: string | null; esiNo: string | null; accountLast4: string | null; bankName: string | null; paidOn: Date | null; kind: string; draft: boolean }): Promise<Buffer> {
  const p = new Paper("A4", `Payslip ${s.period} ${s.employeeNo}`), L = 44, W = 507;
  let y = 40;
  y += p.text(o.seller.name, L, y, { width: W, size: 15, bold: true, color: "#0f5a5b" });
  if (o.seller.address) y += p.text(o.seller.address, L, y, { width: W, size: 8.5, color: "#5b6470" });
  y += 8; p.line(L, y, L + W); y += 10;
  y += p.text(`${o.kind === "FINAL" ? "Final settlement" : "Payslip"} for ${monthName(s.period)}`, L, y, { size: 13, bold: true }) + 6;
  if (o.draft) y += p.text("Not approved yet. These figures can still change.", L, y, { size: 9, bold: true, color: "#b45309" }) + 6;
  const facts: [string, string][] = [["Name", s.name], ["Employee no.", s.employeeNo], ["Designation", s.designation ?? "-"], ["UAN", o.uan ?? "-"], ["ESI no.", o.esiNo ?? "-"], ["Paid by", s.payMode === "BANK" ? `Bank${o.bankName ? `, ${o.bankName}` : ""}${o.accountLast4 ? `, account ending ${o.accountLast4}` : ""}` : s.payMode === "CASH" ? "Cash" : "Cheque"], ["Days paid", `${days(s.paidHalfDays)} of ${s.daysInMonth}`], ["Paid on", o.paidOn ? o.paidOn.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "-"]];
  for (let i = 0; i < facts.length; i += 2) { const h = [0, 1].map((n) => { const f = facts[i + n]; if (!f) return 0; const x = L + n * 256; p.text(f[0], x, y, { size: 8.5, color: "#5b6470" }); return p.text(f[1], x + 74, y, { width: 175, size: 9.5 }); }); y += Math.max(...h) + 4; }
  const c = s.dayCounts as Record<string, number>;
  if (c.employed !== undefined) y += p.text([`Worked ${c.worked}`, `rest days ${c.rest}`, c.paidLeave ? `paid leave ${c.paidLeave}` : "", c.unpaidLeave ? `unpaid leave ${c.unpaidLeave}` : "", c.absent ? `absent ${c.absent}` : "", c.employed < s.daysInMonth ? `employed ${c.employed} days` : "", s.daysNote ? `corrected: ${s.daysNote}` : ""].filter(Boolean).join(", "), L, y, { width: W, size: 8.5, color: "#5b6470" });
  y += 12;
  const col = (title: string, kind: string, x: number, w: number) => {
    let at = y; p.box(x, at, w, 20, "#e6f4f3"); p.text(title, x + 8, at + 4, { size: 9.5, bold: true, color: "#0f5a5b" }); p.text("₹", x, at + 4, { width: w - 8, align: "right", size: 9.5, bold: true, color: "#0f5a5b" }); at += 26;
    const lines = s.payslipLines.filter((l: PayslipLine) => l.kind === kind).sort((a, b) => a.sort - b.sort);
    for (const l of lines) { const h = p.text(l.label, x + 8, at, { width: w - 96, size: 9 }); p.text(rs(l.amountPaise), x, at, { width: w - 8, align: "right", size: 9 }); at += h + 4; }
    if (!lines.length) at += p.text("None", x + 8, at, { size: 9, color: "#5b6470" }) + 4;
    return at;
  };
  const end = Math.max(col("Earnings", "EARNING", L, 248), col("Deductions", "DEDUCTION", L + 259, 248)) + 4;
  p.line(L, end, L + W); y = end + 6;
  p.text("Total", L + 8, y, { size: 9.5, bold: true }); p.text(rs(s.grossPaise), L, y, { width: 240, align: "right", size: 9.5, bold: true }); p.text(rs(s.deductionsPaise), L + 259, y, { width: 240, align: "right", size: 9.5, bold: true }); y += 24;
  p.box(L, y, W, 30, "#f1f5f9"); p.text("Net pay", L + 10, y + 7, { size: 12, bold: true }); p.text(`₹ ${rs(s.netPaise)}`, L, y + 7, { width: W - 10, align: "right", size: 13, bold: true }); y += 44;
  const emp = s.payslipLines.filter((l) => l.kind === "EMPLOYER");
  if (emp.length) y += p.text(`Paid by the employer on top: ${emp.map((l) => `${l.label.replace(/, employer/, "")} ₹${rs(l.amountPaise)}`).join("; ")}.`, L, y, { width: W, size: 8.5, color: "#5b6470" });
  p.text("Made by computer from the approved payroll. Ask the accounts office if a figure looks wrong.", L, 800, { width: W, align: "center", size: 8, color: "#5b6470" });
  return p.finish();
}
