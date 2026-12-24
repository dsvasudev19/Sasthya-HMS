import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ACK, AstmLink, checksum, decode, ENQ, EOT, ETB, ETX, framesOf, LONGEST, mllp, MllpReader, NAK, STX } from "./link";

const MSG = "H|\\^&|||e1\rP|1\rO|1|T-1||^^^GLU|R\rR|1|^^^GLU|5.4|mmol/L||N||F\rL|1|N\r";
const T = { answer: 40, busy: 20, silence: 60 }, wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function end(keep: (t: string) => boolean = () => true, times = T) {
  const out: number[] = [], got: string[] = [], notes: string[] = [], sent: boolean[] = [], raw: Buffer[] = [];
  const link = new AstmLink({ write: (b) => { raw.push(b); out.push(...b); }, message: (b) => { const t = decode(b), ok = keep(t); if (ok) got.push(t); return ok; }, note: (w) => notes.push(w), sent: (ok) => sent.push(ok) }, times);
  const last = () => out.at(-1), give = (...x: (Buffer | number)[]) => { for (const b of x) link.data(typeof b === "number" ? Buffer.from([b]) : b); };
  return { link, out, got, notes, sent, raw, last, give };
}
const reframe = (f: Buffer, n: number) => { const body = Buffer.from(f.subarray(1, f.length - 4)); body[0] = 0x30 + n; return Buffer.concat([Buffer.from([STX]), body, Buffer.from(checksum(body)), Buffer.from("\r\n")]); };

describe("the checksum and the frames", () => {
  it("adds every byte after STX up to and with the end mark, in two capital hex digits", () => {
    // By hand: "1" 31 + "A" 41 + ETX 03 = 75; the sum runs over at 256.
    assert.equal(checksum(Buffer.from([0x31, 0x41, ETX])), "75"); assert.equal(checksum(Buffer.from([0xff, 0x02])), "01"); assert.equal(checksum(Buffer.from([0xff, 0xff, 0xff])), "FD"); assert.equal(checksum(Buffer.alloc(0)), "00");
  });
  it("numbers frames 1 to 7 and then from 0, and cuts long records with ETB at 240 bytes", () => {
    const f = framesOf(Array.from({ length: 10 }, (_, i) => `C|${i}`).join("\r")); assert.deepEqual(f.map((x) => String.fromCharCode(x[1]!)).join(""), "1234567012");
    const long = framesOf(`C|${"x".repeat(478)}`); assert.deepEqual(long.map((x) => [x.length, x.at(-5)]), [[247, ETB], [247, ETB], [8, ETX]]); assert.ok(long.every((x) => x[0] === STX && x.at(-1) === 10 && x.at(-2) === 13));
  });
});

describe("taking a message from the machine", () => {
  it("answers ENQ and each frame with ACK, and hands over the whole message", () => {
    const e = end(); e.give(ENQ, ...framesOf(MSG), EOT); assert.deepEqual(e.out, Array(6).fill(ACK)); assert.deepEqual(e.got, [MSG]);
  });
  it("does not care how the network cuts the bytes", () => { const e = end(), all = Buffer.concat([Buffer.from([ENQ]), ...framesOf(MSG), Buffer.from([EOT])]); for (const b of all) e.give(b); assert.deepEqual(e.got, [MSG]); const o = end(); o.give(all); assert.deepEqual(o.got, [MSG]); });
  it("puts a record that came over several frames together again", () => { const m = MSG.replace("L|1", `C|1|I|${"long ".repeat(120)}\rL|1`), e = end(); e.give(ENQ, ...framesOf(m), EOT); assert.deepEqual(e.got, [m]); });
  it("takes a whole message sent in one frame, and one that ends a second later", () => { const body = Buffer.concat([Buffer.from("1"), Buffer.from(MSG), Buffer.from([ETX])]), f = Buffer.concat([Buffer.from([STX]), body, Buffer.from(checksum(body)), Buffer.from("\r\n")]), e = end(); e.give(ENQ, f, EOT); assert.deepEqual(e.got, [MSG]); });
  it("asks again for a damaged frame and takes the good one", () => {
    const e = end(), f = framesOf(MSG), bad = Buffer.from(f[3]!); bad[10]! ^= 1; e.give(ENQ, f[0]!, f[1]!, f[2]!, bad); assert.equal(e.last(), NAK); e.give(f[3]!, f[4]!, EOT); assert.deepEqual(e.got, [MSG]);
    for (const at of [1, 5, f[3]!.length - 5, f[3]!.length - 4, f[3]!.length - 3]) { const x = end(), b = Buffer.from(f[0]!.length > at ? f[0]! : f[3]!); b[at]! ^= 2; x.give(ENQ, b); assert.notEqual(x.last() === ACK && x.out.length > 1, true, `byte ${at}`); }
  });
  it("takes small letters in the checksum", () => { const e = end(), f = framesOf(MSG).map((x) => Buffer.concat([x.subarray(0, -4), Buffer.from(x.subarray(-4).toString("latin1").toLowerCase())])); e.give(ENQ, ...f); assert.equal(e.got.length, 1); });
  it("acknowledges a repeated frame without adding it twice, and refuses one out of order", () => {
    const e = end(), f = framesOf(MSG); e.give(ENQ, f[0]!, f[0]!, f[1]!, f[2]!); assert.equal(e.last(), ACK); e.give(f[4]!); assert.equal(e.last(), NAK); e.give(f[3]!, f[4]!, f[4]!, EOT); assert.deepEqual(e.got, [MSG]);
  });
  it("does not acknowledge the last frame before the message is kept", () => { let ok = false; const e = end(() => ok), f = framesOf(MSG); e.give(ENQ, ...f); assert.equal(e.last(), NAK); assert.equal(e.got.length, 0); ok = true; e.give(f.at(-1)!); assert.equal(e.last(), ACK); assert.deepEqual(e.got, [MSG]); });
  it("drops what broke off, and starts afresh", async () => {
    const f = framesOf(MSG), e = end(); e.give(ENQ, f[0]!, f[1]!, EOT); assert.equal(e.got.length, 0); assert.match(e.notes.join(), /broke off/); e.give(ENQ, f[0]!, ENQ, ...f, EOT); assert.deepEqual(e.got, [MSG]);
    e.give(ENQ, f[0]!); await wait(90); assert.match(e.notes.join(), /fell silent/); e.give(f[1]!); assert.equal(e.got.length, 1); e.give(ENQ, ...f); assert.equal(e.got.length, 2);
  });
  it("takes two messages in one session, numbered on", () => { const f = framesOf(MSG), e = end(); e.give(ENQ, ...f, ...f.map((x, i) => reframe(x, (6 + i) % 8)), EOT); assert.deepEqual(e.got, [MSG, MSG]); });
  it("says nothing to noise on a line that is not open", () => { const e = end(); e.give(Buffer.from("hello\r\n"), framesOf(MSG)[0]!, EOT, ACK, NAK); assert.deepEqual(e.out, []); });
  it("never lets a frame grow without end", () => { const e = end(); e.give(ENQ, Buffer.concat([Buffer.from([STX]), Buffer.alloc(LONGEST.taken + 100, 65)])); assert.equal(e.out[1], NAK); });
});

