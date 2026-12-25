import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import PDFDocument from "pdfkit";
import { anyScript } from "../src/anyScript";
import { fontFile, OTHER_SCRIPT, plainSigns } from "../src/fonts";
import { Paper } from "../src/paper";
import { mendShaping } from "../src/shaping";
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

describe("the scripts of India", () => {
  // The answers of HarfBuzz 1.6.4 (harfbuzzjs) for the same font files: glyph, x and y of every letter, and the width of the word at the end.
  const answers = JSON.parse(readFileSync(new URL("./fixtures/shaping.json", import.meta.url), "utf8")) as Record<string, Record<string, Record<string, number[]>>>;
  const library = createRequire(createRequire(import.meta.url).resolve("pdfkit"))("fontkit") as { create(b: Buffer): { layout(s: string): { glyphs: { id: number }[]; positions: { xAdvance: number; xOffset: number; yOffset: number }[] } } };

  it("join, split and stack their letters as the reference does, in both weights", () => {
    assert.equal(Object.keys(answers).length, 9);
    for (const [script, weights] of Object.entries(answers)) for (const [weight, words] of Object.entries(weights)) {
      const font = library.create(fontFile(script, Number(weight))); mendShaping(font);
      for (const [word, want] of Object.entries(words)) {
        const r = font.layout(word), got: number[] = []; let x = 0;
        r.glyphs.forEach((g, i) => { const p = r.positions[i]!; got.push(g.id, Math.round(x + p.xOffset), Math.round(p.yOffset)); x += p.xAdvance; });
        assert.deepEqual([...got, Math.round(x)], want, `${script} ${weight}: ${word}`);
      }
    }
  });
  it("each reach the paper in letters of their own, on bills and on prescriptions", async () => {
    for (const [script, weights] of Object.entries(answers)) {
      const words = Object.keys(weights["400"]!).slice(0, 6).join(" "), p = new Paper("A4", "Test");
      p.text(words, 40, 40, { width: 300 });
      for (const pdf of [await p.finish(), await prescriptionPdf(rx({ name: words, advice: words }))]) assert.ok(fonts(pdf).some((f) => new RegExp(script === "devanagari" ? "NotoSans" : script, "i").test(f)), `${script}: ${fonts(pdf).join()}`);
    }
  });
  it("words in a script we have no letters for are named as that, once, and never printed as something else", () => {
    assert.equal(plainSigns("Advice: کھانے کے بعد ایک گولی لیں, thrice"), `Advice: ${OTHER_SCRIPT}, thrice`);
    assert.equal(plainSigns("रोहन மருந்து Zoë 5 Ω"), "रोहन மருந்து Zoë 5 Ω");
  });
});
