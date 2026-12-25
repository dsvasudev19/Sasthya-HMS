/** When the doses of an order fall due. Pure functions over the clock in India (UTC+5:30, no summer time), so every edge can be tested on its own. */
export interface DoseSchedule { /** REGULAR, PRN, ONCE or INFUSION (which has no doses). */ kind: string; times: string[]; everyDays: number; startAt: Date; stopAt: Date | null; stoppedAt: Date | null }

const IST = 5.5 * 3_600_000, DAY = 86_400_000;
const istMidnight = (d: Date) => Math.floor((d.getTime() + IST) / DAY) * DAY - IST;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Every slot from `from` up to and including `to`. The order's own start and end, and the moment it was stopped, bound it. */
export function slotsBetween(o: DoseSchedule, from: Date, to: Date): Date[] {
  const end = Math.min(to.getTime(), ...[o.stopAt, o.stoppedAt].filter((x): x is Date => !!x).map((x) => x.getTime() - 1));
  const begin = Math.max(from.getTime(), o.startAt.getTime());
  if (o.kind === "PRN" || o.kind === "INFUSION") return [];
  if (o.kind === "ONCE") return o.startAt.getTime() >= from.getTime() && o.startAt.getTime() <= end ? [o.startAt] : [];
  const first = istMidnight(o.startAt), out: Date[] = [];
  const times = [...new Set(o.times)].map(minutes).sort((a, b) => a - b);
  let day = Math.max(0, Math.floor((begin - first) / DAY));
  day -= day % o.everyDays;
  for (let at = first + day * DAY; at <= end; at += o.everyDays * DAY) for (const m of times) { const t = at + m * 60_000; if (t >= begin && t <= end) out.push(new Date(t)); }
  return out;
}

/** Usual times for the frequencies on an Indian drug chart. A starting point: the times are stored with the order and can be changed. */
export const FREQUENCIES: { code: string; label: string; times: string[] }[] = [
  { code: "OD", label: "Once a day", times: ["08:00"] },
  { code: "HS", label: "At bedtime", times: ["22:00"] },
  { code: "BD", label: "Twice a day", times: ["08:00", "20:00"] },
  { code: "TDS", label: "Three times a day", times: ["08:00", "14:00", "20:00"] },
  { code: "Q8H", label: "Every 8 hours", times: ["06:00", "14:00", "22:00"] },
  { code: "QID", label: "Four times a day", times: ["08:00", "12:00", "16:00", "20:00"] },
  { code: "Q6H", label: "Every 6 hours", times: ["00:00", "06:00", "12:00", "18:00"] },
  { code: "Q4H", label: "Every 4 hours", times: ["02:00", "06:00", "10:00", "14:00", "18:00", "22:00"] },
];
const h12 = (t: string) => { const h = Number(t.slice(0, 2)); return `${h % 12 || 12}${t.slice(3) === "00" ? "" : `:${t.slice(3)}`} ${h < 12 ? "am" : "pm"}`; };
/** "Twice a day (8 am, 8 pm)", "8 am and 1 pm every 2 days", "When needed for pain, at most 4 in 24 hours". */
export function sayWhen(o: { kind: string; times: string[]; everyDays: number; prnReason?: string | null; prnMaxPerDay?: number | null; prnGapMinutes?: number | null }): string {
  if (o.kind === "ONCE") return "One dose only";
  if (o.kind === "INFUSION") return "Running infusion";
  if (o.kind === "PRN") {
    const gap = o.prnGapMinutes ? `, at least ${o.prnGapMinutes % 60 ? `${o.prnGapMinutes} minutes` : `${o.prnGapMinutes / 60} hour${o.prnGapMinutes === 60 ? "" : "s"}`} apart` : "";
    return `When needed for ${/^[A-Z][a-z]/.test(o.prnReason ?? "") ? o.prnReason![0]!.toLowerCase() + o.prnReason!.slice(1) : o.prnReason}, at most ${o.prnMaxPerDay} in 24 hours${gap}`;
  }
  const times = [...o.times].sort(), f = FREQUENCIES.find((x) => x.times.join() === times.join());
  return `${f ? `${f.label} (${times.map(h12).join(", ")})` : times.map(h12).join(", ")}${o.everyDays > 1 ? `, every ${o.everyDays} days` : f ? "" : " daily"}`;
}
