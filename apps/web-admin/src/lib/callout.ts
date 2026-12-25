// What the waiting-room screen says aloud. Apart from the screen so that it can be tested.

export interface Called { token: number; doctor: string | null; room: string | null; name?: string; calledAt: string }

/** Those to announce now: called since the last look, oldest first. `heard` is what was announced already, by token and time, so that calling again is announced again. */
export function toAnnounce(now: readonly Called[], heard: ReadonlySet<string>): Called[] {
  return now.filter((c) => !heard.has(callKey(c))).sort((a, b) => a.calledAt.localeCompare(b.calledAt))
}
export const callKey = (c: Called) => `${c.token}@${c.calledAt}`

/** The token is spoken digit by digit from 100 up, because "one hundred and seven" is easily misheard in a full room. Never a name: a room full of strangers is listening. */
const number = (n: number) => (n < 100 ? String(n) : [...String(n)].join(' '))
export function sentences(c: Called, language: 'EN' | 'HI' | 'BOTH'): { lang: 'en-IN' | 'hi-IN'; text: string }[] {
  const doctor = c.doctor?.replace(/^Dr\.?\s+/i, '')
  const en = `Token number ${number(c.token)}. Please go to ${doctor ? `Doctor ${doctor}` : 'the doctor'}${c.room ? `, ${c.room}` : ''}.`
  const hi = `टोकन नंबर ${number(c.token)}। कृपया ${doctor ? `डॉक्टर ${doctor}` : 'डॉक्टर'} के पास जाएं${c.room ? `, ${c.room.replace(/\broom\b/i, 'कमरा')}` : ''}।`
  return [...(language !== 'HI' ? [{ lang: 'en-IN' as const, text: en }] : []), ...(language !== 'EN' ? [{ lang: 'hi-IN' as const, text: hi }] : [])]
}
