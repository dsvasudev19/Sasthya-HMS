import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { pipeline } from "node:stream/promises";
import { Readable, Writable } from "node:stream";
import { compare, opening, outdated, sealing } from "./lib.mjs";

const key = randomBytes(32);
const through = async (data, t, cut = 65_536) => { const out = []; await pipeline(Readable.from((function* () { for (let i = 0; i < data.length; i += cut) yield data.subarray(i, i + cut); if (!data.length) yield data; })()), t, new Writable({ write(c, _e, d) { out.push(c); d(); } })); return Buffer.concat(out); };

test("a backup opens to what went in, whatever its size, and only with its key", async () => {
  for (const n of [0, 1, 1024 * 1024 - 1, 1024 * 1024, 1024 * 1024 + 1, 3_500_000]) {
    const data = randomBytes(n), sealed = await through(data, sealing(key));
    assert.ok((await through(sealed, opening(key), 7_001)).equals(data), `${n} bytes`); assert.ok(n < 100 || !sealed.includes(data.subarray(0, 50)));
  }
  await assert.rejects(through(await through(randomBytes(500), sealing(key)), opening(randomBytes(32))), /key is not the one/);
});
test("a backup that was changed, cut short, put in another order or added to does not open", async () => {
  const sealed = await through(randomBytes(2_500_000), sealing(key)), piece = 20 + 1024 * 1024, head = 14;
  const changed = Buffer.from(sealed); changed[1_500_000] ^= 1; await assert.rejects(through(changed, opening(key)), /damaged/);
  await assert.rejects(through(sealed.subarray(0, 2_000_000), opening(key)), /end is missing/);
  await assert.rejects(through(sealed.subarray(0, head + 2 * piece), opening(key)), /end is missing/); // cut exactly between two pieces
  await assert.rejects(through(Buffer.concat([sealed.subarray(0, head), sealed.subarray(head + piece, head + 2 * piece), sealed.subarray(head, head + piece), sealed.subarray(head + 2 * piece)]), opening(key)), /damaged/);
  await assert.rejects(through(Buffer.concat([sealed, sealed.subarray(head)]), opening(key)), /after its end/);
  await assert.rejects(through(Buffer.from("PGDMP something else entirely"), opening(key)), /not one of our/);
});
test("old backups: every day of two weeks, then one a week, then one a month, and never the newest or a stranger's file", () => {
  const now = Date.UTC(2027, 0, 1), name = (d) => `hms-${new Date(now - d * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "")}T200000Z.dump.sealed`, keep = { days: 14, weeks: 8, months: 12 };
  const all = Array.from({ length: 500 }, (_, i) => name(i + 1)), gone = outdated([...all, "notes.txt", "hms-old.dump"], now, keep), left = all.filter((f) => !gone.includes(f));
  assert.deepEqual(all.slice(0, 13).filter((f) => gone.includes(f)), []); assert.ok(left.length >= 14 + 6 + 9 && left.length <= 14 + 8 + 12, `${left.length} kept`); assert.ok(!gone.includes("notes.txt"));
  assert.deepEqual(outdated([name(900)], now, keep), []);
});
test("a restore that lost a row or a rupee is found", () => {
  const was = { rows: { "hms.patients": 10 }, sums: { payments: { h: "a", n: 1 } } };
  assert.deepEqual(compare(was, structuredClone(was)), []); assert.equal(compare(was, { rows: { "hms.patients": 9 }, sums: { payments: { h: "b", n: 1 } } }).length, 2); assert.equal(compare(was, { rows: {}, sums: {} }).length, 2);
});
