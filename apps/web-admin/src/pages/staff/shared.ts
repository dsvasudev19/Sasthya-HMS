export const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
export const addDays = (day: string, n: number) => iso(new Date(new Date(`${day}T00:00:00`).getTime() + n * 86_400_000 + 3_600_000))
/** "14:00" as people say it. */
export const clock = (t: string) => { const [h, m] = t.split(':').map(Number) as [number, number]; return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}` }
export const SHIFT: Record<string, string> = { DAY: 'Day', EVENING: 'Evening', NIGHT: 'Night', ON_CALL: 'On call' }
export const LEAVE: Record<string, string> = { CASUAL: 'Casual', SICK: 'Sick', EARNED: 'Earned', OTHER: 'Other' }
