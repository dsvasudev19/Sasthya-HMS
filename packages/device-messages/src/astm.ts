/**
 * The records an analyser sends by ASTM E1394, today CLSI LIS02 (https://clsi.org/shop/standards/lis02/). The standard itself is sold, not published; this was written
 * from the public host interface manual of one analyser (Roche cobas e 411, https://manualmachine.com/roche/cobase411/20441857-interface-manual: record types, O-3
 * specimen, O-12 action code, R-3 to R-9, Q-3) and reads no more than that. What could not be confirmed from a public source stands in UNCONFIRMED below.
 */
export class AstmError extends Error {}

/**
 * Written from general knowledge of the standard, to be checked against LIS02 or the analyser's own manual before a real one is connected:
 *  - L-3 "I" as "nothing is known about what was asked" and "F" as "that was the last answer"; O-26 "Q" as an answer to a question is in the manual above.
 *  - R-13 as the time the test was completed, and R-9 "C" as a corrected result.
 *  - the escapes &F& &S& &R& &E&.
 */
export const UNCONFIRMED = { nothingKnown: "I", lastAnswer: "F", completedAt: 13, corrected: "C" } as const;

export interface AstmRecord { type: string; at: (n: number) => string; /** One component of the first repeat of a field, as plain text. */ part: (n: number, component?: number) => string; repeats: (n: number) => string[] }

/** One message: from H to L. A message without its L was cut off on the way and is refused whole. */
export function parseAstm(text: string): AstmRecord[] {
  const lines = text.split(/\r\n|\r|\n/).filter((l) => l.length > 0), h = lines[0] ?? "";
  if (h[0] !== "H" || h.length < 5) throw new AstmError("The message does not begin with a header record");
  const F = h[1]!, [R, C, E] = [h[2]!, h[3]!, h[4]!];
  if (new Set([F, R, C, E]).size !== 4) throw new AstmError("The header names the same separator twice");
  const plain = (s: string) => (s.includes(E) ? s.split(E).reduce((out, part, i, all) => (i % 2 === 0 ? out + part : out + ({ F, S: C, R, E }[part] ?? (i === all.length - 1 ? E + part : ""))), "") : s).trim();
  const out = lines.map((line) => { const f = line.split(F), at = (n: number) => f[n - 1] ?? "", repeats = (n: number) => at(n).split(R); return { type: (f[0] ?? "").trim().toUpperCase(), at, repeats: (n: number) => repeats(n).map(plain), part: (n: number, c = 1) => plain(repeats(n)[0]!.split(C)[c - 1] ?? "") }; });
  if (out.at(-1)!.type !== "L") throw new AstmError("The message ends without its last record, so a part of it may be missing");
  if (out.slice(1).some((r) => r.type === "H") || out.slice(0, -1).some((r) => r.type === "L")) throw new AstmError("More than one message was sent together");
  return out;
}

const esc = (s: string) => s.replace(/[&|\\^\r\n]/g, (c) => ({ "&": "&E&", "|": "&F&", "\\": "&R&", "^": "&S&" }[c] ?? " "));
const stamp = (d: Date) => new Date(d.getTime() + 19_800_000).toISOString().replace(/[-:T]/g, "").slice(0, 14);
/** The answer to a question about samples: which tests are asked for. No name and no number of a patient goes to the machine: it needs neither. */
export function ordersFor(asked: { label: string; codes: string[] }[], now = new Date()): string {
  const known = asked.filter((a) => a.codes.length), out = [`H|\\^&|||SWASTHYA|||||||P|1|${stamp(now)}`];
  known.forEach((a, i) => { out.push(`P|${i + 1}`, `O|1|${esc(a.label)}||${a.codes.map((c) => `^^^${esc(c)}`).join("\\")}|R||||||N||||||||||||||Q`); });
  out.push(`L|1|${known.length ? UNCONFIRMED.lastAnswer : UNCONFIRMED.nothingKnown}`);
  return out.join("\r") + "\r";
}
