import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { inflateSync } from "node:zlib";

/** The letters our papers can print, shared by both ways of drawing them (paper.ts and anyScript.ts): which file has which script, and how a line is cut into them. */
const require = createRequire(import.meta.url);
export const SCRIPTS = ["latin", "latin-ext", "devanagari"] as const;
type Script = (typeof SCRIPTS)[number];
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

const nameOf = (s: Script, bold: boolean) => `${s}-${bold ? 700 : 400}`;
const fontFile = (name: string) => { if (!files.has(name)) files.set(name, plainFont(readFileSync(require.resolve(`@fontsource/noto-sans/files/noto-sans-${name}-normal.woff`)))); return files.get(name)!; };

export interface Run { font: string; text: string }
interface Glyphs { font: { hasGlyphForCodePoint(c: number): boolean } }

/** The fonts of one document. Each is read when the first letter needs it: most papers are in English and need two of them. */
export class Letters {
  private known = new Map<string, Glyphs>();
  constructor(private pdf: PDFKit.PDFDocument) {}
  private has(name: string, cp: number) {
    let g = this.known.get(name);
    if (!g) { this.pdf.registerFont(name, fontFile(name)); this.pdf.font(name); this.known.set(name, (g = (this.pdf as unknown as { _font: Glyphs })._font)); }
    return g.font.hasGlyphForCodePoint(cp);
  }
  /** Leaves the document on whichever font it looked at last. A letter of a script we carry no file for prints as "?", never as a wrong letter. */
  runs(text: string, bold: boolean): Run[] {
    const out: Run[] = [], names = SCRIPTS.map((s) => nameOf(s, bold));
    for (const ch of plainSigns(text)) {
      const cp = ch.codePointAt(0)!, last = out.at(-1);
      // Spaces, joiners and vowel signs stay with the word they are in, or the shaping of Hindi would break.
      const font = last && this.has(last.font, cp) ? last.font : names.find((n) => this.has(n, cp));
      const [f, t] = font ? [font, ch] : [last?.font ?? names[0]!, /\p{M}|\p{Cf}/u.test(ch) ? "" : "?"];
      if (last?.font === f) last.text += t; else if (t) out.push({ font: f, text: t });
    }
    return out;
  }
}

/** Signs doctors and laboratories type that none of our fonts has, in letters that mean the same. */
const PLAIN: Record<string, string> = { "≥": ">=", "≤": "<=", "≈": "~", "→": "->", "←": "<-", "↑": "(up)", "↓": "(down)", "α": "alpha", "β": "beta", "γ": "gamma", "δ": "delta", "μ": "µ", "−": "-", "‑": "-", "\u2009": " ", "\u202f": " ", "\u200b": "" };
export const plainSigns = (s: string) => s.normalize("NFC").replace(/[≥≤≈→←↑↓αβγδμ−‑\u2009\u202f\u200b]/g, (c) => PLAIN[c]!);

/** Breaks at spaces; a word longer than the line (a long code, a name without spaces) breaks inside, between whole letters. */
export function wrapText(text: string, width: number, widthOf: (s: string) => number): string[] {
  return text.split(/\r?\n/).flatMap((para) => {
    const lines: string[] = [];
    let line = "";
    for (const word of para.split(/ +/)) {
      const next = line ? `${line} ${word}` : word;
      if (widthOf(next) <= width) { line = next; continue; }
      if (line) lines.push(line);
      line = "";
      for (const { segment } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(word)) { if (line && widthOf(line + segment) > width) { lines.push(line); line = ""; } line += segment; }
    }
    return [...lines, line];
  });
}
/** Height of a line for a letter size, the same everywhere: Hindi letters reach higher and lower than English ones. */
export const LEADING = 1.32;
