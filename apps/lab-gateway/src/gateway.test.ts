// A stand-in analyser and a stand-in server around the real gateway, over real sockets and a real folder.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { ACK, AstmLink, decode, MllpReader, mllp } from "@hms/device-messages/link";
import { checkConfig, Machine, type MachineConfig } from "./gateway";

const KEY = `11111111-1111-4111-8111-111111111111.${"k".repeat(40)}`, ASTM = "H|\\^&\rP|1|||9|Secretname\rO|1|T-1||^^^GLU\rR|1|^^^GLU|5.4|mmol/L||||F\rL|1|N\r", HL7 = "MSH|^~\\&|A|B|||20261224||ORU^R01|42|P|2.5\rPID|||9||Secretname\rOBX|1|NM|GLU||5|mmol/L\r";
let folder: string, server: http.Server, url: string, status = 200, reply = "{}", got: { body: string; type: string; auth: string }[] = [], logs: string[] = [];
const open: { stop: () => Promise<void> }[] = [], sockets: net.Socket[] = [];
const until = async (ok: () => boolean, what: string) => { for (let i = 0; i < 300; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail(what); };
const machine = async (c: Partial<MachineConfig>, to = url) => { const m = new Machine({ name: "Chem 1", protocol: "ASTM", key: KEY, listen: 0, ...c }, { server: to, folder, host: "127.0.0.1", log: (_n, w) => logs.push(w), retryMs: 20 }); open.push(m); return { m, port: await m.start() }; };
const connect = async (port: number) => { const s = net.connect(port, "127.0.0.1"); s.on("error", () => {}); sockets.push(s); await new Promise((r) => s.once("connect", r)); return s; };
/** The analyser's end of an ASTM line. */
const analyser = async (port: number) => { const s = await connect(port), heard: string[] = [], sent: boolean[] = [], link = new AstmLink({ write: (b) => void s.write(b), message: (b) => { heard.push(decode(b)); return true; }, sent: (ok) => sent.push(ok) }); s.on("data", (d) => link.data(d)); return { link, heard, sent }; };
const files = (kind: "waiting" | "refused", name = "chem-1") => readdirSync(path.join(folder, name, kind));

before(async () => {
  server = http.createServer((q, r) => { let b = ""; q.setEncoding("utf8").on("data", (d) => { b += d; }).on("end", () => { got.push({ body: b, type: q.headers["content-type"]!, auth: q.headers.authorization! }); assert.equal(q.url, "/api/webhooks/lab-results"); r.writeHead(status).end(reply); }); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/api`;
});
beforeEach(async () => { for (const s of sockets.splice(0)) s.destroy(); for (const m of open.splice(0)) await m.stop(); if (folder) rmSync(folder, { recursive: true, force: true }); folder = mkdtempSync(path.join(os.tmpdir(), "gw-")); status = 200; reply = "{}"; got = []; logs = []; });
after(async () => { for (const s of sockets) s.destroy(); for (const m of open) await m.stop(); rmSync(folder, { recursive: true, force: true }); server.closeAllConnections(); server.close(); });

describe("the gateway", () => {
  it("passes on an ASTM message with the key of the machine, and logs nothing of it", async () => {
    const { port } = await machine({}), a = await analyser(port); a.link.send(ASTM); await until(() => got.length === 1 && !files("waiting").length, "arrives");
    assert.deepEqual([got[0]!.body, got[0]!.auth, got[0]!.type, a.sent], [ASTM, `Device ${KEY}`, "text/x-astm; charset=utf-8", [true]]); assert.ok(!/Secretname|T-1|5\.4/.test(logs.join(" ")), logs.join());
  });
  it("answers HL7 with an ACK that names the message, and refuses other kinds", async () => {
    const { port } = await machine({ protocol: "HL7" }), s = await connect(port), acks: string[] = [], r = new MllpReader((b) => acks.push(decode(b))); s.on("data", (d) => r.data(d));
    s.write(mllp(HL7)); await until(() => acks.length === 1 && got.length === 1, "acknowledged"); assert.match(acks[0]!, /\rMSA\|AA\|42\|/); assert.equal(got[0]!.body, HL7);
    s.write(mllp(HL7.replace("ORU^R01", "ADT^A01"))); await until(() => acks.length === 2, "refused"); assert.match(acks[1]!, /MSA\|AR/); assert.equal(got.length, 1); assert.ok(!/Secretname/.test(logs.join(" ")));
  });
  it("keeps messages on disk while the server is away, also over a restart, and sends them in order", async () => {
    status = 503; const one = await machine({}), a = await analyser(one.port); for (const n of ["1", "2", "3"]) a.link.send(ASTM.replace("5.4", n)); await until(() => files("waiting").length === 3, "kept"); await one.m.stop();
    if (process.platform !== "win32") assert.equal(statSync(path.join(folder, "chem-1/waiting", files("waiting")[0]!)).mode & 0o777, 0o600);
    writeFileSync(path.join(folder, "chem-1/waiting/x.msg.part"), "half"); got = []; status = 200; await machine({}); await until(() => files("waiting").length === 0, "sent after the restart"); assert.deepEqual(got.map((g) => /\|(\d)\|mmol/.exec(g.body)![1]).filter((x, i, all) => x !== all[i - 1]), ["1", "2", "3"], "one that was on its way at the stop may come twice; the server drops the second");
  });
  it("tries again by itself, waits on a wrong key, and puts aside only what cannot be read", async () => {
    status = 401; const { port } = await machine({}), a = await analyser(port); a.link.send(ASTM); await until(() => got.length >= 3, "tries again"); assert.equal(files("waiting").length, 1); assert.match(logs.join(), /KEY IS NOT ACCEPTED/);
    status = 400; await until(() => files("refused").length === 1, "put aside"); assert.equal(files("waiting").length, 0); status = 200; got = []; a.link.send(ASTM); await until(() => got.length === 1, "the next one is not held up");
  });
  it("does not take a message it cannot write down", async () => {
    const { m, port } = await machine({}); m.queue.add = () => { throw new Error("disk full"); }; const a = await analyser(port); a.link.send(ASTM); await until(() => a.sent.length === 1, "given up"); assert.deepEqual([a.sent, got.length], [[false], 0]);
  });
  it("carries a question to the server and the answer back to the machine, and never queues one", async () => {
    reply = "H|\\^&\rP|1\rO|1|T-1||^^^GLU|R\rL|1|F\r"; const { port } = await machine({}), a = await analyser(port), q = "H|\\^&\rQ|1|^T-1||ALL||||||||O\rL|1\r"; a.link.send(q); await until(() => a.heard.length === 1, "answered"); assert.equal(a.heard[0], reply); assert.equal(files("waiting").length, 0);
    status = 503; a.link.send(q); await until(() => logs.some((l) => /could not be passed on/.test(l)), "said"); assert.equal(files("waiting").length, 0);
  });
  it("can call the machine instead", async () => {
    const heard: number[] = [], conv = net.createServer((s) => { sockets.push(s); s.on("data", (d) => heard.push(...d)); s.write(Buffer.from([5])); }); await new Promise<void>((r) => conv.listen(0, "127.0.0.1", r));
    await machine({ listen: undefined, connect: `127.0.0.1:${(conv.address() as net.AddressInfo).port}` }); await until(() => heard[0] === ACK, "answers the converter"); conv.close();
  });
  it("refuses settings that cannot work or would send results in the clear", () => {
    const ok = { server: "https://x.example/api", folder: "d", machines: [{ name: "A", protocol: "HL7", key: KEY, listen: 4101 }] }, m = ok.machines[0]!; assert.equal(checkConfig(ok).machines.length, 1);
    for (const bad of [null, {}, { ...ok, server: "http://x.example/api" }, { ...ok, server: "x" }, { ...ok, folder: "" }, { ...ok, machines: [] }, ...[{ name: "" }, { protocol: "XML" }, { key: "abc" }, { listen: undefined }, { connect: "a:1" }, { listen: 70000 }].map((x) => ({ ...ok, machines: [{ ...m, ...x }] })), { ...ok, machines: [m, m] }, { ...ok, machines: [m, { ...m, name: "B" }] }]) assert.throws(() => checkConfig(bad), /^Error: Settings:/);
  });
});
