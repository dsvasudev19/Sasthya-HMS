// One file out of many papers: every page arrives, in order, and a file that cannot be read changes nothing.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import PDFKit from "pdfkit";
import { PdfPack, PdfUnreadable } from "../src/pdfJoin";

const make = (texts: string[], o: object = {}) => new Promise<Buffer>((done) => { const p = new PDFKit({ autoFirstPage: false, ...o }), b: Buffer[] = []; p.on("data", (x: Buffer) => b.push(x)); p.on("end", () => done(Buffer.concat(b))); for (const t of texts) { p.addPage(); p.text(t); } p.end(); });
/** A file as newer programs write it: the objects packed together, and the index a packed table with differences between its rows. */
function modern(text: string): Buffer {
  const inside = [[3, "<</Type /Pages /Kids [4 0 R] /Count 1 /MediaBox [0 0 300 300] /Resources <</Font <</F 5 0 R>>>>>>"], [4, "<</Type /Page /Parent 3 0 R /Contents 6 0 R /AA <</O <</S /JavaScript /JS (app.alert\\(1\\))>>>>>>"], [5, "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>"]] as const;
  let at = 0; const heads = inside.map(([id, b]) => { const h = `${id} ${at}`; at += b.length + 1; return h; }).join(" ") + " ", pack = deflateSync(heads + inside.map(([, b]) => b).join(" "));
  const page = Buffer.from(`BT /F 20 Tf 20 200 Td (${text}) Tj ET`), parts: Buffer[] = [Buffer.from("%PDF-1.5\n")], where: number[] = [];
  const put = (id: number, dict: string, data?: Buffer) => { where[id] = Buffer.concat(parts).length; parts.push(Buffer.from(`${id} 0 obj\n${dict}`), ...(data ? [Buffer.from("\nstream\n"), data, Buffer.from("\nendstream")] : []), Buffer.from("\nendobj\n")); };
  put(1, "<</Type /Catalog /Pages 3 0 R>>"); put(6, `<</Length ${page.length}>>`, page); put(2, `<</Type /ObjStm /N 3 /First ${heads.length} /Filter /FlateDecode /Length ${pack.length}>>`, pack);
  where[7] = Buffer.concat(parts).length;
  const rows = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i === 0 ? [0, 0, 0, 0] : [3, 4, 5].includes(i) ? [2, 0, 2, i - 3] : [1, where[i]! >> 8, where[i]! & 255, 0]));
  const table = deflateSync(Buffer.from(rows.flatMap((r, y) => [2, ...r.map((v, x) => (v - (y ? rows[y - 1]![x]! : 0)) & 255)])));
  parts.push(Buffer.from(`7 0 obj\n<</Type /XRef /Size 8 /W [1 2 1] /Root 1 0 R /Filter /FlateDecode /DecodeParms <</Predictor 12 /Columns 4>> /Length ${table.length}>>\nstream\n`), table, Buffer.from(`\nendstream\nendobj\nstartxref\n${where[7]}\n%%EOF`));
  return Buffer.concat(parts);
}
/** With poppler on this computer the pages are read back by another program; without it only our own reader looks. */
const read = (b: Buffer): string[] | null => {
  const dir = mkdtempSync(path.join(tmpdir(), "join-"));
  try { writeFileSync(path.join(dir, "a.pdf"), b); return execFileSync("pdftotext", [path.join(dir, "a.pdf"), "-"], { stdio: ["ignore", "pipe", "ignore"] }).toString().split("\f").slice(0, -1).map((t) => t.trim()); }
  catch (e) { if ((e as { code?: string }).code === "ENOENT") return null; throw e; } finally { rmSync(dir, { recursive: true }); }
};

describe("many papers in one file", () => {
  it("puts every page in order, from old and new kinds of files, and leaves scripts behind", async () => {
    const p = new PdfPack();
    assert.equal(p.add(await make(["First", "Second"])), 2); assert.equal(p.add(modern("Third")), 1); assert.equal(p.add(await make(["Fourth"])), 1);
    const out = p.finish("Claim file ₹"), pages = read(out);
    if (pages) assert.deepEqual(pages, ["First", "Second", "Third", "Fourth"]);
    assert.equal(new PdfPack().add(out), 4); assert.doesNotMatch(out.toString("latin1"), /JavaScript/);
  });
  it("refuses a locked, cut or invented file and keeps what it had", async () => {
    const p = new PdfPack(), good = await make(["Kept"]); p.add(good);
    const locked = await make(["Secret"], { userPassword: "x", pdfVersion: "1.7" });
    assert.throws(() => p.add(locked), /password/);
    for (const b of [good.subarray(0, 300), Buffer.from("%PDF-1.4 nonsense"), Buffer.from(good.toString("latin1").replace("/Kids [", "/Kids (("), "latin1"), Buffer.from("%PDF-1.4\n1 0 obj\n" + "[".repeat(5000) + "\nxref\n0 1\ntrailer\n<</Root 1 0 R>>\nstartxref\n5\n%%EOF")]) assert.throws(() => p.add(b), PdfUnreadable);
    const loop = Buffer.from("%PDF-1.4\n1 0 obj\n<</Pages 2 0 R>>\nendobj\n2 0 obj\n<</Kids [2 0 R 2 0 R]>>\nendobj\nxref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000042 00000 n \ntrailer\n<</Root 1 0 R>>\nstartxref\n86\n%%EOF");
    assert.throws(() => p.add(loop), PdfUnreadable);
    assert.equal(new PdfPack().add(p.finish("x")), 1);
  });
});
