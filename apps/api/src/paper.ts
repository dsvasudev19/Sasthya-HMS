import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { inflateSync } from "node:zlib";
import PDFDocument from "pdfkit";

/**
 * Text for printed bills in Noto Sans, so names in Hindi or Marathi and the rupee sign print as they should (PDF's built-in fonts have neither).
 * The font comes in separate files per script; a line that mixes scripts is drawn piece by piece. Letters of a script we carry no file for print as "?".
 */
const require = createRequire(import.meta.url);
const SCRIPTS = ["latin", "latin-ext", "devanagari"] as const;
const files = new Map<string, Buffer>();

/**
 * A web font (WOFF 1) as the plain font inside it. The font reader unpacks a web font in JavaScript for every single paper, which kept the server from
 * answering anybody else for that long; unpacked once here, a paper takes a tenth of the time.
 */
export function plainFont(woff: Buffer): Buffer {
  if (woff.toString("latin1", 0, 4) !== "wOFF") return woff;
  const n = woff.readUInt16BE(12), parts: Buffer[] = [], head = Buffer.alloc(12 + n * 16), log = Math.floor(Math.log2(n));
  woff.copy(head, 0, 4, 8); // the kind of font
  head.writeUInt16BE(n, 4); head.writeUInt16BE(2 ** log * 16, 6); head.writeUInt16BE(log, 8); head.writeUInt16BE(n * 16 - 2 ** log * 16, 10);
  for (let i = 0, at = head.length; i < n; i++) {
    const e = 44 + i * 20, from = woff.readUInt32BE(e + 4), packed = woff.readUInt32BE(e + 8), length = woff.readUInt32BE(e + 12), raw = woff.subarray(from, from + packed);
    const table = packed < length ? inflateSync(raw) : raw, row = 12 + i * 16;
    woff.copy(head, row, e, e + 4); woff.copy(head, row + 4, e + 16, e + 20); // its name and checksum
    head.writeUInt32BE(at, row + 8); head.writeUInt32BE(length, row + 12);
    parts.push(table, Buffer.alloc((4 - (length % 4)) % 4));
    at += length + ((4 - (length % 4)) % 4);
  }
  return Buffer.concat([head, ...parts]);
}
const fontFile = (script: string, bold: boolean) => {
  const key = `${script}-${bold ? 700 : 400}`;
  if (!files.has(key)) files.set(key, plainFont(readFileSync(require.resolve(`@fontsource/noto-sans/files/noto-sans-${key}-normal.woff`))));
  return files.get(key)!;
};
interface Glyphs { font: { hasGlyphForCodePoint(c: number): boolean } }
interface Run { font: string; text: string }
export interface TextStyle { width?: number; align?: "left" | "right" | "center"; size?: number; bold?: boolean; color?: string }

const LEADING = 1.32;

export class Paper {
  readonly pdf: PDFKit.PDFDocument;
  private chunks: Buffer[] = [];
  private known = new Map<string, Glyphs>();
  constructor(size: "A4" | "A5" | [number, number], title: string) {
    this.pdf = new PDFDocument({ size, margin: 0, bufferPages: true, font: undefined as never, info: { Title: title, Producer: "Swasthya HMS" } });
    this.pdf.on("data", (c: Buffer) => this.chunks.push(c));
  }
  /** Each font is read when the first letter needs it: most papers are in English and need two of the six. */
  private glyphs(name: string): Glyphs {
    let g = this.known.get(name);
    if (!g) {
      const [script, bold] = name.split(/-(bold)$/) as [string, string?];
      this.pdf.registerFont(name, fontFile(script, !!bold));
      this.known.set(name, (g = (this.pdf.font(name) as unknown as { _font: Glyphs })._font));
    }
    return g;
  }
  private runs(text: string, bold: boolean): Run[] {
    const out: Run[] = [];
    for (const ch of text.normalize("NFC")) {
      const cp = ch.codePointAt(0)!;
      const has = (f: string) => this.glyphs(f).font.hasGlyphForCodePoint(cp);
      const last = out.at(-1);
      // Spaces, joiners and vowel signs stay with the word they are in, or the shaping of Hindi would break.
      const font = last && has(last.font) ? last.font : SCRIPTS.map((s) => `${s}${bold ? "-bold" : ""}`).find(has);
      const [f, t] = font ? [font, ch] : [`latin${bold ? "-bold" : ""}`, /\p{M}|\p{Cf}/u.test(ch) ? "" : "?"];
      if (last?.font === f) last.text += t; else if (t) out.push({ font: f!, text: t });
    }
    return out;
  }
  widthOf(text: string, size = 9, bold = false) { return this.runs(text, bold).reduce((w, r) => w + this.pdf.font(r.font).fontSize(size).widthOfString(r.text), 0); }
  /** Breaks at spaces; a word longer than the line (a long code, a name without spaces) breaks inside. */
  wrap(text: string, width: number, size = 9, bold = false): string[] {
    const lines: string[] = [];
    for (const para of text.split("\n")) {
      let line = "";
      for (const word of para.split(/ +/)) {
        const next = line ? `${line} ${word}` : word;
        if (this.widthOf(next, size, bold) <= width) { line = next; continue; }
        if (line) lines.push(line);
        line = "";
        for (const { segment } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(word)) {
          if (line && this.widthOf(line + segment, size, bold) > width) { lines.push(line); line = ""; }
          line += segment;
        }
      }
      lines.push(line);
    }
    return lines;
  }
  height(text: string, width: number, size = 9, bold = false) { return this.wrap(text, width, size, bold).length * size * LEADING; }
  /** Draws at a fixed place and answers how tall it was. Never moves on by itself and never adds a page. */
  text(text: string, x: number, y: number, s: TextStyle = {}): number {
    const { width, align = "left", size = 9, bold = false, color = "#111" } = s;
    const lines = width ? this.wrap(text, width, size, bold) : [text];
    lines.forEach((l, i) => {
      const w = this.widthOf(l, size, bold);
      let at = width && align !== "left" ? x + (align === "right" ? width - w : (width - w) / 2) : x;
      for (const r of this.runs(l, bold)) {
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
