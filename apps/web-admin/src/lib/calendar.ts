// The arithmetic of the day calendar, apart from the screen so that it can be tested. Every time is a number of minutes after midnight in India.

const DAY = 1440, IST = 5.5 * 60 * 60_000
export const istMinutes = (at: string | Date) => Math.floor(((new Date(at).getTime() + IST) % 86_400_000) / 60_000)
export const istYmd = (at: string | Date | number = Date.now()) => new Date(new Date(at).getTime() + IST).toISOString().slice(0, 10)
export const shiftDay = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
export const atMinute = (ymd: string, minute: number) => new Date(Date.parse(`${ymd}T00:00:00+05:30`) + minute * 60_000)

/** From which hour to which the day is drawn: the doctors' hours and every visit, whole hours, and never less than eight of them. Nine to five when there is nothing. */
export function dayHours(hours: readonly (readonly [number, number])[], visits: readonly { start: number; end: number }[]): { from: number; to: number } {
  const starts = [...hours.map((h) => h[0]), ...visits.map((v) => v.start)], ends = [...hours.map((h) => h[1]), ...visits.map((v) => v.end)]
  if (!starts.length) return { from: 9 * 60, to: 17 * 60 }
  let from = Math.floor(Math.min(...starts) / 60) * 60, to = Math.min(DAY, Math.ceil(Math.max(...ends) / 60) * 60)
  while (to - from < 480) { if (to < DAY) to += 60; else from -= 60 }
  return { from: Math.max(0, from), to }
}

export interface Placed { lane: number; lanes: number }
/** Visits that overlap stand side by side. Each group that touches shares the width equally; a visit on its own keeps all of it. */
export function sideBySide<T extends { id: string; start: number; end: number }>(items: readonly T[]): Map<string, Placed> {
  const out = new Map<string, Placed>(), sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end || (a.id < b.id ? -1 : 1))
  let group: T[] = [], lanes: number[] = [], until = -1
  const close = () => { for (const g of group) out.get(g.id)!.lanes = lanes.length; group = []; lanes = [] }
  for (const i of sorted) {
    if (i.start >= until) close()
    let lane = lanes.findIndex((end) => end <= i.start)
    if (lane < 0) lane = lanes.push(0) - 1
    lanes[lane] = i.end
    out.set(i.id, { lane, lanes: 1 }); group.push(i); until = Math.max(until, i.end)
  }
  close()
  return out
}
