import net from "node:net";
import path from "node:path";
import { ackFor, Hl7Error, readMessage } from "@hms/device-messages/hl7";
import { AstmLink, decode, MllpReader, mllp, TIMES } from "@hms/device-messages/link";
import { labFromAstm } from "@hms/device-messages/lab";
import { Queue } from "./queue";

export interface MachineConfig { name: string; protocol: "HL7" | "ASTM"; /** The key Swasthya showed when the machine was added. */ key: string; /** The machine, or its serial-to-network converter, calls this port. */ listen?: number; /** Or the gateway calls it: "192.168.1.20:4001". */ connect?: string }
export interface Config { /** Address of the hospital's Swasthya with /api, https only. */ server: string; folder: string; /** This computer's address to listen on; every one when left out. */ host?: string; keepRefusedDays?: number; machines: MachineConfig[] }

export function checkConfig(raw: unknown): Config {
  const c = raw as Config, bad = (why: string): never => { throw new Error(`Settings: ${why}`); };
  if (!c || typeof c !== "object") bad("the file is empty");
  let u: URL; try { u = new URL(c.server); } catch { return bad("server must be an address such as https://hospital.example/api"); }
  if (u.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) bad("server must begin with https://, because results of patients travel there");
  if (!c.folder) bad("folder is missing: where waiting messages are kept");
  if (!Array.isArray(c.machines) || !c.machines.length) bad("machines is empty");
  const names = new Set<string>(), ports = new Set<number>();
  for (const m of c.machines) {
    if (!/^[\w -]{1,60}$/.test(m.name ?? "")) bad("every machine needs a name of letters, digits and spaces");
    if (names.has(m.name)) bad(`two machines are called ${m.name}`); names.add(m.name);
    if (m.protocol !== "HL7" && m.protocol !== "ASTM") bad(`${m.name}: protocol must be HL7 or ASTM`);
    if (!/^(Device )?[0-9a-f-]{36}\.[\w-]{20,100}$/i.test(m.key ?? "")) bad(`${m.name}: this is not a key from Swasthya`);
    if ((m.listen === undefined) === (m.connect === undefined)) bad(`${m.name}: give either listen or connect`);
    if (m.listen !== undefined) { if (!Number.isInteger(m.listen) || m.listen < 0 || m.listen > 65535 || (m.listen && ports.has(m.listen))) bad(`${m.name}: listen must be a port of its own`); ports.add(m.listen); }
    if (m.connect !== undefined && !/^[\w.-]+:\d{1,5}$/.test(m.connect)) bad(`${m.name}: connect must be address:port`);
  }
  return c;
}

export type Log = (machine: string, words: string) => void;
type Outcome = "done" | "refused" | "later";

/** One machine: its line, its queue on disk, and what goes on to the server. Nothing of a message is ever logged, only that there was one. */
export class Machine {
  readonly queue: Queue;
  private busy = false; private wait = 0; private timer: NodeJS.Timeout | null = null; private closed = false; private ending = new AbortController();
  private server: net.Server | null = null; private sockets = new Set<net.Socket>();
  constructor(private c: MachineConfig, private o: { server: string; folder: string; host?: string; log: Log; retryMs?: number; times?: ConstructorParameters<typeof AstmLink>[1] }) {
    this.queue = new Queue(path.join(o.folder, c.name.replace(/\W+/g, "-").toLowerCase()));
  }
  private log(words: string) { this.o.log(this.c.name, words); }

  async start(): Promise<number> {
    void this.push();
    if (this.c.connect) { this.call(); return 0; }
    this.server = net.createServer((s) => this.serve(s));
    await new Promise<void>((ok, no) => this.server!.once("error", no).listen(this.c.listen, this.o.host, () => ok()));
    const port = (this.server.address() as net.AddressInfo).port;
    this.log(`waits for the machine on port ${port}`);
    return port;
  }
  async stop() { this.closed = true; this.ending.abort(); if (this.timer) clearTimeout(this.timer); for (const s of this.sockets) s.destroy(); if (this.server) await new Promise((r) => this.server!.close(r)); }

  private call() {
    if (this.closed) return;
    const [host, port] = this.c.connect!.split(":"), s = net.connect(Number(port), host);
    s.once("connect", () => this.log("connected to the machine"));
    s.once("close", () => { if (!this.closed) setTimeout(() => this.call(), 10_000).unref(); });
    this.serve(s);
  }

