/**
 * How often a medicine is taken, in the few spellings used on Indian prescriptions. The code is what is stored and printed; anything else a doctor
 * types is kept as typed. Nothing here suggests a dose: it only reads what was written, to fill in a quantity and to print it in words.
 */
export interface Frequency { code: string; words: string; /** Counts of units through one day, when the code itself gives them. */ perDay?: number; /** One dose every so many days. */ everyDays?: number }
export const FREQUENCIES: Frequency[] = [
  { code: "1-0-1", words: "morning and night", perDay: 2 },
  { code: "1-1-1", words: "morning, noon and night", perDay: 3 },
  { code: "1-0-0", words: "in the morning", perDay: 1 },
  { code: "0-0-1", words: "at night", perDay: 1 },
  { code: "0-1-0", words: "at noon", perDay: 1 },
  { code: "1-1-1-1", words: "four times a day", perDay: 4 },
  { code: "SOS", words: "only when needed" },
  { code: "Alternate days", words: "one day yes, one day no", everyDays: 2 },
  { code: "Once a week", words: "the same day every week", everyDays: 7 },
  { code: "Once now", words: "a single dose" },
];
/** Shorthand a doctor may type instead. */
const SHORT: Record<string, string> = {
  od: "1-0-0", qd: "1-0-0", bd: "1-0-1", bid: "1-0-1", tds: "1-1-1", tid: "1-1-1", qid: "1-1-1-1", qds: "1-1-1-1", hs: "0-0-1", noct: "0-0-1", sos: "SOS", prn: "SOS",
  eod: "Alternate days", ad: "Alternate days", alternate: "Alternate days", weekly: "Once a week", "once weekly": "Once a week", stat: "Once now",
};
export const FREQUENCY_SHORTHAND: Readonly<Record<string, string>> = SHORT;

/** What the doctor typed, tidied: "bd" becomes 1-0-1, "101" becomes 1-0-1, everything else stays as it is. */
export function tidyFrequency(raw: string): string {
  const t = raw.trim().replace(/\s+/g, " ");
  const short = SHORT[t.toLowerCase().replace(/\./g, "")];
  if (short) return short;
  if (/^[0-3]{3,4}$/.test(t)) return t.split("").join("-");
  if (/^[\d½¼./]+(\s*-\s*[\d½¼./]+){2,3}$/.test(t)) return t.replace(/\s/g, "");
  return FREQUENCIES.find((f) => f.code.toLowerCase() === t.toLowerCase())?.code ?? t;
}

/** "2", "1/2", "½" or "1.5" as a number. Null when it is anything else. */
function count(s: string): number | null {
  const t = s.replace(/½/g, "1/2").replace(/¼/g, "1/4").replace(/^(\d)1\/2$/, "$1.5").trim();
  const f = /^(\d+)\/([1-9]\d*)$/.exec(t);
  if (f) return Number(f[1]) / Number(f[2]);
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}
const pattern = (f: string): number[] | null => { const p = f.split("-").map(count); return p.length >= 3 && p.length <= 4 && p.every((x) => x !== null) ? (p as number[]) : null; };

/** In words, for the patient. Null for anything the doctor wrote out. */
export function frequencyWords(f: string | null | undefined): string | null {
  if (!f) return null;
  const known = FREQUENCIES.find((x) => x.code === f);
  if (known) return known.words;
  const p = pattern(f);
  if (!p || p.length !== 3) return null;
  const at = ["morning", "noon", "night"].map((w, i) => (p[i] ? `${String(f.split("-")[i])} ${w}` : "")).filter(Boolean);
  return at.length ? at.join(", ") : null;
}

/** Counted in tablets and the like, so a number of them can be worked out. A bottle, a tube or an inhaler cannot. */
const COUNTED = /\b(tab|tabs|tablet|tablets|cap|caps|capsule|capsules|sachet|sachets|supp|suppository|suppositories|pessary|pessaries)\b/i;

/**
 * How many to give for the whole course, or null when that cannot be worked out from what is written and a person has to say. Only for medicines
 * counted one by one. "1-0-1" with "2 tab" is two each time; "2-0-2" already says how many, so the dose is not multiplied in again.
 */
export function courseQuantity(i: { dose?: string | null; frequency?: string | null; durationDays?: number | null }, form?: string | null): number | null {
  const dose = (i.dose ?? "").trim();
  const counted = form ? ["TABLET", "CAPSULE"].includes(form) && !/\b(ml|drops?|puffs?)\b/i.test(dose) : COUNTED.test(dose);
  if (!counted || !i.frequency || !i.durationDays) return null;
  const lead = /^([\d½¼./]+)\s*(?:tab|cap|sachet|supp|pess)/i.exec(dose);
  const each = lead ? count(lead[1]!) : /^[\d½¼./]+$/.test(dose) ? count(dose) : 1;
  if (each === null || each <= 0) return null;
  const known = FREQUENCIES.find((f) => f.code === i.frequency);
  if (known?.everyDays) return Math.ceil(Math.ceil(i.durationDays / known.everyDays) * each);
  const p = pattern(i.frequency);
  if (!p) return null;
  const units = p.reduce((a, b) => a + b, 0) * (p.some((x) => x > 1) ? 1 : each);
  const n = Math.ceil(units * i.durationDays - 1e-9);
  return n >= 1 && n <= 1000 ? n : null;
}
