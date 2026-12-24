import { inflateSync } from "node:zlib";

/**
 * Joins PDF files into one, page after page. Written for claim papers: the files are what the hospital scanned or was sent, so nothing in them is
 * trusted. Only what the pages need is carried over (their drawing, pictures, fonts and the filled boxes of a form); scripts, actions and attached
 * files are left behind. A file that is locked with a password, damaged or too large to unpack is refused, and the caller says so on a page of its own.
 */

type Dict = { d: Map<string, Val> };
type Val = { ref: number } | { raw: string } | { a: Val[] } | Dict | { stream: Dict; bytes: Buffer };
export class PdfUnreadable extends Error {}
const bad = (why: string): never => { throw new PdfUnreadable(why); };

const WHITE = new Set([0, 9, 10, 12, 13, 32]), DELIM = new Set([..."()<>[]{}/%"].map((c) => c.charCodeAt(0)));
const MOST = 60 * 1_048_576, DEEP = 60;

class Reader {
  at: number;
  readonly b: Buffer;
  constructor(b: Buffer, at = 0) { this.b = b; this.at = at; }
  skip() {
    for (;;) {
      while (WHITE.has(this.b[this.at]!)) this.at++;
      if (this.b[this.at] !== 0x25) return;
      while (this.at < this.b.length && this.b[this.at] !== 10 && this.b[this.at] !== 13) this.at++;
    }
  }
  word(): string { this.skip(); const s = this.at; while (this.at < this.b.length && !WHITE.has(this.b[this.at]!) && !DELIM.has(this.b[this.at]!)) this.at++; return this.b.toString("latin1", s, this.at); }
  is(s: string) { return this.b.toString("latin1", this.at, this.at + s.length) === s; }
  value(depth = 0): Val {
    if (depth > DEEP) bad("nested too deeply");
    this.skip();
    const c = String.fromCharCode(this.b[this.at] ?? 0), s = this.at;
    if (this.is("<<")) {
      this.at += 2; const d = new Map<string, Val>();
      for (;;) {
        this.skip();
        if (this.is(">>")) { this.at += 2; return { d }; }
        if (this.b[this.at] !== 0x2f) bad("a broken dictionary");
        this.at++; const k = this.word(); d.set(k, this.value(depth + 1));
      }
    }
    if (c === "[") { this.at++; const a: Val[] = []; for (;;) { this.skip(); if (this.b[this.at] === 0x5d) { this.at++; return { a }; } if (this.at >= this.b.length) bad("a broken list"); a.push(this.value(depth + 1)); } }
    if (c === "(") {
      let open = 0;
      for (; this.at < this.b.length; this.at++) { const x = this.b[this.at]; if (x === 0x5c) this.at++; else if (x === 0x28) open++; else if (x === 0x29 && --open === 0) { this.at++; return { raw: this.b.toString("latin1", s, this.at) }; } }
      bad("a broken text");
    }
    if (c === "<") { const e = this.b.indexOf(0x3e, this.at); if (e < 0) bad("a broken text"); this.at = e + 1; return { raw: this.b.toString("latin1", s, this.at) }; }
    if (c === "/") { this.at++; return { raw: `/${this.word()}` }; }
    const w = this.word();
    if (!w) bad("something that is not PDF");
    if (/^\d+$/.test(w)) { // "12 0 R"
      const back = this.at, m = /^[\s\0]+(\d+)[\s\0]+R(?![A-Za-z0-9])/.exec(this.b.toString("latin1", this.at, this.at + 30));
      if (m) { this.at = back + m[0].length; return { ref: Number(w) }; }
    }
    return { raw: w };
  }
}

const num = (v: Val | undefined) => (v && "raw" in v ? Number(v.raw) : NaN);
const name = (v: Val | undefined) => (v && "raw" in v && v.raw.startsWith("/") ? v.raw.slice(1) : null);

