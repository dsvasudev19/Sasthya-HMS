/**
 * The wire between an analyser and the gateway. Two ways:
 *
 * MLLP, for HL7: <VT> message <FS><CR> (IHE PaLM TF-2x, https://ihe.net/uploadedFiles/Documents/PaLM/IHE_PaLM_TF_Vol2x.pdf; "Transport Specification: MLLP", HL7).
 *
 * ASTM E1381, today CLSI LIS01 (https://clsi.org/shop/standards/lis01/, https://store.astm.org/e1381-95.html), also over a serial-to-network converter. The standard is
 * sold, not published. Written from the public manual of one analyser (https://manualmachine.com/roche/cobase411/20441857-interface-manual): ENQ asks for the line,
 * ACK gives it; each frame is <STX> number text <ETB or ETX> checksum <CR><LF>, numbered 1 to 7, then 0; the checksum is the sum of every byte after STX up to and
 * with ETB or ETX, its last two hexadecimal digits; at most 240 bytes of text; ACK or NAK for each; after six repeats the sender gives up; EOT ends.
 * Not confirmed from a public source, and kept in TIMES and LONGEST: 30 seconds as the longest silence of a sender (that manual says 15), and frames longer than 240 bytes, which are taken but never sent.
 */
export const VT = 0x0b, FS = 0x1c, CR = 0x0d, LF = 0x0a, STX = 0x02, ETX = 0x03, EOT = 0x04, ENQ = 0x05, ACK = 0x06, NAK = 0x15, ETB = 0x17;
export const TIMES = { answer: 15_000, busy: 10_000, silence: 30_000 } as const;
export const LONGEST = { sent: 240, taken: 64_000, message: 4 * 1024 * 1024 } as const;
const REPEATS = 6;

/** UTF-8 where the bytes are UTF-8, otherwise Latin-1, in which many machines write "µ". */
export const decode = (b: Uint8Array): string => { try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return Buffer.from(b).toString("latin1"); } };

export const checksum = (b: Uint8Array): string => (b.reduce((n, x) => (n + x) & 0xff, 0)).toString(16).toUpperCase().padStart(2, "0");

/** The frames of one message, one record to a frame as the machines do it, a long record over several. */
export function framesOf(message: string): Buffer[] {
  const out: Buffer[] = [];
  let n = 1;
  for (const record of message.split("\r").filter(Boolean)) {
    const text = Buffer.from(`${record}\r`, "latin1");
    for (let i = 0; i < text.length; i += LONGEST.sent) {
      const body = Buffer.concat([Buffer.from(String(n)), text.subarray(i, i + LONGEST.sent), Buffer.from([i + LONGEST.sent < text.length ? ETB : ETX])]);
      out.push(Buffer.concat([Buffer.from([STX]), body, Buffer.from(checksum(body)), Buffer.from([CR, LF])]));
      n = (n + 1) % 8;
    }
  }
  return out;
}

/** Collects messages between VT and FS CR, however the network cuts them. */
export class MllpReader {
  private held = Buffer.alloc(0);
  constructor(private onMessage: (message: Buffer) => void, private onNoise: (why: string) => void = () => {}) {}
  data(chunk: Uint8Array) {
    this.held = Buffer.concat([this.held, chunk]);
    for (;;) {
      const from = this.held.indexOf(VT);
      if (from < 0) { this.held = Buffer.alloc(0); return; }
      const to = this.held.indexOf(Buffer.from([FS, CR]), from);
      if (to < 0) { this.held = this.held.subarray(from); if (this.held.length > LONGEST.message) { this.held = Buffer.alloc(0); this.onNoise("a message without an end was dropped"); } return; }
      // A second start inside means that the first message broke off.
      const start = this.held.subarray(from, to).lastIndexOf(VT) + from;
      if (start !== from) this.onNoise("a message broke off and was dropped");
      const message = Buffer.from(this.held.subarray(start + 1, to));
      this.held = this.held.subarray(to + 2);
      this.onMessage(message);
    }
  }
}
export const mllp = (message: string) => Buffer.concat([Buffer.from([VT]), Buffer.from(message, "utf8"), Buffer.from([FS, CR])]);

export interface LinkEvents {
  write: (b: Buffer) => void;
  /** A whole message, H to L. The last frame is only acknowledged once this has returned true: by then it must be safely kept. */
  message: (text: Buffer) => boolean;
  /** Something for the log. Never holds a word of what was sent. */
  note?: (why: string) => void;
  /** What became of a message given to `send`. */
  sent?: (ok: boolean) => void;
}

/** One end of an E1381 line: takes messages, and sends some of its own when the line is free. */
export class AstmLink {
  private state: "idle" | "taking" | "asking" | "sending" = "idle";
  private frame: number[] | null = null; private expected = 1; private last: Buffer | null = null;
  private text: Buffer[] = []; private size = 0;
  private out: Buffer[][] = []; private at = 0; private tries = 0; private asks = 0; private timer: NodeJS.Timeout | null = null;
  constructor(private on: LinkEvents, private times: { answer: number; busy: number; silence: number } = TIMES) {}

