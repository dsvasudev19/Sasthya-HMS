import { anyScript } from "./anyScript";
import PDFDocument from "./pdfDoc";
import type { StayAccount } from "./ipdBill";

const rupees = (paise: number) => `Rs ${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = (d: Date) => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/** What a stay comes to so far, for the family to read and plan by. Says on its face that it is an estimate and not a tax invoice. */
export function interimBillPdf(d: { hospital: { name: string; address?: string | null; phone?: string | null }; patient: { name: string; patientNo: string }; admissionNo: string; admittedAt: Date; ward: string; doctor: string; at: Date; account: StayAccount }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = anyScript(new PDFDocument({ size: "A4", margin: 44, info: { Title: `Interim bill ${d.admissionNo}`, Producer: "Swasthya HMS" } }));
    const chunks: Buffer[] = [];
    pdf.on("data", (c: Buffer) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
    const L = 44, W = 507;
    pdf.fillColor("#0f5a5b").font("Helvetica-Bold").fontSize(17).text(d.hospital.name, L, 44, { width: 300 });
    pdf.fillColor("#444").font("Helvetica").fontSize(9);
    if (d.hospital.address) pdf.text(d.hospital.address, { width: 300 });
    if (d.hospital.phone) pdf.text(d.hospital.phone);
    const below = pdf.y;
    pdf.fillColor("#0f5a5b").font("Helvetica-Bold").fontSize(16).text("INTERIM BILL", 351, 44, { width: 200, align: "right" });
    pdf.fillColor("#444").font("Helvetica").fontSize(9).text(`As on ${date(d.at)}`, 351, 66, { width: 200, align: "right" }).text("Not a tax invoice", 351, 79, { width: 200, align: "right" });
    let y = Math.max(below, 95) + 12;
    const rule = () => { pdf.moveTo(L, y).lineTo(L + W, y).strokeColor("#d1d5db").stroke(); y += 8; };
    const room = (h: number) => { if (y + h > 780) { pdf.addPage(); y = 50; } };
    rule();
    pdf.fillColor("#111").font("Helvetica-Bold").fontSize(10).text(`${d.patient.name}  (${d.patient.patientNo})`, L, y);
    pdf.font("Helvetica").fontSize(9).fillColor("#333").text(`${d.admissionNo}   Admitted ${date(d.admittedAt)}   ${d.ward}${d.doctor ? `   Under ${d.doctor}` : ""}`, L, y + 14, { width: W });
    y = pdf.y + 12;
    const head = (t: string) => { room(40); pdf.rect(L, y, W, 18).fill("#e6f4f3"); pdf.fillColor("#0f5a5b").font("Helvetica-Bold").fontSize(9).text(t, L + 6, y + 5); y += 24; };
    const row = (t: string, amount: string, bold = false) => {
      pdf.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 10 : 9);
      const h = pdf.heightOfString(t, { width: 370 });
      room(h + 6);
      pdf.fillColor("#111").text(t, L + 6, y, { width: 370 }).text(amount, L + 390, y, { width: 111, align: "right" });
      y += h + 6;
    };
    const a = d.account;
    head("This stay so far");
    const inside = (p: { quantity: number; saleNo: string } | null) => (p ? `, ${p.quantity} in package ${p.saleNo}` : "");
    for (const b of a.beds) row(`${b.description} at ${rupees(b.unitPaise)} a day${inside(b.inPackage)}`, rupees(b.amountPaise));
    for (const c of a.charges) row(`${c.description}${c.quantity > 1 ? ` x ${c.quantity}` : ""}  (${date(c.chargedOn)})${inside(c.inPackage)}`, rupees(c.amountPaise));
    for (const p of a.packages) row(p.line.description, rupees(p.amountPaise));
    for (const t of a.theatreUnpriced) row(`${t.procedure}, theatre (${date(t.on)})`, "to be added");
    row("Total for the stay", rupees(a.stayPaise), true);
    const during = a.otherBills.filter((b) => b.duringStay), before = a.otherBills.filter((b) => !b.duringStay);
    if (during.length) { head("Billed separately during this stay and still unpaid"); for (const b of during) row(`${b.invoiceNo} (${date(b.createdAt)}): ${b.items.join(", ")}`, rupees(b.duePaise)); row("Total", rupees(a.otherPaise), true); }
    if (a.deposits.length) { head("Deposits not yet used"); for (const r of a.deposits) row(`${r.receiptNo} (${date(r.createdAt)})${r.chequeStatus === "PENDING" ? ", cheque not cleared yet" : ""}`, `- ${rupees(r.balancePaise)}`); }
    if (a.insurer?.expectedPaise) { head(`${a.insurer.payer}, claim ${a.insurer.claimNo}`); row("Expected from the insurer", `- ${rupees(Math.min(a.stayPaise, a.insurer.expectedPaise))}`); }
    y += 4; room(50); rule();
    row(a.toReturnPaise > 0 ? "Deposit left over so far" : "To pay so far", rupees(a.toReturnPaise > 0 ? a.toReturnPaise : a.toPayPaise), true);
    if (before.length) { pdf.font("Helvetica").fontSize(9).fillColor("#6b7280"); room(30); pdf.text(`Also unpaid from before this stay: ${before.map((b) => `${b.invoiceNo} ${rupees(b.duePaise)}`).join(", ")}`, L + 6, y, { width: W - 12 }); y = pdf.y + 6; }
    room(40);
    pdf.font("Helvetica").fontSize(8).fillColor("#6b7280").text("An estimate up to the date above. Bed charges grow with each day, and charges may still be added. The final bill is given at discharge.", L, y + 10, { width: W });
    pdf.end();
  });
}
