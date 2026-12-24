import { E_INVOICE_DECLARATION, GST_STATES } from "@hms/billing-core";
import { Paper } from "./paper";
import type { Seller } from "./tax";

/** One look for every paper the hospital hands over for money: bills, receipts, credit notes, and the operator's own invoice to the hospital. */

export interface BillLine {
  name: string; details: string[]; hsn: string | null; qty: number | null; unit: string | null; ratePaise: number; discountPaise: number; valuePaise: number; gstPercent: number; category: string; taxPaise: number;
  /** What the customer pays for the line: after discount, with tax. */ amountPaise: number;
}
export interface TaxRow { gstPercent: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }
export interface Bill {
  title: string; number: string; date: Date; seller: Seller; buyer: { name: string; lines: string[] }; meta: [string, string][];
  /** False on the receipt of a hospital that is not registered: then no word about GST appears anywhere. */ gst: boolean;
  /** Some line carries tax. */ taxed: boolean;
  lines: BillLine[]; taxRows: TaxRow[]; stateTax: string; subtotalPaise: number; discountPaise: number; totalPaise: number; taxPaise: number;
  payments: { method: string; amountPaise: number }[]; /** Settled without money: returned goods, tax a payer deducted, an amount written off. */ credits: { label: string; amountPaise: number }[]; /** A company or an insurer that pays part of it. */ payer?: { label: string; paise: number } | null; refundedPaise: number; duePaise: number; status: string; notes: string[];
  pharmacy: boolean; scheduled: boolean; prescriber?: string | null;
  /** Prices on the operator's invoice are before tax; everywhere else they include it. */ pricesBeforeTax?: boolean;
}
export interface CreditNotePaper {
  number: string; date: Date; seller: Seller; buyer: { name: string; lines: string[] }; against: { title: string; number: string; date: Date }; reason: string; returnNo: string | null; withinTime: boolean;
  placeOfSupply: string | null; stateTax: string; taxRows: TaxRow[]; valuePaise: number; taxPaise: number; totalPaise: number; lines: BillLine[];
}

