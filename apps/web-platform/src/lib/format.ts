export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`
const IST = { timeZone: 'Asia/Kolkata' } as const
export const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', ...IST }) : '–')
export const fmtWhen = (iso: string) => `${fmtDate(iso)}, ${new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', ...IST })}`
/** The date in India, so many days from now, as a date box wants it. */
export const ymd = (days = 0) => new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10)
export const fmtMonth = (iso: string) => new Date(`${iso.slice(0, 7)}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
export const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : more}`
/** Whole days from now, in India: 0 is today, and a day that has passed is below zero. */
export const daysTo = (iso: string) => Math.round((Date.parse(new Date(new Date(iso).getTime() + 19_800_000).toISOString().slice(0, 10)) - Date.parse(ymd())) / 86_400_000)
