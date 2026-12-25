import PDFKit from "pdfkit";

/** A one-page paper that nobody could take for a real one. */
export const specimen = (title: string, who: string, lines: string[]): Promise<Buffer> => new Promise((done, fail) => {
  const pdf = new PDFKit({ size: "A4", margin: 60, info: { Title: `SPECIMEN ${title}`, CreationDate: new Date(0) } }), out: Buffer[] = [];
  pdf.on("data", (c: Buffer) => out.push(c)).on("end", () => done(Buffer.concat(out))).on("error", fail);
  pdf.save().rotate(-52, { origin: [297, 421] }).font("Helvetica-Bold").fontSize(96).fillColor("#b45309").fillOpacity(0.14).text("SPECIMEN", 40, 370, { width: 520, align: "center", lineBreak: false }).restore();
  pdf.fillOpacity(1).fillColor("#b45309").font("Helvetica-Bold").fontSize(11).text("SPECIMEN - made-up paper for a demonstration. Not a medical or legal document.", 60, 60);
  pdf.fillColor("black").fontSize(20).text(title, 60, 100).font("Helvetica").fontSize(12).moveDown(0.6).text(`Name: ${who}`).moveDown(0.8);
  for (const l of lines) pdf.text(l).moveDown(0.4);
  pdf.end();
});
