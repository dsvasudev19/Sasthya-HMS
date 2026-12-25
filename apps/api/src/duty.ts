import type { TenantTx } from "@hms/db";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** Somebody who stays on after their shift may still sign out this long after its end. Without a roster, a duty is taken to last at most this long from its start. */
const OVERTIME = 6 * HOUR, UNROSTERED = 16 * HOUR;
export interface Mark { id: string; date: Date; checkInAt: Date; checkOutAt: Date | null }
interface Planned { date: Date; startTime: string; endTime: string }

const midnight = (now: Date) => new Date(new Date(now.getTime() + 5.5 * HOUR).setUTCHours(0, 0, 0, 0)); // today in India, as a date column holds it
const at = (date: Date, time: string) => new Date(`${date.toISOString().slice(0, 10)}T${time}:00+05:30`).getTime();
/** When a planned shift ends. One that ends before it starts goes on past midnight. */
export const endOf = (s: Planned) => at(s.date, s.endTime) + (s.endTime <= s.startTime ? DAY : 0);

/**
 * Which duty a person is on at this moment, and which day a new one would count for. The attendance row belongs to the day a duty began, so a night nurse
 * signs out of yesterday's row; whoever forgot to sign out yesterday evening starts a new one this morning.
 */
export function dutyAt(now: Date, marks: Mark[], shifts: Planned[]): { running: Mark | null; day: Date; today: Mark | null } {
  const today = midnight(now), yesterday = new Date(today.getTime() - DAY);
  const on = <T extends { date: Date }>(rows: T[], d: Date) => rows.filter((r) => r.date.getTime() === d.getTime());
  const [mine] = on(marks, today), [before] = on(marks, yesterday), planned = on(shifts, yesterday);
  if (mine && !mine.checkOutAt) return { running: mine, day: today, today: mine };
  const until = planned.length ? Math.max(...planned.map(endOf)) + OVERTIME : before ? before.checkInAt.getTime() + UNROSTERED : 0;
  if (before && !before.checkOutAt && now.getTime() < until) return { running: before, day: yesterday, today: mine ?? null };
  // Late for a night that began before midnight: it is still that night's duty.
  const late = !mine && !before && planned.some((s) => endOf(s) > now.getTime());
  return { running: null, day: late ? yesterday : today, today: mine ?? null };
}

export async function dutyOf(tx: TenantTx, identityId: string, now = new Date()) {
  const from = new Date(midnight(now).getTime() - DAY), where = { identityId, date: { gte: from, lte: new Date(from.getTime() + DAY) } };
  const marks = await tx.attendance.findMany({ where });
  return dutyAt(now, marks, await tx.shift.findMany({ where: { ...where, kind: { not: "ON_CALL" } } }));
}
