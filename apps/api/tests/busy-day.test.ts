import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";
import { openLabOrders } from "../src/lab";
import { plainFont } from "../src/paper";
import { hospital, type Hospital } from "./moneyKit";

// What a hospital with thousands of records asks for all day: answered by the database, not by reading everything, and with the same answer.
let h: Hospital, main: string, other: string;
before(async () => {
  h = await hospital("busyday");
  main = (await h.raw((tx) => tx.branch.findFirstOrThrow({ where: { tenantId: h.T.tenantId } }))).id;
  other = (await h.raw((tx) => tx.branch.create({ data: { tenantId: h.T.tenantId, code: "TWO", name: "Second branch" } }))).id;
});
after(async () => { await h.done(); });

describe("a pharmacy with more medicines than one page holds", () => {
  let last: { id: string };
  before(async () => {
    await h.raw((tx) => tx.medicine.createMany({ data: Array.from({ length: 230 }, (_, i) => ({ tenantId: h.T.tenantId, name: `Amoxy ${String(i).padStart(3, "0")}`, pricePaise: 100, reorderLevel: 0, active: i >= 5 })) }));
    // The only one with something on the shelf; it is not low, and by name it comes after 230 others.
    last = await h.medicine("Zincovit Test", 1_000, 20);
  });
  const names = async (q: string) => ((await h.ok(h.call(h.pharm, "GET", `/medicines${q}`), 200)) as { id: string; name: string; onHand: number }[]);

  it("gives the medicines it is asked for by id, wherever they stand in the alphabet", async () => {
    assert.ok(!(await names("")).some((m) => m.id === last.id), "not on the first page");
    const [m, ...rest] = await names(`?ids=${last.id}`);
    assert.equal(m!.onHand, 20); assert.equal(rest.length, 0);
    assert.equal((await h.call(h.pharm, "GET", "/medicines?ids=nonsense")).status, 400);
    assert.deepEqual(await names(`?ids=${last.id}&low=1`), [], "it is not low");
  });
  it("finds the low ones among all of them", async () => {
    await h.raw((tx) => tx.medicine.update({ where: { id: last.id }, data: { reorderLevel: 20 } }));
    await h.raw((tx) => tx.medicine.updateMany({ where: { tenantId: h.T.tenantId, name: { startsWith: "Amoxy" } }, data: { active: false } }));
    assert.deepEqual((await names("?low=1")).map((m) => m.id), [last.id]);
    assert.equal((await names("?low=1&all=1")).length, 231, "with the ones no longer sold, past the first page of 200");
    await h.raw((tx) => tx.medicine.updateMany({ where: { tenantId: h.T.tenantId, name: { startsWith: "Amoxy" } }, data: { active: true } }));
  });
  it("counts them for the home screen: on sale, at or below the level, with nothing expired counted as stock", async () => {
    const low = async () => (await h.ok(h.call(h.pharm, "GET", "/pharmacy/dashboard"), 200)).lowStock as number;
    assert.equal(await low(), 231);
    await h.raw((tx) => tx.medicine.update({ where: { id: last.id }, data: { reorderLevel: 19 } }));
    assert.equal(await low(), 230);
    await h.raw((tx) => tx.stockBatch.updateMany({ where: { medicineId: last.id }, data: { expiryDate: new Date(Date.now() - 2 * 86_400_000) } }));
    assert.equal(await low(), 231);
  });
});

describe("the laboratory's open orders", () => {
  it("come in order across branches, page after page, without the finished ones", async () => {
    const p = await h.patient("Many Tests"), at = (min: number) => new Date(Date.UTC(2026, 5, 1, 9, min));
    const S = ["ORDERED", "COLLECTED", "RESULTED", "RELEASED", "CANCELLED"] as const;
    await h.raw((tx) => tx.labOrder.createMany({ data: Array.from({ length: 30 }, (_, i) => ({ tenantId: h.T.tenantId, branchId: i % 3 ? main : other, orderNo: `T-${i}`, patientId: p.id, status: S[i % 5]!, createdAt: at((i * 7) % 30) })) }));
    const read = (branches: string[], o: Parameters<typeof openLabOrders>[3], statuses: Parameters<typeof openLabOrders>[2] = ["ORDERED", "COLLECTED", "RESULTED"]) => h.raw((tx) => openLabOrders(tx, branches, statuses, o));
    const all = (await h.raw((tx) => tx.labOrder.findMany({ where: { patientId: p.id, status: { in: ["ORDERED", "COLLECTED", "RESULTED"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] })));
    assert.equal(all.length, 18);
    assert.deepEqual((await read([main, other], { limit: 50 })).map((o) => o.id), all.map((o) => o.id));
    const first = await read([main, other], { limit: 7 }), end = all[6]!;
    assert.deepEqual(first.map((o) => o.id), all.slice(0, 7).map((o) => o.id));
    assert.deepEqual((await read([main, other], { limit: 7, before: { at: end.createdAt, id: end.id } })).map((o) => o.id), all.slice(7, 14).map((o) => o.id));
    assert.deepEqual((await read([other], { limit: 50 }, ["COLLECTED"])).map((o) => o.id), all.filter((o) => o.branchId === other && o.status === "COLLECTED").map((o) => o.id));
    assert.deepEqual((await read([main, other], { limit: 4, oldestFirst: true })).map((o) => o.id), all.slice(-4).reverse().map((o) => o.id));
    assert.deepEqual(await read([], { limit: 4 }), []);
  });
});

describe("the letters of a printed paper", () => {
  it("are the same tables, unpacked once: every length and checksum holds", () => {
    const woff = readFileSync(createRequire(import.meta.url).resolve("@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff")), font = plainFont(woff);
    assert.equal(font.readUInt32BE(0), woff.readUInt32BE(4), "the kind of font");
    const n = font.readUInt16BE(4); assert.equal(n, woff.readUInt16BE(12));
    const sum = (b: Buffer) => { let t = 0; const padded = Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]); for (let i = 0; i < padded.length; i += 4) t = (t + padded.readUInt32BE(i)) >>> 0; return t; };
    for (let i = 0; i < n; i++) {
      const row = 12 + i * 16, tag = font.toString("latin1", row, row + 4), at = font.readUInt32BE(row + 8), table = Buffer.from(font.subarray(at, at + font.readUInt32BE(row + 12)));
      assert.equal(at % 4, 0, tag);
      if (tag === "head") table.writeUInt32BE(0, 8); // holds the checksum of the whole file, left out of its own
      assert.equal(sum(table), font.readUInt32BE(row + 4), tag);
    }
    assert.equal(plainFont(font), font, "a plain font stays as it is");
  });
});
