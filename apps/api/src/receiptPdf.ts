/** One payment, on a paper of its own: what an insurer asks for beside the bill. A5, the size of a receipt book. */
import { drawHead, GREEN, MUTE, rs, TINT } from "./letter";
import { Paper } from "./paper";
import { rupeesInWords, type Bill } from "./taxPdf";

export interface PaymentPaper { number: string; receivedAt: Date; amountPaise: number; method: string; reference: string | null; /** Paid on the bill up to and including this one. */ paidSoFarPaise: number }
const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const clock = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const METHOD: Record<string, string> = { CASH: "cash", UPI: "UPI", CARD: "card", INSURANCE: "insurance", CHEQUE: "cheque", BANK_TRANSFER: "bank transfer", ADVANCE: "deposit" };

export async function paymentReceiptPdf(bill: Bill, p: PaymentPaper, barcode: Buffer): Promise<Buffer> {
  const d = new Paper("A5", `Payment receipt ${p.number}`), X = 30, W = 360, s = bill.seller;
  let y = drawHead(d, { name: s.name, about: [s.address, s.phone && `Phone ${s.phone}`, bill.gst && s.gstin && `GSTIN ${s.gstin}`], logo: bill.logo, title: "Payment receipt", strong: `No. ${p.number}`, right: [`Date ${day(p.receivedAt)}, ${clock(p.receivedAt)}`] }, { x: X, w: W, top: 28 }) + 2;
  y += d.text("Received from", X, y, { size: 8, bold: true, color: GREEN });
  y += d.text(bill.buyer.name, X, y, { width: W, size: 10, bold: true });
  for (const line of bill.buyer.lines) y += d.text(line, X, y, { width: W, size: 8.5, color: MUTE });
  y += 8;
  d.box(X, y, W, 52, TINT);
  d.text("Amount received", X + 10, y + 8, { size: 8, color: MUTE }); d.text(rs(p.amountPaise), X + 10, y + 21, { size: 15, bold: true });
  d.text("Still due on the bill", X + 200, y + 8, { size: 8, color: MUTE }); d.text(rs(Math.max(0, bill.totalPaise - p.paidSoFarPaise)), X + 200, y + 21, { size: 15, bold: true });
  y += 62;
  y += d.text(rupeesInWords(p.amountPaise), X, y, { width: W, size: 9, bold: true }) + 8;
  const row = (k: string, v: string) => { d.text(k, X, y, { width: 130, size: 8.5, color: MUTE }); y += d.text(v, X + 140, y, { width: W - 140, size: 8.5 }) + 2; };
  row("Paid by", `${METHOD[p.method] ?? p.method.toLowerCase()}${p.reference ? `, reference ${p.reference}` : ""}`);
  row("Against bill", `${bill.number} of ${day(bill.date)}`);
  for (const [k, v] of bill.meta) row(k, v);
  for (const l of bill.lines) row("For", l.name);
  row("Bill total", rs(bill.totalPaise));
  row("Paid up to this receipt", rs(p.paidSoFarPaise));
  y += 14;
  d.pdf.image(barcode, X, y + 6, { width: 120, height: 24 });
  d.text(`For ${s.name}`, X + 200, y, { width: 160, align: "center", size: 8 });
  d.line(X + 210, y + 44, X + 350, "#6b7280");
  d.text("Authorised signatory", X + 200, y + 47, { width: 160, align: "center", size: 7.5, color: MUTE });
  d.text("Keep this receipt with the bill. An insurer asks for both.", X, 568, { width: W, align: "center", size: 7.5, color: MUTE });
  return d.finish();
}