class Source {
  private where = new Map<number, { at: number } | { inside: number; n: number }>();
  private made = new Map<number, Val>();
  private packs = new Map<number, Map<number, Val>>();
  private spent = 0;
  root: Val | undefined;
  private readonly b: Buffer;
  constructor(b: Buffer) {
    this.b = b;
    const m = /startxref\s+(\d+)/g, tail = b.toString("latin1", Math.max(0, b.length - 2048));
    let last: RegExpExecArray | null = null; for (let x; (x = m.exec(tail)); ) last = x;
    let at: number | undefined = last ? Number(last[1]) : bad("no index at its end");
    const seen = new Set<number>();
    while (at !== undefined && !Number.isNaN(at)) { if (seen.has(at) || at < 0 || at >= b.length) break; seen.add(at); at = this.index(at); }
    if (!this.root) bad("no pages");
  }
  private trailer(d: Dict, from: { next?: number }) { if (d.d.has("Encrypt")) bad("locked with a password"); this.root ??= d.d.get("Root"); const p = num(d.d.get("Prev")); if (!Number.isNaN(p)) from.next = p; }
  private index(at: number): number | undefined {
    const r = new Reader(this.b, at), out: { next?: number } = {};
    r.skip();
    if (r.is("xref")) {
      r.at += 4;
      for (;;) {
        const w = r.word();
        if (w === "trailer") break;
        const first = Number(w), n = Number(r.word());
        if (!Number.isInteger(first) || !Number.isInteger(n) || n > 500_000) bad("a broken index");
        for (let i = 0; i < n; i++) { const o = Number(r.word()); r.word(); if (r.word() === "n" && !this.where.has(first + i)) this.where.set(first + i, { at: o }); }
      }
      const t = r.value() as Dict;
      if (!("d" in t)) bad("a broken index");
      this.trailer(t, out);
      const extra = num(t.d.get("XRefStm"));
      if (!Number.isNaN(extra)) this.index(extra);
      return out.next;
    }
    const s = this.object(at);
    if (!("stream" in s)) return bad("a broken index");
    this.trailer(s.stream, out);
    const data = this.unpack(s), w = (s.stream.d.get("W") as { a: Val[] }).a.map(num), size = w[0]! + w[1]! + w[2]!, idx = s.stream.d.get("Index");
    const parts = idx && "a" in idx ? idx.a.map(num) : [0, num(s.stream.d.get("Size"))];
    let o = 0;
    const take = (n: number) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + data[o++]!; return v; };
    for (let p = 0; p < parts.length; p += 2) for (let i = 0; i < parts[p + 1]! && o + size <= data.length; i++) {
      const type = w[0] ? take(w[0]) : 1, a = take(w[1]!), b = take(w[2]!), id = parts[p]! + i;
      if (!this.where.has(id) && type === 1) this.where.set(id, { at: a }); else if (!this.where.has(id) && type === 2) this.where.set(id, { inside: a, n: b });
    }
    return out.next;
  }
  private object(at: number): Val {
    const r = new Reader(this.b, at);
    if (!/^\d+$/.test(r.word()) || !/^\d+$/.test(r.word()) || r.word() !== "obj") bad("an object is not where the index says");
    const v = r.value(); r.skip();
    if (!("d" in v) || !r.is("stream")) return v;
    r.at += 6; if (this.b[r.at] === 13) r.at++; if (this.b[r.at] === 10) r.at++;
    const len = num(this.get(v.d.get("Length")));
    let end = r.at + len;
    if (Number.isNaN(len) || !/^\s*endstream/.test(this.b.toString("latin1", end, end + 14))) { end = this.b.indexOf("endstream", r.at); if (end < 0) bad("a broken picture or page"); }
    return { stream: v, bytes: this.b.subarray(r.at, end) };
  }
  private unpack(s: { stream: Dict; bytes: Buffer }): Buffer {
    const f = this.get(s.stream.d.get("Filter")), filter = f && "a" in f ? (f.a.length > 1 ? "?" : name(f.a[0])) : name(f);
    if (!filter) return s.bytes;
    if (filter !== "FlateDecode") bad("packed in a way that is not known");
    let out: Buffer;
    try { out = inflateSync(s.bytes, { maxOutputLength: MOST - this.spent }); } catch { return bad("damaged, or too large to unpack"); }
    this.spent += out.length;
    const dp = this.get(s.stream.d.get("DecodeParms")), p = dp && "a" in dp ? this.get(dp.a[0]) : dp, kind = p && "d" in p ? num(p.d.get("Predictor")) || 1 : 1;
    if (kind < 10) return kind === 1 ? out : bad("packed in a way that is not known");
    const cols = num((p as Dict).d.get("Columns")) || 1, rows = Math.floor(out.length / (cols + 1)), plain = Buffer.alloc(rows * cols);
    for (let y = 0; y < rows; y++) {
      const t = out[y * (cols + 1)]!;
      for (let x = 0; x < cols; x++) {
        const v = out[y * (cols + 1) + 1 + x]!, up = y ? plain[(y - 1) * cols + x]! : 0, left = x ? plain[y * cols + x - 1]! : 0;
        plain[y * cols + x] = t === 0 ? v : t === 1 ? v + left : t === 2 ? v + up : t === 3 ? v + ((left + up) >> 1) : bad("packed in a way that is not known");
      }
    }
    return plain;
  }
  id(n: number): Val {
    const had = this.made.get(n); if (had) return had;
    const w = this.where.get(n); let v: Val = { raw: "null" };
    if (w && "at" in w) v = this.object(w.at);
    else if (w) {
      let pack = this.packs.get(w.inside);
      if (!pack) {
        pack = new Map(); this.packs.set(w.inside, pack);
        const s = this.id(w.inside);
        if (!("stream" in s)) return bad("a broken pack");
        const data = this.unpack(s), first = num(this.get(s.stream.d.get("First"))), count = num(this.get(s.stream.d.get("N"))), r = new Reader(data);
        const heads = Array.from({ length: Math.min(count, 100_000) }, () => [Number(r.word()), Number(r.word())] as const);
        for (const [id, o] of heads) pack.set(id, new Reader(data, first + o).value());
      }
      v = pack.get(n) ?? v;
    }
    this.made.set(n, v); return v;
  }
  get(v: Val | undefined): Val | undefined { for (let i = 0; v && "ref" in v && i < 20; i++) v = this.id(v.ref); return v; }
  /** Its pages in order, each with what it inherits from the tree above it. */
  pages(): Dict[] {
    const out: Dict[] = [], seen = new Set<Val>(), INHERIT = ["Resources", "MediaBox", "CropBox", "Rotate"];
    const walk = (v: Val | undefined, from: Map<string, Val>, depth: number) => {
      const n = this.get(v);
      if (!n || !("d" in n) || seen.has(n) || depth > DEEP) return;
      seen.add(n);
      const own = new Map(from); for (const k of INHERIT) { const x = n.d.get(k); if (x) own.set(k, x); }
      const kids = this.get(n.d.get("Kids"));
      if (kids && "a" in kids) for (const k of kids.a) walk(k, own, depth + 1);
      else if (out.length < 2000) out.push({ d: new Map([...n.d, ...own]) });
    };
    const root = this.get(this.root);
    if (root && "d" in root) walk(root.d.get("Pages"), new Map(), 0);
    return out.length ? out : bad("no pages");
  }
}

