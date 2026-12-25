import PDFKit from "pdfkit";
import { isDemoPaper } from "./demo";

/** Every document we print. A demonstration hospital's pages say so across the sheet, under the text, so that no print-out passes for a real one. */
export default class PDFDocument extends PDFKit {
  override addPage(options?: PDFKit.PDFDocumentOptions): this {
    super.addPage(options);
    if (isDemoPaper()) this.stamp("DEMO · MADE UP");
    return this;
  }
  private stamp(words: string) {
    const d = this as unknown as { _font: unknown; _fontSize: number; _fillColor: unknown }, was = { font: d._font, size: d._fontSize, fill: d._fillColor, x: this.x, y: this.y };
    const { width, height } = this.page, across = Math.hypot(width, height) * 0.72;
    this.save().font("Helvetica-Bold").fontSize(10);
    const size = (10 * across) / this.widthOfString(words);
    this.fontSize(size).fillColor("#b45309").fillOpacity(0.13).rotate((-Math.atan2(height, width) * 180) / Math.PI, { origin: [width / 2, height / 2] })
      .text(words, width / 2 - across / 2, height / 2 - size / 2, { lineBreak: false }).restore();
    d._font = was.font; d._fontSize = was.size; this.x = was.x; this.y = was.y;
    this.fillColor("black").fillOpacity(1); d._fillColor = was.fill;
  }
}
