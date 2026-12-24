import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type PDFDocument from "pdfkit";

/**
 * The papers drawn with PDF's built-in fonts (prescriptions, labels, summaries, reports) have no letters beyond Western European ones: a name, an allergy
 * or an instruction in Hindi came out as other signs. Text the built-in fonts can show is drawn exactly as before; anything else goes piece by piece
 * through Noto Sans, the font of the bills (paper.ts). A letter of a script we carry no file for prints as "?", never as a wrong letter.
 */
const require = createRequire(import.meta.url);
const SCRIPTS = ["latin", "latin-ext", "devanagari"] as const;
const files = new Map<string, Buffer>();
const fontFile = (key: string) => { if (!files.has(key)) files.set(key, readFileSync(require.resolve(`@fontsource/noto-sans/files/noto-sans-${key}-normal.woff`))); return files.get(key)!; };

/** What the built-in fonts can show (Windows-1252). */
const BUILT_IN = /^[\t\n\r\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/;
/** Signs doctors and laboratories type that none of our fonts has, in letters that mean the same. */
const PLAIN: Record<string, string> = { "≥": ">=", "≤": "<=", "≈": "~", "→": "->", "←": "<-", "↑": "(up)", "↓": "(down)", "α": "alpha", "β": "beta", "γ": "gamma", "δ": "delta", "μ": "µ", "−": "-", "‑": "-", "\u2009": " ", "\u202f": " ", "\u200b": "" };
export const plainSigns = (s: string) => s.normalize("NFC").replace(/[≥≤≈→←↑↓αβγδμ−‑\u2009\u202f\u200b]/g, (c) => PLAIN[c]!);

const LEADING = 1.32;
interface Inner { _font: { name: string; font: { hasGlyphForCodePoint(c: number): boolean } }; _fontSize: number }
type Options = PDFKit.Mixins.TextOptions;

export function anyScript(pdf: InstanceType<typeof PDFDocument>): InstanceType<typeof PDFDocument> {
  const text = pdf.text.bind(pdf) as (...a: unknown[]) => typeof pdf, height = pdf.heightOfString.bind(pdf), width = pdf.widthOfString.bind(pdf), inner = pdf as unknown as Inner;
  const known = new Map<string, Inner["_font"]>();
  const has = (font: string, cp: number) => { if (!known.has(font)) { pdf.registerFont(font, fontFile(font)); pdf.font(font); known.set(font, inner._font); } return known.get(font)!.font.hasGlyphForCodePoint(cp); };
  let busy = false; // the piece being drawn has its font already, and pdfkit asks for its width on the way
  /** Runs `f` with the font and size as they are, and puts them back. */
  const aside = <T>(f: (bold: boolean, size: number) => T): T => { const { name } = inner._font, size = inner._fontSize; busy = true; try { return f(/bold/i.test(name), size); } finally { busy = false; pdf.font(name).fontSize(size); } };

  const runs = (s: string, bold: boolean) => {
    const out: { font: string; text: string }[] = [], names = SCRIPTS.map((x) => `${x}-${bold ? 700 : 400}`);
    for (const ch of s) {
      const cp = ch.codePointAt(0)!, last = out.at(-1);
      // Spaces, joiners and vowel signs stay with the word they are in, or the shaping of Hindi would break.
      const font = last && has(last.font, cp) ? last.font : names.find((n) => has(n, cp));
      const [f, t] = font ? [font, ch] : [last?.font ?? names[0]!, /\p{M}|\p{Cf}/u.test(ch) ? "" : "?"];
      if (last?.font === f) last.text += t; else if (t) out.push({ font: f, text: t });
    }
    return out;
  };
  const wide = (s: string, bold: boolean, size: number) => runs(s, bold).reduce((w, r) => { pdf.font(r.font).fontSize(size); return w + width(r.text); }, 0);
  const wrap = (s: string, room: number, bold: boolean, size: number) => s.split(/\r?\n/).flatMap((para) => {
    const lines: string[] = [];
    let line = "";
    for (const word of para.split(/ +/)) {
      const next = line ? `${line} ${word}` : word;
      if (wide(next, bold, size) <= room) { line = next; continue; }
      if (line) lines.push(line);
      line = "";
      for (const { segment } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(word)) { if (line && wide(line + segment, bold, size) > room) { lines.push(line); line = ""; } line += segment; }
    }
    return [...lines, line];
  });

  pdf.text = ((given: unknown, a?: number | Options, b?: number, c?: Options) => {
    const s = plainSigns(String(given ?? ""));
    if (BUILT_IN.test(s)) return text(s, a, b, c);
    const o: Options = (typeof a === "object" ? a : c) ?? {}, x = typeof a === "number" ? a : pdf.x, y = b ?? pdf.y, room = o.width ?? pdf.page.width - pdf.page.margins.right - x;
    aside((bold, size) => {
      const step = size * LEADING, foot = pdf.page.height - pdf.page.margins.bottom;
      let lines = o.lineBreak === false ? [s] : wrap(s, room, bold, size), top = y;
      if (typeof o.height === "number") lines = lines.slice(0, Math.max(1, Math.floor(o.height / step)));
      for (const l of lines) {
        if (o.lineBreak !== false && typeof o.height !== "number" && top + step > foot && top > pdf.page.margins.top) { pdf.addPage(); top = pdf.page.margins.top; }
        const w = wide(l, bold, size);
        let at = o.align === "right" ? x + room - w : o.align === "center" ? x + (room - w) / 2 : x;
        for (const r of runs(l, bold)) { pdf.font(r.font).fontSize(size); text(r.text, at, top + size * 0.95, { lineBreak: false, baseline: "alphabetic" }); at += width(r.text); }
        top += step;
      }
      pdf.x = x; pdf.y = top;
    });
    return pdf;
  }) as typeof pdf.text;
  pdf.heightOfString = (given: string, o: Options = {}) => { const s = plainSigns(String(given)); return BUILT_IN.test(s) ? height(s, o) : aside((bold, size) => wrap(s, o.width ?? pdf.page.width - pdf.page.margins.right - pdf.x, bold, size).length * size * LEADING); };
  pdf.widthOfString = (given: string, o?: Options) => { const s = plainSigns(String(given)); return busy || BUILT_IN.test(s) ? width(s, o) : aside((bold, size) => wide(s, bold, size)); };
  return pdf;
}