/** What only points back into the old file, or could do something when it is opened. */
const LEAVE = new Set(["Parent", "P", "Popup", "A", "AA", "JS", "Dest", "OpenAction", "StructParents", "StructParent", "B", "Metadata", "PieceInfo", "Thumb", "FS", "EF", "AF", "RichMediaContent", "Movie", "Sound", "IRT"]);

export class PdfPack {
  private out: Buffer[] = [Buffer.from("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  private size = this.out[0]!.length;
  private at: number[] = [0, 0, 0]; // 1 the catalogue, 2 the page tree
  private kids: number[] = [];
  private put(id: number, body: Buffer | string) { const b = Buffer.concat([Buffer.from(`${id} 0 obj\n`), typeof body === "string" ? Buffer.from(body, "latin1") : body, Buffer.from("\nendobj\n")]); this.at[id] = this.size; this.out.push(b); this.size += b.length; }

  /** Adds every page of a file and answers how many. Nothing is added when any part of it cannot be read. */
  add(bytes: Buffer): number {
    const back = { out: this.out.length, size: this.size, at: this.at.length, kids: this.kids.length };
    try {
      const src = new Source(bytes), pages = src.pages(), named = new Map<number, number>(), todo: [number, number][] = [];
      const say = (v: Val, depth = 0): string => {
        if (depth > DEEP) bad("nested too deeply");
        if ("raw" in v) return v.raw;
        if ("ref" in v) { let id = named.get(v.ref); if (!id) { id = this.at.push(0) - 1; named.set(v.ref, id); todo.push([v.ref, id]); } return `${id} 0 R`; }
        if ("a" in v) return `[${v.a.map((x) => say(x, depth + 1)).join(" ")}]`;
        const d = "stream" in v ? v.stream.d : v.d;
        return `<<${[...d].filter(([k]) => !LEAVE.has(k)).map(([k, x]) => `/${k} ${say(x, depth + 1)}`).join(" ")}>>`;
      };
      for (const p of pages) {
        const id = this.at.push(0) - 1;
        this.kids.push(id); p.d.set("Type", { raw: "/Page" });
        if (!p.d.has("MediaBox")) p.d.set("MediaBox", { raw: "[0 0 595 842]" });
        this.put(id, say(p).replace(/>>$/, " /Parent 2 0 R>>"));
        for (let t; (t = todo.pop()); ) {
          const v = src.id(t[0]);
          if ("stream" in v) { v.stream.d.set("Length", { raw: String(v.bytes.length) }); this.put(t[1], Buffer.concat([Buffer.from(`${say(v)}\nstream\n`, "latin1"), v.bytes, Buffer.from("\nendstream")])); } else this.put(t[1], say(v));
        }
      }
      return pages.length;
    } catch (e) {
      this.out.length = back.out; this.size = back.size; this.at.length = back.at; this.kids.length = back.kids;
      if (e instanceof PdfUnreadable) throw e;
      throw new PdfUnreadable("damaged");
    }
  }
  finish(title: string): Buffer {
    const text = `<FEFF${Buffer.from(title, "utf16le").swap16().toString("hex")}>`, info = this.at.push(0) - 1;
    this.put(1, "<</Type /Catalog /Pages 2 0 R>>");
    this.put(2, `<</Type /Pages /Count ${this.kids.length} /Kids [${this.kids.map((k) => `${k} 0 R`).join(" ")}]>>`);
    this.put(info, `<</Title ${text} /Producer (Swasthya HMS)>>`);
    const xref = this.size;
    return Buffer.concat([...this.out, Buffer.from(`xref\n0 ${this.at.length}\n0000000000 65535 f \n${this.at.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${this.at.length} /Root 1 0 R /Info ${info} 0 R>>\nstartxref\n${xref}\n%%EOF\n`)]);
  }
}
