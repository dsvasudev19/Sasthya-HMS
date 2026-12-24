import assert from "node:assert/strict";
import { describe, it } from "node:test";
import PDFDocument from "pdfkit";
import { anyScript } from "../src/anyScript";
import { plainSigns } from "../src/fonts";
import { prescriptionPdf, sampleLabelsPdf, type RxData } from "../src/pdf";
import { barcodePng } from "../src/codes";

const rx = (o: { name?: string; allergy?: string; advice?: string; how?: string }): RxData => ({
  hospital: { name: "Swasthya Clinic" }, doctor: { name: "Dr Test" }, patient: { fullName: o.name ?? "Asha Rao", patientNo: "P-1", allergies: o.allergy ? [o.allergy] : [] }, date: new Date(), rxNo: "RX-1", signed: true, channel: "IN_PERSON", vitals: null,
  advice: o.advice, items: [{ name: "Paracetamol", dose: "1", frequency: "1-0-1", durationDays: 3, instructions: o.how, quantity: 6 }],
});
const fonts = (b: Buffer) => [...new Set([...b.toString("latin1").matchAll(/\/BaseFont \/([\w+-]+)/g)].map((m) => m[1]!.replace(/^\w{6}\+/, "")))].sort();

describe("papers in the patient's own script", () => {
  it("carry a font that has the letters, for a name, an allergy or an instruction", async () => {
    for (const o of [{ name: "रोहन शर्मा" }, { allergy: "पेनिसिलिन" }, { advice: "खाने के बाद लें" }, { how: "खाने के बाद" }]) assert.ok(fonts(await prescriptionPdf(rx(o))).some((f) => f.startsWith("NotoSans")), JSON.stringify(o));
    assert.deepEqual(fonts(await prescriptionPdf(rx({ name: "Zoë Müller", advice: "Rest – 3 days" }))).filter((f) => f.startsWith("Noto")), [], "nothing changes for what the built-in fonts have");
    assert.ok(fonts(await sampleLabelsPdf([{ patient: "रोहन शर्मा", orderNo: "L-1", tests: "HB", when: new Date(), barcode: await barcodePng("L-1", {}), copy: 1, of: 1 }])).some((f) => f.startsWith("NotoSans")));
  });
  it("write signs no font has in letters that mean the same", () => {
    assert.equal(plainSigns("INR ≥ 3, β-hCG ↑ → repeat"), "INR >= 3, beta-hCG (up) -> repeat");
    const all: string[] = [], pdf = new PDFDocument(), text = pdf.text.bind(pdf);
    pdf.text = ((s: string, ...a: never[]) => { all.push(s); return text(s, ...a); }) as never;
    anyScript(pdf).font("Helvetica").fontSize(10).text("SpO₂ ≤ 90%", 40, 40);
    assert.ok(all.join("").includes("<= 90%"), all.join("|"));
  });
  it("take the room they need: a long instruction runs over several lines, and what follows starts below it", () => {
    const pdf = anyScript(new PDFDocument({ size: "A4", margin: 44 })).font("Helvetica").fontSize(10), long = "खाने के बाद एक गोली पानी के साथ लें ".repeat(12).trim();
    const h = pdf.heightOfString(long, { width: 300 }); assert.ok(h > 40, String(h));
    pdf.text(long, 44, 100, { width: 300 }); assert.ok(Math.abs(pdf.y - 100 - h) < 1);
    pdf.text("Next line"); assert.ok(pdf.y > 100 + h);
    for (let i = 0; i < 40; i++) pdf.text(long, { width: 300 });
    assert.ok(pdf.bufferedPageRange().count >= 1 && pdf.y < 842, "it goes on to the next page");
  });
});