  private byte(b: number) { this.on.write(Buffer.from([b])); }
  private after(ms: number, fn: () => void) { this.stop(); this.timer = setTimeout(fn, ms); this.timer.unref?.(); }
  private stop() { if (this.timer) clearTimeout(this.timer); this.timer = null; }
  close() { this.stop(); this.reset(); this.out = []; }
  private reset() { if (this.size) this.on.note?.("a message broke off before its end and was dropped"); this.text = []; this.size = 0; this.frame = null; this.expected = 1; this.last = null; this.state = "idle"; }

  data(chunk: Uint8Array) { for (const b of chunk) this.take(b); }
  private take(b: number) {
    if (this.state === "asking" || this.state === "sending") return this.answer(b);
    if (this.frame) {
      this.frame.push(b);
      const f = this.frame, end = f.length - 5;
      // STX … ETB/ETX, two of checksum, CR, LF
      if (b === LF && end > 0 && (f[end] === ETX || f[end] === ETB) && f.at(-2) === CR) { this.frame = null; this.whole(Buffer.from(f)); this.quiet(); }
      else if (b === ENQ || b === EOT) { this.frame = null; this.take(b); }
      else if (b === STX && f.length > 1) this.frame = [STX];
      else if (f.length > LONGEST.taken + 7) { this.frame = null; this.byte(NAK); }
      return;
    }
    if (b === ENQ) { if (this.state === "taking") this.reset(); this.state = "taking"; this.expected = 1; this.last = null; this.byte(ACK); this.quiet(); }
    else if (this.state === "taking" && b === STX) { this.frame = [STX]; this.quiet(); }
    else if (this.state === "taking" && b === EOT) { this.reset(); this.stop(); this.next(); }
  }
  private quiet() { this.after(this.times.silence, () => { this.on.note?.("the machine fell silent in the middle"); this.reset(); this.next(); }); }

  private whole(f: Buffer) {
    const body = f.subarray(1, f.length - 4), sum = f.subarray(f.length - 4, f.length - 2).toString("latin1").toUpperCase();
    if (checksum(body) !== sum) { this.on.note?.("a frame arrived damaged and was asked for again"); return this.byte(NAK); }
    // Our ACK got lost and the same frame comes again: acknowledged, not added twice.
    if (this.last?.equals(f)) return this.byte(ACK);
    if (body[0] !== 0x30 + this.expected) { this.on.note?.("a frame came out of order"); return this.byte(NAK); }
    const text = Buffer.from(body.subarray(1, body.length - 1)), ends = body[body.length - 1] === ETX;
    if (this.size + text.length > LONGEST.message) { this.on.note?.("a message was too long"); return this.byte(NAK); }
    const all = [...this.text, text];
    if (ends) {
      const message = Buffer.concat(all), at = Math.max(message.lastIndexOf(CR, message.length - 2), message.lastIndexOf(LF, message.length - 2)) + 1;
      if (message[at] === 0x4c) { // the last record, L
        if (!this.on.message(message)) return this.byte(NAK);
        this.text = []; this.size = 0; this.accept(f); return;
      }
    }
    this.text = all; this.size += text.length; this.accept(f);
  }
  private accept(f: Buffer) { this.last = f; this.expected = (this.expected + 1) % 8; this.byte(ACK); }

  /** Queues a message for the machine. It goes as soon as the line is free. */
  send(message: string) { this.out.push(framesOf(message)); this.next(); }
  private next() { if (this.state === "idle" && this.out.length) { this.asks = 0; this.ask(); } }
  private ask() { this.state = "asking"; this.byte(ENQ); this.after(this.times.answer, () => { this.byte(EOT); this.finish(false); }); }
  private finish(ok: boolean) { this.stop(); this.out.shift(); this.state = "idle"; this.at = 0; this.tries = 0; this.on.sent?.(ok); this.next(); }
  private put() { this.on.write(this.out[0]![this.at]!); this.after(this.times.answer, () => { this.byte(EOT); this.finish(false); }); }
  private answer(b: number) {
    if (this.state === "asking") {
      if (b === ACK) { this.state = "sending"; this.at = 0; this.tries = 0; this.put(); }
      else if (b === NAK) { if (++this.asks > REPEATS) return this.finish(false); this.state = "idle"; this.after(this.times.busy, () => this.next2()); }
      // Both asked at once: the machine goes first, and we ask again when it is done.
      else if (b === ENQ) { this.state = "idle"; this.take(ENQ); }
      return;
    }
    // EOT in place of an answer: the machine wants the line. The message is finished as far as it goes; a machine that needs it asks again.
    if (b === ACK || b === EOT) { this.tries = 0; if (++this.at >= this.out[0]!.length) { this.byte(EOT); this.finish(true); } else if (b === EOT) { this.byte(EOT); this.finish(false); } else this.put(); }
    else if (b === NAK) { if (++this.tries > REPEATS) { this.byte(EOT); this.finish(false); } else this.put(); }
  }
  private next2() { if (this.state === "idle" && this.out.length) this.ask(); }
}
