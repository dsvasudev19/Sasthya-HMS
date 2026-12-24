import type { TenantTx } from "@hms/db";
import { Paper } from "./paper";
import type { Seller } from "./tax";

export interface RegisterRow {
  date: Date; branch: string; billNo: string; patient: string; patientAddress: string; prescriber: string; prescriberAddress: string; prescriberRegNo: string;
  medicine: string; maker: string; batchNo: string; expiry: Date; qty: number; returnedQty: number; scheduleClass: string;
}

/**
 * The supply register for scheduled medicines, read straight from the sales, so it cannot differ from what was billed and nothing in it can be edited.
 * Drugs Rules 1945, rule 65(3)(1)(h): for Schedule H1 the prescriber's name and address, the patient's name, the medicine and the quantity, kept three years.
 */
export async function registerRows(tx: TenantTx, o: { from: Date; to: Date; branchIds?: string[]; classes: string[] }): Promise<RegisterRow[]> {
  const lines = await tx.dispenseLine.findMany({
    where: { scheduleClass: { in: o.classes }, dispense: { createdAt: { gte: o.from, lt: o.to }, ...(o.branchIds ? { branchId: { in: o.branchIds } } : {}) } },
    include: { medicine: { select: { name: true, strength: true, manufacturer: true } }, batch: { select: { batchNo: true, expiryDate: true } }, dispense: { include: { branch: { select: { code: true } }, patient: { select: { fullName: true, patientNo: true } }, invoice: { select: { invoiceNo: true } }, returns: { include: { lines: true } } } } },
    orderBy: [{ dispense: { createdAt: "asc" } }, { id: "asc" }],
  });
  return lines.map((l) => ({
    date: l.dispense.createdAt, branch: l.dispense.branch.code, billNo: l.dispense.invoice?.invoiceNo ?? "", patient: l.dispense.patient ? `${l.dispense.patient.fullName} (${l.dispense.patient.patientNo})` : l.dispense.customerName ?? "",
    patientAddress: l.dispense.customerAddress ?? "", prescriber: l.dispense.prescriberName ?? "", prescriberAddress: l.dispense.prescriberAddress ?? "", prescriberRegNo: l.dispense.prescriberRegNo ?? "",
    medicine: `${l.medicine.name}${l.medicine.strength ? ` ${l.medicine.strength}` : ""}`, maker: l.medicine.manufacturer ?? "", batchNo: l.batch.batchNo, expiry: l.batch.expiryDate, qty: l.qty,
    returnedQty: l.dispense.returns.flatMap((r) => r.lines).filter((r) => r.dispenseLineId === l.id).reduce((a, r) => a + r.qty, 0), scheduleClass: l.scheduleClass!,
  }));
}

/** For the drug inspector: the register on paper, with room for the pharmacist to sign each entry. */
export async function registerPdf(rows: RegisterRow[], o: { title: string; from: string; to: string; seller: Seller }): Promise<Buffer> {
  const p = new Paper([842, 595], o.title);
  const L = 30, W = 782, cols: [string, number, (r: RegisterRow, i: number) => string][] = [
    ["#", 24, (_r, i) => String(i + 1)], ["Date and bill", 86, (r) => `${r.date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}\n${r.billNo}`],
    ["Patient", 128, (r) => [r.patient, r.patientAddress].filter(Boolean).join("\n")], ["Prescriber", 160, (r) => [r.prescriber, r.prescriberRegNo ? `Reg. no. ${r.prescriberRegNo}` : "", r.prescriberAddress].filter(Boolean).join("\n")],
    ["Medicine and maker", 150, (r) => [r.medicine, r.maker].filter(Boolean).join("\n")], ["Batch, expiry", 74, (r) => `${r.batchNo}\n${r.expiry.toLocaleDateString("en-IN", { month: "2-digit", year: "numeric", timeZone: "UTC" })}`],
    ["Quantity", 60, (r) => `${r.qty}${r.returnedQty ? `\nreturned ${r.returnedQty}` : ""}`], ["Pharmacist's signature", 100, () => ""],
  ];
  const at = cols.map((_, i) => L + cols.slice(0, i).reduce((a, c) => a + c[1], 0));
  let y = 0;
  const top = () => {
    y = 26;
    y += p.text(o.title, L, y, { width: W, size: 13, bold: true, color: "#0f5a5b" });
    y += p.text([o.seller.name, o.seller.address, o.seller.drugLicence ? `Drug licence ${o.seller.drugLicence}` : ""].filter(Boolean).join("   ·   "), L, y, { width: W, size: 8.5 });
    y += p.text(`Supplies from ${o.from} to ${o.to}`, L, y, { width: W, size: 8.5 }) + 6;
    p.box(L, y, W, 18, "#e6f4f3");
    cols.forEach((c, i) => p.text(c[0], at[i]! + 3, y + 4, { size: 8, bold: true, color: "#0f5a5b" }));
    y += 22;
  };
  top();
  rows.forEach((r, n) => {
    const h = Math.max(24, ...cols.map((c) => p.height(c[2](r, n), c[1] - 6, 8)));
    if (y + h > 555) { p.pdf.addPage(); top(); }
    cols.forEach((c, i) => p.text(c[2](r, n), at[i]! + 3, y, { width: c[1] - 6, size: 8 }));
    y += h + 3; p.line(L, y, L + W, "#d1d5db", 0.5); y += 4;
  });
  if (rows.length === 0) p.text("No supplies in this period.", L, y + 6, { size: 9 });
  const { count } = p.pdf.bufferedPageRange();
  for (let i = 0; i < count; i++) { p.pdf.switchToPage(i); p.text(`${p.pdf.info.Title}   Page ${i + 1} of ${count}`, L, 572, { width: W, align: "center", size: 7.5, color: "#5b6470" }); }
  return p.finish();
}