describe("sending to the machine", () => {
  const answer = "H|\\^&\rL|1|I\r";
  it("asks for the line, waits for each ACK and ends with EOT", () => { const e = end(); e.link.send(answer); assert.deepEqual(e.out, [ENQ]); e.give(ACK, ACK, ACK); assert.deepEqual(e.raw.map((b) => b[0]), [ENQ, STX, STX, EOT]); assert.deepEqual(e.sent, [true]); });
  it("repeats a frame six times and then gives up", () => { const e = end(); e.link.send(answer); e.give(ACK); for (let i = 0; i < 6; i++) e.give(NAK); assert.equal(e.raw.filter((b) => b[0] === STX).length, 7); e.give(NAK); assert.deepEqual([e.raw.at(-1)![0], e.sent], [EOT, [false]]); });
  it("gives up when nobody answers, and asks again when the machine is busy", async () => { const e = end(); e.link.send(answer); await wait(60); assert.deepEqual([e.out, e.sent], [[ENQ, EOT], [false]]); const b = end(); b.link.send(answer); b.give(NAK); await wait(30); assert.deepEqual(b.out, [ENQ, ENQ]); b.link.close(); });
  it("lets the machine go first when both ask at once, and sends afterwards", () => { const e = end(); e.link.send(answer); e.give(ENQ); assert.deepEqual(e.out, [ENQ, ACK]); e.give(...framesOf(MSG), EOT); assert.deepEqual(e.got, [MSG]); assert.equal(e.last(), ENQ); e.give(ACK, ACK, ACK); assert.deepEqual(e.sent, [true]); });
  it("waits with its own message until the machine has finished", () => { const e = end(), f = framesOf(MSG); e.give(ENQ, f[0]!); e.link.send(answer); assert.equal(e.last(), ACK); e.give(...f.slice(1), EOT); assert.equal(e.last(), ENQ); e.link.close(); });
  it("is understood by another end like itself", () => { let a: AstmLink; const got: string[] = []; const b = new AstmLink({ write: (x) => a.data(x), message: (m) => { got.push(decode(m)); return true; } }); a = new AstmLink({ write: (x) => b.data(x), message: () => true }); a.send(MSG); a.send(answer); assert.deepEqual(got, [MSG, answer]); });
});

describe("MLLP", () => {
  const read = (...chunks: Buffer[]) => { const got: string[] = [], noise: string[] = [], r = new MllpReader((b) => got.push(decode(b)), (w) => noise.push(w)); for (const c of chunks) r.data(c); return { got, noise }; };
  it("finds messages however they are cut", () => { const all = Buffer.concat([mllp("MSH|a\rOBX|1"), mllp("MSH|b")]); assert.deepEqual(read(all).got, ["MSH|a\rOBX|1", "MSH|b"]); assert.deepEqual(read(...[...all].map((b) => Buffer.from([b]))).got, ["MSH|a\rOBX|1", "MSH|b"]); });
  it("drops noise and what broke off", () => { const r = read(Buffer.from("noise"), Buffer.from("\x0bMSH|broken"), mllp("MSH|whole")); assert.deepEqual(r.got, ["MSH|whole"]); assert.equal(r.noise.length, 1); });
  it("reads UTF-8 and Latin-1", () => { assert.equal(read(mllp("µmol/L")).got[0], "µmol/L"); assert.equal(read(Buffer.concat([Buffer.from([0x0b]), Buffer.from("µmol/L", "latin1"), Buffer.from([0x1c, 0x0d])])).got[0], "µmol/L"); });
});
