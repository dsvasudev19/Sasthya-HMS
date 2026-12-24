import { LEADING, Letters, wrapText } from "./fonts";
import PDFDocument from "./pdfDoc";

/**
 * Text for printed bills in Noto Sans, so names in Hindi or Marathi and the rupee sign print as they should (PDF's built-in fonts have neither).
 * The font comes in separate files per script (fonts.ts); a line that mixes scripts is drawn piece by piece.
 */
export interface TextStyle { width?: number; align?: "left" | "right" | "center"; size?: number; bold?: boolean; color?: string }

export class Paper {
  readonly pdf: PDFKit.PDFDocument;
  private chunks: Buffer[] = [];
  private letters: Letters;
  constructor(size: "A4" | "A5" | [number, number], title: string) {
    this.pdf = new PDFDocument({ size, margin: 0, bufferPages: true, font: undefined as never, info: { Title: title, Producer: "Swasthya HMS" } });
    this.pdf.on("data", (c: Buffer) => this.chunks.push(c));
    this.letters = new Letters(this.pdf);
  }
  widthOf(text: string, size = 9, bold = false) { return this.letters.runs(text, bold).reduce((w, r) => w + this.pdf.font(r.font).fontSize(size).widthOfString(r.text), 0); }
  wrap(text: string, width: number, size = 9, bold = false): string[] { return wrapText(text, width, (t) => this.widthOf(t, size, bold)); }
  height(text: string, width: number, size = 9, bold = false) { return this.wrap(text, width, size, bold).length * size * LEADING; }
  /** Draws at a fixed place and answers how tall it was. Never moves on by itself and never adds a page. */
  text(text: string, x: number, y: number, s: TextStyle = {}): number {
    const { width, align = "left", size = 9, bold = false, color = "#111" } = s;
    const lines = width ? this.wrap(text, width, size, bold) : [text];
    lines.forEach((l, i) => {
      const w = this.widthOf(l, size, bold);
      let at = width && align !== "left" ? x + (align === "right" ? width - w : (width - w) / 2) : x;
      for (const r of this.letters.runs(l, bold)) {
        this.pdf.font(r.font).fontSize(size).fillColor(color).text(r.text, at, y + i * size * LEADING + size * 1.02, { lineBreak: false, baseline: "alphabetic" });
        at += this.pdf.widthOfString(r.text);
      }
    });
    return lines.length * size * LEADING;
  }
  line(x1: number, y: number, x2: number, color = "#d1d5db", w = 0.6) { this.pdf.moveTo(x1, y).lineTo(x2, y).lineWidth(w).strokeColor(color).stroke(); }
  box(x: number, y: number, w: number, h: number, color: string) { this.pdf.rect(x, y, w, h).fill(color); }
  finish(): Promise<Buffer> {
    return new Promise((resolve, reject) => { this.pdf.on("end", () => resolve(Buffer.concat(this.chunks))); this.pdf.on("error", reject); this.pdf.end(); });
  }
}
