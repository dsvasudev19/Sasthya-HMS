import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { inflateSync } from "node:zlib";
import { mendShaping } from "./shaping";

/** The letters our papers can print, shared by both ways of drawing them (paper.ts and anyScript.ts): which file has which script, and how a line is cut into them. */
const require = createRequire(import.meta.url);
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

/** Where each script is. Written out in full, because the build looks for the packages a server needs by these names (scripts/build-server.mjs). */
const FILES: Record<string, (weight: number) => string> = {
  latin: (w) => require.resolve(`@fontsource/noto-sans/files/noto-sans-latin-${w}-normal.woff`),
  "latin-ext": (w) => require.resolve(`@fontsource/noto-sans/files/noto-sans-latin-ext-${w}-normal.woff`),
  devanagari: (w) => require.resolve(`@fontsource/noto-sans/files/noto-sans-devanagari-${w}-normal.woff`),
  bengali: (w) => require.resolve(`@fontsource/noto-sans-bengali/files/noto-sans-bengali-bengali-${w}-normal.woff`),
  gurmukhi: (w) => require.resolve(`@fontsource/noto-sans-gurmukhi/files/noto-sans-gurmukhi-gurmukhi-${w}-normal.woff`),
  gujarati: (w) => require.resolve(`@fontsource/noto-sans-gujarati/files/noto-sans-gujarati-gujarati-${w}-normal.woff`),
  oriya: (w) => require.resolve(`@fontsource/noto-sans-oriya/files/noto-sans-oriya-oriya-${w}-normal.woff`),
  tamil: (w) => require.resolve(`@fontsource/noto-sans-tamil/files/noto-sans-tamil-tamil-${w}-normal.woff`),
  telugu: (w) => require.resolve(`@fontsource/noto-sans-telugu/files/noto-sans-telugu-telugu-${w}-normal.woff`),
  kannada: (w) => require.resolve(`@fontsource/noto-sans-kannada/files/noto-sans-kannada-kannada-${w}-normal.woff`),
  malayalam: (w) => require.resolve(`@fontsource/noto-sans-malayalam/files/noto-sans-malayalam-malayalam-${w}-normal.woff`),
};
/** The scripts of India stand one after the other in Unicode, 128 places each. */
const BLOCKS = ["devanagari", "bengali", "gurmukhi", "gujarati", "oriya", "tamil", "telugu", "kannada", "malayalam"];
export const scriptsFor = (cp: number) => (cp >= 0x900 && cp < 0x900 + BLOCKS.length * 0x80 ? [BLOCKS[Math.floor((cp - 0x900) / 0x80)]!] : ["latin", "latin-ext", "devanagari"]);

export const fontFile = (script: string, weight: number) => { const key = `${script}-${weight}`; if (!files.has(key)) files.set(key, plainFont(readFileSync(FILES[script]!(weight)))); return files.get(key)!; };

export interface Run { font: string; text: string }
interface Glyphs { font: { hasGlyphForCodePoint(c: number): boolean } }

/** The fonts of one document. Each is read when the first letter needs it: most papers are in English and need two of them. */
export class Letters {
  private known = new Map<string, Glyphs>();
  constructor(private pdf: PDFKit.PDFDocument) {}
  private has(name: string, cp: number) {
    let g = this.known.get(name);
    if (!g) {
      const [, script, weight] = /^(.*)-(\d+)$/.exec(name)!;
      this.pdf.registerFont(name, fontFile(script!, Number(weight))); this.pdf.font(name);
      g = (this.pdf as unknown as { _font: Glyphs })._font; mendShaping(g.font);
      this.known.set(name, g);
    }
    return g.font.hasGlyphForCodePoint(cp);
  }
  /** Leaves the document on whichever font it looked at last. A sign we have no file for prints as "?", never as a wrong one. */
  runs(text: string, bold: boolean): Run[] {
    const out: Run[] = [], weight = bold ? 700 : 400;
    for (const ch of plainSigns(text)) {
      const cp = ch.codePointAt(0)!, last = out.at(-1);
      // Spaces, joiners and vowel signs stay with the word they are in, or the shaping of Hindi would break.
      const font = last && this.has(last.font, cp) ? last.font : scriptsFor(cp).map((s) => `${s}-${weight}`).find((n) => this.has(n, cp));
      const [f, t] = font ? [font, ch] : [`latin-${weight}`, /\p{M}|\p{Cf}/u.test(ch) ? "" : "?"];
      if (last?.font === f) last.text += t; else if (t) out.push({ font: f, text: t });
    }
    return out;
  }
}

/** Printed in place of words in a script we carry no letters for (Urdu, say), so that nobody takes a row of question marks for a slip of the printer. */
export const OTHER_SCRIPT = "(in a script we cannot print, see the screen)";
const OTHER = "(?!\\p{Script=Latin}|\\p{Script=Devanagari}|\\p{Script=Bengali}|\\p{Script=Gurmukhi}|\\p{Script=Gujarati}|\\p{Script=Oriya}|\\p{Script=Tamil}|\\p{Script=Telugu}|\\p{Script=Kannada}|\\p{Script=Malayalam})\\p{L}[\\p{M}\\p{Cf}]*";
const OTHER_WORDS = new RegExp(`(?:${OTHER}){2,}(?:[\\s،,.-]+(?:${OTHER})+)*`, "gu");

/** Signs doctors and laboratories type that none of our fonts has, in letters that mean the same. */
const PLAIN: Record<string, string> = { "≥": ">=", "≤": "<=", "≈": "~", "→": "->", "←": "<-", "↑": "(up)", "↓": "(down)", "α": "alpha", "β": "beta", "γ": "gamma", "δ": "delta", "μ": "µ", "−": "-", "‑": "-", "\u2009": " ", "\u202f": " ", "\u200b": "" };
export const plainSigns = (s: string) => s.normalize("NFC").replace(/[≥≤≈→←↑↓αβγδμ−‑\u2009\u202f\u200b]/g, (c) => PLAIN[c]!).replace(OTHER_WORDS, OTHER_SCRIPT);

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