  private serve(s: net.Socket) {
    this.sockets.add(s); s.setKeepAlive(true, 30_000);
    s.on("error", () => this.log("the line to the machine broke"));
    if (this.c.protocol === "HL7") {
      const reader = new MllpReader((b) => this.hl7(s, decode(b)), (why) => this.log(why));
      s.on("data", (d) => reader.data(d)); s.on("close", () => this.sockets.delete(s));
      return;
    }
    const link = new AstmLink({ write: (b) => void s.write(b), note: (why) => this.log(why), sent: (ok) => this.log(ok ? "an answer went to the machine" : "the machine did not take an answer"), message: (b) => this.astm(link, decode(b)) }, this.o.times ?? TIMES);
    s.on("data", (d) => link.data(d)); s.on("close", () => { link.close(); this.sockets.delete(s); });
  }

  /** On disk first, then the acknowledgement. */
  private keep(text: string): boolean {
    try { this.queue.add(text); } catch { this.log("CANNOT WRITE TO DISK: the machine is told to send again"); return false; }
    this.log("a message was taken"); void this.push(); return true;
  }

  private hl7(s: net.Socket, text: string) {
    const say = (m: Parameters<typeof ackFor>[0], code: "AA" | "AE" | "AR", words: string, event?: string) => void s.write(mllp(ackFor(m, code, words, new Date(), event)));
    let m: ReturnType<typeof readMessage>;
    try { m = readMessage(text, ["ORU^R01", "OUL^R22"]); } catch (e) { this.log("a message of another kind was refused"); return say(null, "AR", e instanceof Hl7Error ? e.message : "Not understood"); }
    if (this.keep(text)) say(m, "AA", "Taken", m.type.split("^")[1]); else say(m, "AE", "Send again");
  }

  private astm(link: AstmLink, text: string): boolean {
    // A question is worth an answer now or not at all, so it is not queued.
    let asks = false; try { const m = labFromAstm(text); asks = m.questions.length > 0 && !m.readings.length; } catch { /* the server says what is wrong with it */ }
    if (!asks) return this.keep(text);
    void this.post(text, 8_000).then(async (r) => { if (r?.ok) { link.send(await r.text()); this.log("a question was passed on"); } else this.log("a question could not be passed on: enter the tests on the machine"); }).catch(() => this.log("a question could not be passed on: enter the tests on the machine"));
    return true;
  }

  private async post(text: string, ms = 30_000): Promise<Response | null> {
    try {
      return await fetch(`${this.o.server.replace(/\/$/, "")}/webhooks/lab-results`, { method: "POST", redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(ms), this.ending.signal]), body: text, headers: { authorization: this.c.key.startsWith("Device ") ? this.c.key : `Device ${this.c.key}`, "content-type": this.c.protocol === "HL7" ? "application/hl7-v2; charset=utf-8" : "text/x-astm; charset=utf-8" } });
    } catch { return null; }
  }

  private async one(name: string): Promise<Outcome> {
    const r = await this.post(this.queue.read(name));
    if (this.closed) return "later"; // sent again after the start; the server drops what it has already
    if (!r) { this.log("Swasthya cannot be reached: messages wait on this computer"); return "later"; }
    await r.arrayBuffer().catch(() => null);
    if (r.ok) return "done";
    // Not understood: the same bytes will not be understood later either. Everything else, a wrong key included, can be put right.
    if ([400, 413, 415, 422].includes(r.status)) { this.log(`Swasthya could not read a message (${r.status}): it lies in the folder "refused"`); return "refused"; }
    this.log(r.status === 401 ? "THE KEY IS NOT ACCEPTED: messages wait until the right key is in the settings" : `Swasthya answered ${r.status}: messages wait on this computer`);
    return "later";
  }

  /** Sends what waits, one at a time and in order. After a failure it waits longer each time, up to a minute. */
  async push() {
    if (this.busy || this.closed) return;
    this.busy = true;
    try {
      for (let list = this.queue.list(); list.length && !this.closed; list = this.queue.list()) {
        const what = await this.one(list[0]!);
        if (what === "later") { this.wait = Math.min(60_000, (this.wait || (this.o.retryMs ?? 2_000) / 2) * 2); if (this.timer) clearTimeout(this.timer); this.timer = setTimeout(() => void this.push(), this.wait); return; }
        this.wait = 0;
        if (what === "done") { this.queue.done(list[0]!); this.log("a message reached Swasthya"); } else this.queue.refuse(list[0]!);
      }
    } finally { this.busy = false; }
  }
}
