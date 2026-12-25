/**
 * Shared by the bedside devices of intensive care and the analysers of the laboratory.
 *
 * Reads the parts of an HL7 version 2 ORU^R01 message (chapter 7, "Observation Reporting", and chapter 2 for the encoding) that a bedside gateway needs:
 * MSH, PID-3, PV1-3, OBR-7 and OBX. HL7's own page of the standard: https://www.hl7.eu/HL7v2x/v25/std25/ch07.html. The meaning of OBX-11 is HL7 table 0085,
 * https://terminology.hl7.org/5.3.0/CodeSystem-v2-0085.html. It does no more than read: which code is which reading is set for each device by the hospital.
 */
export interface Obx { code: string; name: string; type: string; value: string; unit: string; status: string; at: Date | null }
export interface Oru { controlId: string; type: string; version: string; patientIds: string[]; /** The bed of PV1-3, "ward^room^bed". */ bed: string | null; observations: Obx[]; sep: { field: string; enc: string } }
export class Hl7Error extends Error {}

/** Years to minutes at the least, with seconds and a zone where they are given. A time without a zone is taken as India's. */
export function hl7Time(s: string): Date | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d{1,4})?([+-]\d{4})?$/.exec(s.trim());
  if (!m) return null;
  const zone = m[7] ? `${m[7].slice(0, 3)}:${m[7].slice(3)}` : "+05:30", d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}${zone}`);
  // "20261331" is no day, and must not quietly become another one.
  return Number.isNaN(d.getTime()) ? null : d;
}

export interface Segment { name: string; at: (n: number) => string; /** The first component, or another, of a field without its repeats, as plain text. */ part: (n: number, component?: number, sub?: number) => string }
export interface Message { controlId: string; type: string; version: string; sep: Oru["sep"]; plain: (s: string) => string; segments: Segment[] }

/** Splits one message of the given types into segments. What is in them is the business of whoever asked. */
export function readMessage(text: string, types: string[]): Message {
  const lines = text.replace(/^\u000b/, "").replace(/\u001c\r?$/, "").split(/\r\n|\r|\n/).filter((l) => l.length > 0), msh = lines[0] ?? "";
  if (!msh.startsWith("MSH") || msh.length < 8) throw new Hl7Error("The message does not begin with an MSH segment");
  const F = msh[3]!, enc = msh.slice(4, msh.indexOf(F, 4)), [C, R, E, S] = [enc[0] ?? "^", enc[1] ?? "~", enc[2] ?? "\\", enc[3] ?? "&"];
  const plain = (s: string) => (s.includes(E) ? s.split(E).reduce((out, part, i, all) => (i % 2 === 0 ? out + part : out + ({ F, S: C, T: S, R, E }[part] ?? (i === all.length - 1 ? E + part : ""))), "") : s);
  const head = msh.split(F), msg = (head[8] ?? "").split(C), type = msg.slice(0, 2).join("^"), controlId = plain(head[9] ?? "");
  if (!types.includes(type)) throw new Hl7Error(`This address takes ${types.join(" and ")} messages, not ${type || "one without a type"}`);
  if (!controlId) throw new Hl7Error("MSH-10, the message control ID, is missing");
  return {
    controlId, type, version: (head[11] ?? "").split(C)[0]!, sep: { field: F, enc }, plain,
    segments: lines.slice(1).map((line) => { const f = line.split(F), at = (n: number) => f[n] ?? ""; return { name: f[0]!, at, part: (n, c = 1, s = 1) => plain((at(n).split(R)[0]!.split(C)[c - 1] ?? "").split(S)[s - 1] ?? "") }; }),
  };
}

export function parseOru(text: string): Oru {
  const { segments, plain, ...m } = readMessage(text, ["ORU^R01"]), [C, R] = [m.sep.enc[0] ?? "^", m.sep.enc[1] ?? "~"], out: Oru = { ...m, patientIds: [], bed: null, observations: [] };
  let taken: Date | null = null, patients = 0;
  for (const { name: segment, at } of segments) {
    if (segment === "PID") { if (++patients > 1) throw new Hl7Error("One message may be about one patient only"); out.patientIds = at(3).split(R).map((x) => plain(x.split(C)[0]!)).filter(Boolean); }
    else if (segment === "PV1") out.bed = plain(at(3).split(C)[2] ?? "") || null;
    else if (segment === "OBR") taken = hl7Time(at(7).split(C)[0]!);
    else if (segment === "OBX") { const [code = "", name = ""] = at(3).split(C); out.observations.push({ code: plain(code), name: plain(name), type: at(2), value: plain(at(5)), unit: plain(at(6).split(C)[0]!), status: at(11), at: at(14) ? hl7Time(at(14).split(C)[0]!) : taken }); }
  }
  return out;
}

/** The answer a gateway waits for (chapter 2): AA taken, AE taken note of but something was wrong, AR refused. */
export function ackFor(m: { controlId: string; version: string; sep: Oru["sep"] } | null, code: "AA" | "AE" | "AR", words: string, now = new Date(), event = "R01"): string {
  const F = m?.sep.field ?? "|", enc = m?.sep.enc ?? "^~\\&", E = enc[2] ?? "\\", esc = (s: string) => [...s].map((c) => (c === E ? `${E}E${E}` : c === F ? `${E}F${E}` : c === enc[0] ? `${E}S${E}` : c === enc[1] ? `${E}R${E}` : c === enc[3] ? `${E}T${E}` : /[\r\n]/.test(c) ? " " : c)).join("");
  const t = new Date(now.getTime() + 19_800_000).toISOString().replace(/[-:T]/g, "").slice(0, 14), id = `${now.getTime()}`;
  return [["MSH", enc, "SWASTHYA", "", "", "", `${t}+0530`, "", `ACK${enc[0]}${event}`, id, "P", m?.version || "2.5"].join(F), ["MSA", code, m ? esc(m.controlId) : "", esc(words)].join(F)].join("\r") + "\r";
}
