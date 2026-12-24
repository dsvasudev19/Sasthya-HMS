import { Paper } from "./paper";

/** The parts every paper from the hospital is made of: its name and logo at the top, tables that go on over pages, totals, signatures and page numbers. */

export const INK = "#111", MUTE = "#5b6470", GREEN = "#0f5a5b", TINT = "#e6f4f3";
export const L = 36, R = 559, W = R - L, BOTTOM = 800;
export const num = (paise: number) => (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const rs = (paise: number) => (paise < 0 ? `- ₹${num(-paise)}` : `₹${num(paise)}`);
/** The day something happened, in India. */
export const dayOf = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "-");
/** A calendar day (a policy's start, a statement's end) has no time zone to shift it. */
export const calendarDay = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "-");

/** Name, address and logo on the left, what the paper is on the right. Answers where the page goes on. */
export function drawHead(p: Pick<Paper, "pdf" | "text" | "line">, o: { name: string; about: (string | null | undefined | false)[]; logo?: Buffer | null; title: string; strong?: string; right: string[]; small?: string }, page: { x: number; w: number; top: number } = { x: L, w: W, top: 36 }): number {
  const { x, w, top } = page, rightW = Math.round(w * (o.title.length > 20 ? 0.38 : 0.31)), rx = x + w - rightW;
  let left = x, foot = top;
  if (o.logo) {
    // A damaged picture must never stop a bill from printing.
    try { p.pdf.image(o.logo, x, top, { fit: [84, 48] }); left = x + 94; foot = top + 50; } catch { /* the name alone is enough */ }
  }
  const lw = rx - left - 10;
  let y = top;
  y += p.text(o.name, left, y, { width: lw, size: w < 400 ? 12 : o.name.length > 40 ? 13 : 15, bold: true, color: GREEN });
  for (const a of o.about) if (a) y += p.text(a, left, y, { width: lw, size: w < 400 ? 8 : 8.5, color: MUTE });
  let r = top;
  r += p.text(o.title.toUpperCase(), rx, r, { width: rightW, align: "right", size: w < 400 ? 12 : o.title.length > 20 ? 11.5 : 15, bold: true, color: GREEN }) + 2;
  if (o.strong) r += p.text(o.strong, rx, r, { width: rightW, align: "right", size: w < 400 ? 9 : 10, bold: true });
  for (const t of o.right) r += p.text(t, rx, r, { width: rightW, align: "right", size: w < 400 ? 8 : 8.5, color: MUTE });
  if (o.small) r += p.text(o.small, rx, r, { width: rightW, align: "right", size: 7.5, color: MUTE });
  y = Math.max(y, r, foot) + 6;
  p.line(x, y, x + w, GREEN, 1);
  return y + 8;
}

/** The same head on a paper that is drawn with PDF's own fonts: a prescription, a laboratory report, the papers of a ward. */
export function headOn(pdf: PDFKit.PDFDocument, h: Letterhead, o: { title: string; strong?: string; right: (string | null | undefined | false)[] }, page: { x: number; w: number; top: number }): number {
  const text: Paper["text"] = (t, x, y, s = {}) => { pdf.font(s.bold ? "Helvetica-Bold" : "Helvetica").fontSize(s.size ?? 9).fillColor(s.color ?? INK).text(t, x, y, { width: s.width, align: s.align }); return pdf.y - y; };
  const line: Paper["line"] = (x1, y, x2, color = "#d1d5db", w = 0.6) => { pdf.moveTo(x1, y).lineTo(x2, y).lineWidth(w).strokeColor(color).stroke(); };
  return drawHead({ pdf, text, line }, { name: h.name, about: aboutOf(h), logo: h.logo, title: o.title, strong: o.strong, right: o.right.filter((x): x is string => !!x) }, page);
}

/** "Page 1 of 3" and a line about the paper, at the foot of every page. */
export function pageFeet(p: Paper, words: string, at: { x: number; w: number; y: number } = { x: L, w: W, y: 818 }) {
  const { count } = p.pdf.bufferedPageRange();
  for (let i = 0; i < count; i++) { p.pdf.switchToPage(i); p.text(`${words ? `${words} · ` : ""}Page ${i + 1} of ${count}`, at.x, at.y, { width: at.w, align: "center", size: 7.5, color: MUTE }); }
}

export interface Letterhead { name: string; /** When the hospital has several and this one's name says more. */ branch?: string | null; address?: string | null; phone?: string | null; gstin?: string | null; logo?: Buffer | null }
const aboutOf = (h: Letterhead) => [h.branch, h.address, h.phone && `Phone ${h.phone}`, h.gstin && `GSTIN ${h.gstin}`];
export interface Column { label: string; w: number; right?: boolean }

