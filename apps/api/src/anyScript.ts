import { LEADING, Letters, plainSigns, wrapText } from "./fonts";

/**
 * The papers drawn with PDF's built-in fonts (prescriptions, labels, summaries, reports) have no letters beyond Western European ones: a name, an allergy
 * or an instruction in Hindi came out as other signs. Text the built-in fonts can show is drawn exactly as before; anything else goes piece by piece
 * through Noto Sans, the font of the bills (paper.ts).
 */

/** What the built-in fonts can show (Windows-1252). */
const BUILT_IN = /^[\t\n\r\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/;
interface Inner { _font: { name: string }; _fontSize: number }
type Options = PDFKit.Mixins.TextOptions;

export function anyScript<D extends PDFKit.PDFDocument>(pdf: D): D {
  const text = pdf.text.bind(pdf) as (...a: unknown[]) => typeof pdf, height = pdf.heightOfString.bind(pdf), width = pdf.widthOfString.bind(pdf), inner = pdf as unknown as Inner;
  const letters = new Letters(pdf);
  let busy = false; // the piece being drawn has its font already, and pdfkit asks for its width on the way
  /** Runs `f` with the font and size as they are, and puts them back. */
  const aside = <T>(f: (bold: boolean, size: number) => T): T => { const { name } = inner._font, size = inner._fontSize; busy = true; try { return f(/bold/i.test(name), size); } finally { busy = false; pdf.font(name).fontSize(size); } };

  const wide = (s: string, bold: boolean, size: number) => letters.runs(s, bold).reduce((w, r) => { pdf.font(r.font).fontSize(size); return w + width(r.text); }, 0);
  const wrap = (s: string, room: number, bold: boolean, size: number) => wrapText(s, room, (t) => wide(t, bold, size));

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
        for (const r of letters.runs(l, bold)) { pdf.font(r.font).fontSize(size); text(r.text, at, top + size * 0.95, { lineBreak: false, baseline: "alphabetic" }); at += width(r.text); }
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
