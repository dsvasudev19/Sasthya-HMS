/**
 * Dates and times as the hospital's clock on the wall shows them: Indian time, whatever zone the phone is set to. Written out by hand because the
 * phone's own formatting differs from model to model, and a wrong time on an appointment or a reading matters.
 */
export type Lang = 'en' | 'hi' | 'te'
export const MONTH = { en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], hi: ['जन', 'फ़र', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुल', 'अग', 'सित', 'अक्टू', 'नव', 'दिस'], te: ['జన', 'ఫిబ్ర', 'మార్చి', 'ఏప్రి', 'మే', 'జూన్', 'జులై', 'ఆగ', 'సెప్టె', 'అక్టో', 'నవం', 'డిసెం'] }
export const WEEKDAY = { en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], hi: ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'], te: ['ఆది', 'సోమ', 'మంగళ', 'బుధ', 'గురు', 'శుక్ర', 'శని'] }
type When = string | number | Date
const ist = (w: When) => new Date(new Date(w).getTime() + 5.5 * 3_600_000)
/** 2026-12-24 in India right now. */
export const istToday = (now: number = Date.now()) => ist(now).toISOString().slice(0, 10)
export const ymd = (w: When) => ist(w).toISOString().slice(0, 10)
/** 4:05 pm */
export const clock = (w: When, l: Lang = 'en') => { const d = ist(w), h = d.getUTCHours(), m = String(d.getUTCMinutes()).padStart(2, '0'); if (l === 'te') return `${h < 4 || h >= 20 ? 'రా.' : h < 12 ? 'ఉ.' : h < 16 ? 'మ.' : 'సా.'} ${h % 12 || 12}:${m}`; return l === 'hi' ? `${h % 12 || 12}:${m} ${h < 12 ? 'पूर्वाह्न' : 'अपराह्न'}` : `${h % 12 || 12}:${m} ${h < 12 ? 'am' : 'pm'}` }
/** Thu 24 Dec */
export const day = (w: When, l: Lang = 'en') => { const d = ist(w); return `${WEEKDAY[l][d.getUTCDay()]} ${d.getUTCDate()} ${MONTH[l][d.getUTCMonth()]}` }
/** 24 Dec 2026. A plain date (no time in it) is that date everywhere. */
export const longDate = (w: When, l: Lang = 'en') => { const d = typeof w === 'string' && /^\d{4}-\d{2}-\d{2}(T00:00:00(\.0+)?Z)?$/.test(w) ? new Date(`${w.slice(0, 10)}T00:00:00Z`) : ist(w); return `${d.getUTCDate()} ${MONTH[l][d.getUTCMonth()]} ${d.getUTCFullYear()}` }
/** The time today, the day and the time otherwise. */
export const stamp = (w: When, now: number = Date.now(), l: Lang = 'en') => (ymd(w) === istToday(now) ? clock(w, l) : `${day(w, l)}, ${clock(w, l)}`)
export function ago(w: When, now: number = Date.now()): string {
  const min = Math.max(0, Math.floor((now - new Date(w).getTime()) / 60_000))
  return min < 1 ? 'just now' : min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.floor(min / 1440)} d`
}
/** 2026-12-24 and 3 gives 2026-12-27. */
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