/** An A4 paper that is not a bill: a claim, a statement, an order, a summary. */
export class Letter {
  readonly p: Paper;
  y: number;
  private name: string;
  constructor(h: Letterhead, title: string, no: string | null, right: string[]) {
    this.name = [title, no].filter(Boolean).join(" ");
    this.p = new Paper("A4", this.name);
    this.y = drawHead(this.p, { name: h.name, about: aboutOf(h), logo: h.logo, title, strong: no ? `No. ${no}` : undefined, right });
  }
  /** Goes to a new page when less than this is left. */
  room(h: number) { if (this.y + h > BOTTOM) { this.p.pdf.addPage(); this.p.text(`${this.name}, continued`, L, 30, { size: 8, color: MUTE }); this.y = 46; return true; } return false; }
  gap(h: number) { this.y += h; return this; }
  heading(t: string) { this.room(44); this.y += this.p.text(t, L, this.y, { width: W, size: 10, bold: true, color: GREEN }) + 3; return this; }
  para(t: string, o: { size?: number; bold?: boolean; muted?: boolean } = {}) { const s = o.size ?? 9; this.room(this.p.height(t, W, s, o.bold)); this.y += this.p.text(t, L, this.y, { width: W, size: s, bold: o.bold, color: o.muted ? MUTE : INK }) + 3; return this; }
  /** Two short columns side by side, such as who it is to and what it covers. */
  sides(left: { title?: string; name?: string; lines: (string | null | undefined | false)[] }, right: string[]) {
    let y = this.y, r = this.y;
    if (left.title) y += this.p.text(left.title, L, y, { size: 8, bold: true, color: GREEN });
    if (left.name) y += this.p.text(left.name, L, y, { width: 300, size: 10, bold: true });
    for (const t of left.lines) if (t) y += this.p.text(t, L, y, { width: 300, size: 8.5, color: MUTE });
    for (const t of right) r += this.p.text(t, L + 310, r, { width: W - 310, align: "right", size: 9 });
    this.y = Math.max(y, r) + 10;
    return this;
  }
  /** Label and value, two pairs to a row. */
  facts(rows: [string, string | null | undefined][]) {
    const f = rows.filter((r): r is [string, string] => !!r[1]), half = W / 2;
    for (let i = 0; i < f.length; i += 2) {
      const pair = f.slice(i, i + 2), h = Math.max(...pair.map(([, v]) => this.p.height(v, half - 104, 9)));
      this.room(h + 5);
      pair.forEach(([k, v], j) => { this.p.text(k, L + j * half, this.y, { width: 92, size: 9, color: MUTE }); this.p.text(v, L + j * half + 96, this.y, { width: half - 104, size: 9 }); });
      this.y += h + 4;
    }
    this.y += 6;
    return this;
  }
  /** `strong` rows, counted from 0, are totals. The heading comes again on every page. */
  table(cols: Column[], rows: string[][], strong: number[] = []) {
    const total = cols.reduce((a, c) => a + c.w, 0), at = cols.map((_, i) => L + (cols.slice(0, i).reduce((a, c) => a + c.w, 0) * W) / total), wide = cols.map((c) => (c.w * W) / total - 6);
    const head = () => {
      const h = Math.max(...cols.map((c, i) => this.p.height(c.label, wide[i]!, 8, true))) + 8;
      this.p.box(L, this.y, W, h, TINT);
      cols.forEach((c, i) => this.p.text(c.label, at[i]! + 3, this.y + 4, { width: wide[i], align: c.right ? "right" : "left", size: 8, bold: true, color: GREEN }));
      this.y += h + 4;
    };
    this.room(46); head();
    rows.forEach((r, n) => {
      const bold = strong.includes(n), h = Math.max(...r.map((v, i) => this.p.height(v, wide[i]!, 8.5, bold)));
      if (this.room(h + 8)) head();
      r.forEach((v, i) => this.p.text(v, at[i]! + 3, this.y, { width: wide[i], align: cols[i]!.right ? "right" : "left", size: 8.5, bold }));
      this.y += h + 3; this.p.line(L, this.y, R, "#e5e9ee", 0.5); this.y += 4;
    });
    this.y += 4;
    return this;
  }
  totals(rows: [string, string, boolean?][]) {
    this.room(rows.length * 16);
    for (const [k, v, bold] of rows) { const s = bold ? 11 : 9; this.p.text(k, L + 180, this.y, { width: 230, align: "right", size: s, bold }); this.p.text(v, L + 416, this.y, { width: W - 419, align: "right", size: s, bold }); this.y += bold ? 17 : 13; }
    this.y += 4;
    return this;
  }
  sign(who: string[]) {
    this.room(84); this.y += 44;
    const w = 190;
    who.forEach((t, i) => { const x = who.length === 1 ? R - w : i === 0 ? L : R - w; this.p.line(x, this.y, x + w, "#6b7280"); this.p.text(t, x, this.y + 3, { width: w, align: "center", size: 8, color: MUTE }); });
    this.y += 26;
    return this;
  }
  finish(footer: string) { pageFeet(this.p, footer); return this.p.finish(); }
}