const INK = "#111", MUTE = "#5b6470", GREEN = "#0f5a5b", TINT = "#e6f4f3";
const num = (paise: number) => (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rs = (paise: number) => (paise < 0 ? `- ₹${num(-paise)}` : `₹${num(paise)}`);
const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const clock = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const METHOD: Record<string, string> = { CASH: "cash", UPI: "UPI", CARD: "card", INSURANCE: "insurance", CHEQUE: "cheque", BANK_TRANSFER: "bank transfer", ADVANCE: "deposit" };
const paidBy = (m: string) => `Paid by ${METHOD[m] ?? m.toLowerCase()}`;
/** What the GST column says for a line without tax. */
const rateText = (l: BillLine) => (l.gstPercent ? `${l.gstPercent}%` : l.category === "NIL" ? "Nil" : l.category === "EXEMPT" ? "Exempt" : "-");
const half = (n: number) => `${n / 2}%`;

// ───────────── amount in words ─────────────
const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const below100 = (n: number) => (n < 20 ? ONES[n]! : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`);
const below1000 = (n: number) => (n >= 100 ? `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${below100(n % 100)}` : ""}` : below100(n));
const words = (n: number): string => {
  if (n >= 10_000_000) return `${words(Math.floor(n / 10_000_000))} crore${n % 10_000_000 ? ` ${words(n % 10_000_000)}` : ""}`;
  const parts: string[] = [];
  for (const [unit, name] of [[100_000, "lakh"], [1000, "thousand"]] as const) if (n >= unit) { parts.push(`${below1000(Math.floor(n / unit))} ${name}`); n %= unit; }
  if (n > 0) parts.push(below1000(n));
  return parts.join(" ");
};
/** "Rupees one thousand two hundred thirty four and fifty paise only", in the Indian lakh and crore system. */
export function rupeesInWords(paise: number): string {
  const rupees = Math.floor(paise / 100), ps = paise % 100;
  if (paise === 0) return "Rupees zero only";
  return `Rupees ${[rupees ? words(rupees) : "", ps ? `${below100(ps)} paise` : ""].filter(Boolean).join(" and ")} only`;
}

// ───────────── A4 ─────────────
const L = 36, R = 559, W = R - L, BOTTOM = 800;

function letterhead(p: Paper, o: { title: string; number: string; date: Date; seller: Seller; gst: boolean; pharmacy: boolean; extra?: string[]; copy?: string }): number {
  const s = o.seller;
  if (s.statement) p.text(s.statement, L, 20, { width: W, align: "center", size: 8.5, bold: true });
  let y = 36;
  y += p.text(s.name, L, y, { width: 310, size: 15, bold: true, color: GREEN });
  const about = [
    s.branch && s.branch !== s.name ? s.branch : "", s.address, s.phone ? `Phone ${s.phone}` : "",
    o.gst && s.gstin ? `GSTIN ${s.gstin}${s.stateCode && GST_STATES[s.stateCode] ? ` · State ${GST_STATES[s.stateCode]} (${s.stateCode})` : ""}` : "",
    o.pharmacy && s.drugLicence ? `Drug licence ${s.drugLicence}` : "",
  ].filter(Boolean);
  for (const a of about) y += p.text(a, L, y, { width: 310, size: 8.5, color: MUTE });
  let r = 36;
  r += p.text(o.title.toUpperCase(), 356, r, { width: 203, align: "right", size: o.title.length > 20 ? 11.5 : 15, bold: true, color: GREEN }) + 2;
  r += p.text(`No. ${o.number}`, 356, r, { width: 203, align: "right", size: 10, bold: true });
  r += p.text(`Date ${day(o.date)}, ${clock(o.date)}`, 356, r, { width: 203, align: "right", size: 8.5, color: MUTE });
  for (const e of o.extra ?? []) r += p.text(e, 356, r, { width: 203, align: "right", size: 8.5, color: MUTE });
  if (o.copy) r += p.text(o.copy, 356, r, { width: 203, align: "right", size: 7.5, color: MUTE });
  y = Math.max(y, r) + 6;
  p.line(L, y, R, GREEN, 1);
  return y + 8;
}

type Col = { k: string; w: number; right?: boolean; of: (l: BillLine, i: number) => string };
function table(p: Paper, y: number, lines: BillLine[], cols: Col[], newPage: () => number): number {
  const total = cols.reduce((a, c) => a + c.w, 0), at = cols.map((_, i) => L + (cols.slice(0, i).reduce((a, c) => a + c.w, 0) * W) / total);
  const wide = (i: number) => (cols[i]!.w * W) / total - 6;
  const head = () => {
    const h = Math.max(...cols.map((c, i) => p.height(c.k, wide(i), 8, true))) + 8;
    p.box(L, y, W, h, TINT);
    cols.forEach((c, i) => p.text(c.k, at[i]! + 3, y + 4, { width: wide(i), align: c.right ? "right" : "left", size: 8, bold: true, color: GREEN }));
    y += h + 4;
  };
  head();
  lines.forEach((l, n) => {
    const nameCol = cols.findIndex((c) => c.k === "Description");
    const detail = l.details.join(" · ");
    const h = Math.max(...cols.map((c, i) => p.height(c.of(l, n), wide(i), 8.5))) + (detail ? p.height(detail, wide(nameCol), 7.5) : 0);
    if (y + h > BOTTOM - 40) { y = newPage(); head(); }
    const top = y;
    cols.forEach((c, i) => { const used = p.text(c.of(l, n), at[i]! + 3, top, { width: wide(i), align: c.right ? "right" : "left", size: 8.5 }); if (i === nameCol && detail) p.text(detail, at[i]! + 3, top + used, { width: wide(i), size: 7.5, color: MUTE }); });
    y = top + h + 3;
    p.line(L, y, R, "#e5e9ee", 0.5);
    y += 4;
  });
  return y;
}

/** The GST table: value and tax for each rate, central and state apart, or integrated when the goods left the State. */
function taxTable(p: Paper, y: number, rows: TaxRow[], stateTax: string): number {
  const away = rows.some((r) => r.igstPaise > 0), here = rows.some((r) => r.cgstPaise > 0);
  const heads = ["GST", "Taxable value", ...(here ? ["CGST", stateTax] : []), ...(away ? ["IGST"] : [])];
  const xs = (i: number) => (i === 0 ? L : L + 34 + (i - 1) * 78);
  heads.forEach((h, i) => p.text(h, xs(i), y, { width: i ? 72 : 34, align: i ? "right" : "left", size: 8, bold: true, color: GREEN }));
  y += 12;
  for (const r of rows) {
    const cells = [`${r.gstPercent}%`, num(r.taxablePaise), ...(here ? [r.cgstPaise ? `${num(r.cgstPaise)} (${half(r.gstPercent)})` : "-", r.sgstPaise ? `${num(r.sgstPaise)} (${half(r.gstPercent)})` : "-"] : []), ...(away ? [r.igstPaise ? num(r.igstPaise) : "-"] : [])];
    cells.forEach((c, i) => p.text(c, xs(i), y, { width: i ? 72 : 34, align: i ? "right" : "left", size: 8.5 }));
    y += 12;
  }
  return y;
}

function closing(p: Paper, y: number, o: { inWords: string; notes: string[]; signers: { over?: string; under: string; name?: string }[]; barcode: Buffer; newPage: () => number; footer: string }) {
  const notes = o.notes.filter(Boolean);
  const need = p.height(o.inWords, W, 9) + notes.reduce((a, n) => a + p.height(n, W, 8) + 2, 0) + 74;
  if (y + need > BOTTOM) y = o.newPage();
  y += p.text(o.inWords, L, y, { width: W, size: 9, bold: true }) + 4;
  for (const n of notes) y += p.text(n, L, y, { width: W, size: 8, color: MUTE }) + 2;
  y += 6;
  p.pdf.image(o.barcode, L, y + 8, { width: 130, height: 26 });
  const wide = 150;
  o.signers.forEach((s, i) => {
    const x = R - wide * (o.signers.length - i) - (o.signers.length - 1 - i) * 14;
    if (s.over) p.text(s.over, x, y, { width: wide, align: "center", size: 8 });
    p.line(x + 8, y + 42, x + wide - 8, "#6b7280");
    p.text([s.under, s.name].filter(Boolean).join("\n"), x, y + 45, { width: wide, align: "center", size: 7.5, color: MUTE });
  });
  const { count } = p.pdf.bufferedPageRange();
  for (let i = 0; i < count; i++) { p.pdf.switchToPage(i); p.text(`${o.footer}${count > 1 ? ` · Page ${i + 1} of ${count}` : ""}`, L, 818, { width: W, align: "center", size: 7.5, color: MUTE }); }
}

const NAME_COL = (w: number): Col => ({ k: "Description", w, of: (l) => l.name });
const NO_COL: Col = { k: "#", w: 18, of: (_l, i) => String(i + 1) };
const HSN_COL: Col = { k: "HSN/SAC", w: 50, of: (l) => l.hsn ?? "-" };
const QTY_COL: Col = { k: "Qty", w: 46, right: true, of: (l) => (l.qty === null ? "-" : `${l.qty}${l.unit ? ` ${l.unit}` : ""}`) };
const TAX_COLS: Col[] = [{ k: "Taxable value", w: 56, right: true, of: (l) => (l.gstPercent ? num(l.valuePaise) : "-") }, { k: "GST", w: 42, right: true, of: rateText }, { k: "Tax", w: 46, right: true, of: (l) => (l.taxPaise ? num(l.taxPaise) : "-") }];

export async function a4BillPdf(b: Bill, barcode: Buffer): Promise<Buffer> {
  const p = new Paper("A4", `${b.title} ${b.number}`);
  const newPage = () => { p.pdf.addPage(); p.text(`${b.title} ${b.number}, continued`, L, 30, { size: 8, color: MUTE }); return 46; };
  let y = letterhead(p, { title: b.title, number: b.number, date: b.date, seller: b.seller, gst: b.gst, pharmacy: b.pharmacy, extra: b.meta.map(([k, v]) => `${k}: ${v}`), copy: b.title === "Tax invoice" || b.title === "Invoice-cum-bill of supply" ? "Original for recipient" : undefined });
  y += p.text("Billed to", L, y, { size: 8, bold: true, color: GREEN });
  y += p.text(b.buyer.name, L, y, { width: W, size: 10, bold: true });
  if (b.buyer.lines.length) y += p.text(b.buyer.lines.join(" · "), L, y, { width: W, size: 8.5, color: MUTE });
  if (b.prescriber) y += p.text(`Prescribed by ${b.prescriber}`, L, y, { width: W, size: 8.5, color: MUTE });
  y += 8;

  const discounted = b.discountPaise > 0;
  const rate: Col = { k: b.taxed && !b.pricesBeforeTax ? "Price incl. GST" : "Price", w: 54, right: true, of: (l) => num(l.ratePaise) };
  const disc: Col[] = discounted ? [{ k: "Discount", w: 48, right: true, of: (l) => (l.discountPaise ? num(l.discountPaise) : "-") }] : [];
  const showHsn = b.gst && b.lines.some((l) => l.hsn);
  y = table(p, y, b.lines, [NO_COL, NAME_COL(b.taxed ? 156 : 230), ...(showHsn ? [HSN_COL] : []), QTY_COL, rate, ...disc, ...(b.taxed && !b.pricesBeforeTax ? TAX_COLS : []), { k: "Amount", w: 62, right: true, of: (l) => num(l.amountPaise) }], newPage);

  const totals: [string, string, boolean?][] = [];
  const untaxed = b.lines.filter((l) => !l.gstPercent).reduce((a, l) => a + l.valuePaise, 0);
  if (discounted || b.pricesBeforeTax) totals.push(["Subtotal", rs(b.subtotalPaise)]);
  if (discounted) totals.push(["Discount", rs(-b.discountPaise)]);
  if (b.taxed) {
    totals.push(["Taxable value", rs(b.totalPaise - b.taxPaise - (b.pricesBeforeTax ? 0 : untaxed))]);
    if (untaxed && !b.pricesBeforeTax) totals.push(["Exempt and nil-rated value", rs(untaxed)]);
    totals.push(["GST", rs(b.taxPaise)]);
  }
  totals.push([b.taxed ? "Total, with GST" : "Total", rs(b.totalPaise), true]);
  for (const x of b.payments) totals.push([paidBy(x.method), rs(x.amountPaise)]);
  for (const c of b.credits) totals.push([c.label, rs(-c.amountPaise)]);
  if (b.refundedPaise) totals.push(["Refunded", rs(b.refundedPaise)]);
  if (b.duePaise > 0) totals.push(["Balance due", rs(b.duePaise), true]);
  if (b.duePaise > 0 && b.payer) totals.push([`${b.payer.label} pays`, rs(b.payer.paise)], ["Patient pays", rs(b.duePaise - b.payer.paise)]);
  const tall = Math.max(totals.reduce((a, t) => a + (t[2] ? 17 : 13), 0), b.taxRows.length * 12 + 14);
  if (y + tall > BOTTOM - 20) y = newPage();
  y += 4;
  let ty = y;
  for (const [k, v, bold] of totals) { p.text(k, 330, ty, { width: 130, align: "right", size: bold ? 11 : 9, bold }); p.text(v, 462, ty, { width: 94, align: "right", size: bold ? 11 : 9, bold }); ty += bold ? 17 : 13; }
  const taxEnd = b.taxRows.length ? taxTable(p, y, b.taxRows, b.stateTax) : y;
  y = Math.max(ty, taxEnd) + 8;

  if (b.status === "VOID") { p.pdf.save().rotate(-28, { origin: [300, 420] }).opacity(0.16); p.text("CANCELLED", 90, 370, { size: 78, bold: true, color: "#b91c1c" }); p.pdf.restore(); }
  closing(p, y, {
    inWords: rupeesInWords(b.totalPaise),
    notes: [
      b.gst && b.taxed ? "Tax payable on reverse charge: No." : "", b.gst && b.title === "Bill of supply" && !b.seller.statement ? "No tax is charged on these supplies." : "",
      ...b.notes, b.pharmacy ? "Medicines are taken back only with this bill, within the shop's return period. Keep medicines away from children." : "", b.seller.eInvoiceDeclaration && b.gst && b.taxed ? E_INVOICE_DECLARATION : "",
    ],
    signers: [
      ...(b.pharmacy ? [{ under: "Registered pharmacist", name: b.seller.pharmacistName ? `${b.seller.pharmacistName}${b.seller.pharmacistRegNo ? `, reg. no. ${b.seller.pharmacistRegNo}` : ""}` : undefined }] : []),
      { over: `For ${b.seller.name}`, under: "Authorised signatory" },
    ],
    barcode, newPage, footer: `Printed from Swasthya HMS.${b.status === "PAID" ? " · PAID IN FULL" : ""}`,
  });
  return p.finish();
}

/** Section 34, rule 53(1A): its own number and date, the bill it corrects, and the value and tax taken back. */
export async function creditNotePdf(n: CreditNotePaper, barcode: Buffer): Promise<Buffer> {
  const p = new Paper("A4", `Credit note ${n.number}`);
  const newPage = () => { p.pdf.addPage(); p.text(`Credit note ${n.number}, continued`, L, 30, { size: 8, color: MUTE }); return 46; };
  let y = letterhead(p, { title: "Credit note", number: n.number, date: n.date, seller: n.seller, gst: true, pharmacy: !!n.returnNo, extra: n.placeOfSupply ? [`Place of supply: ${n.placeOfSupply}`] : [], copy: "Original for recipient" });
  const top = y;
  y += p.text("Issued to", L, y, { size: 8, bold: true, color: GREEN });
  y += p.text(n.buyer.name, L, y, { width: 250, size: 10, bold: true });
  for (const l of n.buyer.lines) y += p.text(l, L, y, { width: 250, size: 8.5, color: MUTE });
  let r = top;
  r += p.text("Against", 310, r, { size: 8, bold: true, color: GREEN });
  r += p.text(`${n.against.title} ${n.against.number} dated ${day(n.against.date)}`, 310, r, { width: 249, size: 9 });
  r += p.text(`Reason: ${n.reason}${n.returnNo ? ` (return ${n.returnNo})` : ""}`, 310, r, { width: 249, size: 8.5, color: MUTE });
  y = Math.max(y, r) + 8;
  const taxed = n.taxPaise > 0;
  y = table(p, y, n.lines, [NO_COL, NAME_COL(taxed ? 170 : 260), HSN_COL, QTY_COL, ...(taxed ? TAX_COLS : []), { k: "Amount credited", w: 66, right: true, of: (l) => num(l.amountPaise) }], newPage) + 4;
  if (y + 60 > BOTTOM) y = newPage();
  let ty = y;
  for (const [k, v, bold] of [...(taxed ? ([["Value taken back", rs(n.valuePaise)], ["GST taken back", rs(n.taxPaise)]] as [string, string, boolean?][]) : []), ["Total credited", rs(n.totalPaise), true] as [string, string, boolean?]]) { p.text(k, 330, ty, { width: 130, align: "right", size: bold ? 11 : 9, bold }); p.text(v, 462, ty, { width: 94, align: "right", size: bold ? 11 : 9, bold }); ty += bold ? 17 : 13; }
  y = Math.max(ty, n.taxRows.length ? taxTable(p, y, n.taxRows, n.stateTax) : y) + 8;
  closing(p, y, {
    inWords: rupeesInWords(n.totalPaise),
    notes: [n.withinTime ? "" : "Issued after 30 November following the financial year of the bill: the tax already reported on that bill does not go down (CGST Act, section 34(2)).", n.seller.statement ?? ""],
    signers: [{ over: `For ${n.seller.name}`, under: "Authorised signatory" }], barcode, newPage, footer: "Printed from Swasthya HMS.",
  });
  return p.finish();
}

export interface AdvanceReceipt {
  seller: Seller; receiptNo: string; createdAt: Date; patient: { name: string; patientNo: string; phone?: string | null };
  amountPaise: number; balancePaise: number; method: string; reference?: string | null; notes?: string | null;
}
/** Money taken before the bill: a receipt voucher (CGST Act, section 31(3)(d); rule 50) for a registered hospital, a plain receipt for any other. A5, the size of a receipt book. */
export async function advanceReceiptPdf(d: AdvanceReceipt, barcode: Buffer): Promise<Buffer> {
  const p = new Paper("A5", `Advance receipt ${d.receiptNo}`), X = 30, IW = 360, s = d.seller, gst = s.status === "REGISTERED" || s.status === "COMPOSITION";
  let y = 28;
  y += p.text(s.name, X, y, { width: 220, size: 13, bold: true, color: GREEN });
  for (const t of [s.address, s.phone ? `Phone ${s.phone}` : "", gst ? `GSTIN ${s.gstin}` : ""].filter(Boolean)) y += p.text(t, X, y, { width: 220, size: 8, color: MUTE });
  let r = 28;
  r += p.text(gst ? "RECEIPT VOUCHER" : "ADVANCE RECEIPT", 256, r, { width: 134, align: "right", size: 12, bold: true, color: GREEN }) + 2;
  r += p.text(`No. ${d.receiptNo}`, 256, r, { width: 134, align: "right", size: 9, bold: true });
  r += p.text(`Date ${day(d.createdAt)}`, 256, r, { width: 134, align: "right", size: 8, color: MUTE });
  y = Math.max(y, r) + 6;
  p.line(X, y, X + IW, GREEN, 1); y += 10;
  y += p.text("Received from", X, y, { size: 8, bold: true, color: GREEN });
  y += p.text(d.patient.name, X, y, { width: IW, size: 10, bold: true });
  y += p.text([`Patient no. ${d.patient.patientNo}`, d.patient.phone].filter(Boolean).join(" · "), X, y, { width: IW, size: 8.5, color: MUTE }) + 8;
  p.box(X, y, IW, 52, TINT);
  p.text("Advance received", X + 10, y + 8, { size: 8, color: MUTE }); p.text(rs(d.amountPaise), X + 10, y + 21, { size: 15, bold: true });
  p.text("Left to use today", X + 200, y + 8, { size: 8, color: MUTE }); p.text(rs(d.balancePaise), X + 200, y + 21, { size: 15, bold: true });
  y += 62;
  y += p.text(rupeesInWords(d.amountPaise), X, y, { width: IW, size: 9, bold: true }) + 4;
  for (const t of [`${paidBy(d.method)}${d.reference ? `, reference ${d.reference}` : ""}`, "Advance towards treatment and hospital services", d.notes ?? "", gst ? "No tax is charged on this receipt. Any GST is on the final bill." : ""].filter(Boolean)) y += p.text(t, X, y, { width: IW, size: 8.5, color: MUTE }) + 1;
  y += 14;
  p.pdf.image(barcode, X, y + 6, { width: 120, height: 24 });
  p.text(`For ${s.name}`, X + 200, y, { width: 160, align: "center", size: 8 });
  p.line(X + 210, y + 44, X + 350, "#6b7280");
  p.text("Authorised signatory", X + 200, y + 47, { width: 160, align: "center", size: 7.5, color: MUTE });
  p.text("Keep this receipt. It is needed to settle the final bill or to get the balance back.", X, 565, { width: IW, align: "center", size: 7.5, color: MUTE });
  return p.finish();
}

// ───────────── 80 mm roll ─────────────
/** The same bill on an 80 mm thermal roll, exactly as long as it needs to be. It is laid out twice: once to find the length, once for real. */
export async function rollReceiptPdf(b: Bill, barcode: Buffer): Promise<Buffer> {
  const width = 226, M = 9, IW = width - 2 * M;
  const draw = (p: Paper): number => {
    let y = 10;
    const mid = (t: string, size = 7.5, bold = false) => { y += p.text(t, M, y, { width: IW, align: "center", size, bold, color: "#000" }); };
    const two = (l: string, r: string, bold = false, size = bold ? 9.5 : 8) => { const rw = r ? p.widthOf(r, size, bold) + 1 : 0; const h = p.text(l, M, y, { width: IW - rw - 4, size, bold, color: "#000" }); if (r) p.text(r, width - M - rw, y, { size, bold, color: "#000" }); y += h; };
    const dash = () => { y += 3; p.pdf.moveTo(M, y).lineTo(width - M, y).dash(2, { space: 2 }).lineWidth(0.5).strokeColor("#000").stroke().undash(); y += 4; };
    const s = b.seller;
    if (s.statement) mid(s.statement, 7, true);
    mid(s.name, 11, true);
    for (const t of [s.branch && s.branch !== s.name ? s.branch : "", s.address, s.phone ? `Ph ${s.phone}` : "", b.gst && s.gstin ? `GSTIN ${s.gstin}` : "", b.pharmacy && s.drugLicence ? `Drug licence ${s.drugLicence}` : ""].filter(Boolean)) mid(t);
    dash();
    mid(b.status === "VOID" ? `${b.title.toUpperCase()} (CANCELLED)` : b.title.toUpperCase(), 9, true);
    two(`No. ${b.number}`, "", true, 8.5);
    two(day(b.date), clock(b.date));
    two(b.buyer.name, "", true, 8);
    for (const t of b.buyer.lines) two(t, "", false, 7.5);
    for (const [k, v] of b.meta) two(`${k}: ${v}`, "", false, 7.5);
    if (b.prescriber) two(`Prescribed by ${b.prescriber}`, "", false, 7.5);
    dash();
    for (const l of b.lines) {
      two(l.name, "", true, 8);
      two(`${l.qty}${l.unit ? ` ${l.unit}` : ""} x ${num(l.ratePaise)}${l.discountPaise ? `, less ${num(l.discountPaise)}` : ""}`, num(l.amountPaise));
      const about = [...l.details, b.gst ? [l.hsn ? `${l.hsn.startsWith("99") ? "SAC" : "HSN"} ${l.hsn}` : "", l.gstPercent ? `GST ${l.gstPercent}%` : b.taxed ? rateText(l).replace("-", "") : ""].filter(Boolean).join("  ") : ""].filter(Boolean).join("\n");
      if (about) y += p.text(about, M, y, { width: IW, size: 6.8, color: "#000" });
      y += 2;
    }
    dash();
    if (b.discountPaise) { two("Subtotal", num(b.subtotalPaise)); two("Discount", `-${num(b.discountPaise)}`); }
    two("TOTAL", rs(b.totalPaise), true, 11);
    for (const x of b.payments) two(paidBy(x.method), num(x.amountPaise));
    for (const c of b.credits) two(c.label, `-${num(c.amountPaise)}`);
    if (b.refundedPaise) two("Refunded", num(b.refundedPaise));
    if (b.duePaise > 0) two("Balance due", rs(b.duePaise), true);
    if (b.duePaise > 0 && b.payer) { two(`${b.payer.label} pays`, num(b.payer.paise)); two("Patient pays", num(b.duePaise - b.payer.paise)); }
    if (b.taxRows.length) {
      dash();
      for (const t of b.taxRows) { two(`GST ${t.gstPercent}% on ${num(t.taxablePaise)}`, num(t.cgstPaise + t.sgstPaise + t.igstPaise)); two(t.igstPaise ? `  IGST ${num(t.igstPaise)}` : `  CGST ${num(t.cgstPaise)} + ${b.stateTax} ${num(t.sgstPaise)}`, "", false, 7.2); }
      two("Included in the total. Reverse charge: No.", "", false, 6.8);
    }
    dash();
    mid(rupeesInWords(b.totalPaise), 7.2);
    if (s.eInvoiceDeclaration && b.gst && b.taxed) { y += 3; mid(E_INVOICE_DECLARATION, 5.8); }
    y += b.pharmacy ? 24 : 18;
    p.line(M + 40, y, width - M - 40, "#000", 0.5); y += 2;
    mid(b.pharmacy ? `Registered pharmacist${s.pharmacistName ? `: ${s.pharmacistName}${s.pharmacistRegNo ? ` (${s.pharmacistRegNo})` : ""}` : ""}` : "Authorised signatory", 7);
    y += 6; p.pdf.image(barcode, width / 2 - 62, y, { width: 124, height: 24 }); y += 28;
    if (b.pharmacy) mid("Please check medicines before leaving the counter.", 6.8);
    return y + 12;
  };
  const height = draw(new Paper([width, 14_000], "measure"));
  const p = new Paper([width, Math.ceil(height)], `${b.title} ${b.number}`);
  draw(p);
  return p.finish();
}
