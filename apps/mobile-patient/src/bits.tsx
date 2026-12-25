import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Linking } from 'react-native'
import { ApiError, MONTH, stamp, useAction, useData, uuid, WEEKDAY, ymd, type Lang, type Loaded } from '@hms/mobile-core'
import { Busy, Button, Chips, Confirm, DateBadge, Empty, Note, useNav, type Icon, type Tone } from './ui'
import { api, core, post } from './core'
import type { Key } from './strings'
import { useSession } from './session'
import type { Bill, Hospital, Page, Tab } from './types'

export type Nav = ReturnType<typeof useNav<Tab, Page>>
export const NavCtx = createContext<Nav | null>(null)
export const useGo = () => useContext(NavCtx)!
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
export const drName = (name: string | null | undefined, lang: Lang) => (name ? `${{ en: 'Dr', hi: 'डॉ.', te: 'డా.' }[lang]} ${name.replace(/^Dr\.?\s+/i, '')}` : null)
/** What one calls such a doctor. The hospital writes its specialties in its own words; what is not recognised is shown as written. */
const SPECIALISTS = [
  [/an(a)?esth/i, 'spAnaesthesia'], [/p(a)?ediatr|child/i, 'spChildren'], [/ortho/i, 'spOrtho'], [/surg/i, 'spSurgeon'], [/gyn|obstet/i, 'spGynae'], [/cardio|heart/i, 'spCardio'],
  [/derma|skin/i, 'spSkin'], [/\bent\b|ear,? nose/i, 'spEnt'], [/ophthal|\beye/i, 'spEye'], [/dent/i, 'spDental'], [/neuro/i, 'spNeuro'], [/psych/i, 'spPsych'], [/general (medicine|practice|physician)|family medicine|internal medicine/i, 'spGeneral'],
] as const
export function specialist(specialty: string | null | undefined, t: (key: Key) => string): string | null {
  if (!specialty) return null
  const known = SPECIALISTS.find(([re]) => re.test(specialty))
  return known ? t(known[1]) : specialty
}

export const calendarWords = (lang: Lang, prev: string, next: string) => ({ months: MONTH[lang], days: WEEKDAY[lang], prev, next })

/** The day of a moment on the hospital's clock, as a leaf of a calendar. */
export function Leaf({ at, tone }: { at: string; tone?: Tone }) {
  const { lang } = useSession(), d = ymd(at)
  return <DateBadge date={+d.slice(8)} month={MONTH[lang][+d.slice(5, 7) - 1]!.slice(0, lang === 'en' ? 3 : undefined)} tone={tone} />
}

export function Show<X>({ d, children, isEmpty, empty }: { d: Loaded<X>; children: (data: X) => ReactNode; isEmpty?: (x: X) => boolean; empty?: { icon?: Icon; title: string; text?: string; action?: { label: string; onPress: () => void } } }) {
  const { t, err, lang } = useSession()
  if (d.data === null) return d.loading ? <Busy label={t('loading')} /> : d.error ? <Empty icon={d.error.unreachable ? 'cloud-offline-outline' : 'alert-circle-outline'} title={t(d.error.unreachable ? 'noData' : 'cannotShow')} action={{ label: t('tryAgain'), onPress: () => void d.reload() }}>{err(d.error)}</Empty> : null
  return <>{d.stale && d.asOf ? <Note tone="warn" icon="time">{t('savedAt', { when: stamp(d.asOf, core.client.now(), lang) })}</Note> : null}{empty && isEmpty?.(d.data) ? <Empty icon={empty.icon} title={empty.title} action={empty.action}>{empty.text}</Empty> : children(d.data)}</>
}

/** A list that comes page by page. The first page is kept on the phone; older ones are fetched when asked for. */
export function usePages<R>(path: string, rows: (answer: any) => R[], last: (r: R) => string, size = 20) {
  const url = `${path}${path.includes('?') ? '&' : '?'}limit=${size}`, first = useData<unknown>(core, url), act = useAction()
  const [older, setOlder] = useState<{ url: string; rows: R[]; end: boolean }>({ url, rows: [], end: false })
  const head = first.data ? rows(first.data) : [], tail = older.url === url ? older.rows : [], all = [...head, ...tail]
  useEffect(() => { setOlder({ url, rows: [], end: false }) }, [url, first.asOf])
  const more = !first.stale && head.length >= size && !(older.url === url && older.end) && all.length ? () => act.run(async () => { const next = rows(await api(`${url}&before=${encodeURIComponent(last(all[all.length - 1]!))}`)); setOlder({ url, rows: [...tail, ...next], end: next.length < size }) }) : null
  return { d: first, all, more, busy: !!act.busy, error: act.error }
}
export function More({ p }: { p: { more: (() => unknown) | null; busy: boolean; error: ApiError | null } }) {
  const { t, err } = useSession()
  return <>{p.error ? <Note tone="bad">{err(p.error)}</Note> : null}{p.more ? <Button kind="ghost" title={t('more')} loading={p.busy} onPress={() => void p.more!()} /> : null}</>
}

export function useGuard(dirty: boolean): ReactNode {
  const nav = useGo(), { t } = useSession(), [ask, setAsk] = useState(false), { guard } = nav
  useEffect(() => { if (!dirty) return; guard.current = () => { setAsk(true); return false }; return () => { guard.current = null } }, [dirty, guard])
  return ask ? <Confirm title={t('leaveTitle')} yes={t('leaveYes')} no={t('leaveNo')} danger onNo={() => setAsk(false)} onYes={() => { guard.current = null; setAsk(false); nav.back(true) }}>{t('leaveSub')}</Confirm> : null
}
export function useKey() { const k = useRef(uuid()); return { get: () => k.current, renew: () => { k.current = uuid() } } }

/** Opens a page of the hospital in the phone's own browser: a payment, a video room. Never anything but https, except on a developer's machine. */
export async function openPage(url: string): Promise<void> {
  if (!/^https:\/\//.test(url) && !__DEV__) throw new ApiError(0, 'This address is not secure.')
  await Linking.openURL(url)
}
/** A PDF or a picture opens on a screen of the app, never in another one. */
export function useOpenFile() {
  const nav = useGo()
  return { open: (path: string) => nav.open({ at: 'file', path }) }
}

/** Starts paying a visit's booking charge: the server makes the visit's bill, and the bill's own screen takes the money. */
export function useBookingPay(tenantId: string, visitId: string) {
  const nav = useGo(), act = useAction()
  const start = () => void act.run(async () => {
    const r = await post<{ invoiceId: string; amountPaise: number }>(`/patient/appointments/${tenantId}/${visitId}/booking-charge`)
    nav.open({ at: 'bill', bill: await api<Bill>(`/patient/invoices/${tenantId}/${r.invoiceId}`), part: r.amountPaise })
  })
  return { start, busy: !!act.busy, error: act.error }
}

/** Whose records are shown, when there is a family. */
export function PersonPick({ value, onChange, hospitals, all }: { value: string | null; onChange: (id: string | null) => void; hospitals: Hospital[]; all?: boolean }) {
  const { t } = useSession()
  const people = hospitals.flatMap((h) => h.people.map((p) => ({ ...p, at: h.name }))), several = hospitals.length > 1
  if (people.length < 2) return null
  return <Chips label={t('forWhom')} value={value ?? 'all'} onChange={(v) => onChange(v === 'all' ? null : v)} options={[...(all ? [{ value: 'all', label: t('everyone') }] : []), ...people.map((p) => ({ value: p.id, label: `${p.relation === 'SELF' ? t('you') : p.name}${several ? `, ${p.at}` : ''}` }))]} />
}
