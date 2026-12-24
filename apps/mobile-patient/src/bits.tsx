import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Linking } from 'react-native'
import { ApiError, MONTH, stamp, useAction, useData, uuid, WEEKDAY, type Loaded } from '@hms/mobile-core'
import { Busy, Button, Chips, Confirm, Empty, Note, useNav, type Icon } from '@hms/ui-native'
import { api, core, post } from './core'
import { useSession } from './session'
import type { Hospital, Page, Tab } from './types'

export type Nav = ReturnType<typeof useNav<Tab, Page>>
export const NavCtx = createContext<Nav | null>(null)
export const useGo = () => useContext(NavCtx)!
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
export const drName = (name: string | null | undefined, lang: 'en' | 'hi') => (name ? `${lang === 'hi' ? 'डॉ.' : 'Dr'} ${name.replace(/^Dr\.?\s+/i, '')}` : null)
export const calendarWords = (lang: 'en' | 'hi', prev: string, next: string) => ({ months: MONTH[lang], days: WEEKDAY[lang], prev, next })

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

/** Opens a page of the hospital in the phone's own browser: a payment, a video room, a PDF. Never anything but https, except on a developer's machine. */
export async function openPage(url: string): Promise<void> {
  if (!/^https:\/\//.test(url) && !__DEV__) throw new ApiError(0, 'This address is not secure.')
  await Linking.openURL(url)
}
/** A PDF or a picture: the server gives an address that works for two minutes, for this file only. */
export function useOpenFile() {
  const act = useAction()
  const open = useCallback((path: string, id: string) => act.run(async () => { await openPage((await post<{ url: string }>(`${path}/link`)).url) }, id), [act.run])
  return { open, busy: act.busy, error: act.error }
}

/** Whose records are shown, when there is a family. */
export function PersonPick({ value, onChange, hospitals, all }: { value: string | null; onChange: (id: string | null) => void; hospitals: Hospital[]; all?: boolean }) {
  const { t } = useSession()
  const people = hospitals.flatMap((h) => h.people.map((p) => ({ ...p, at: h.name }))), several = hospitals.length > 1
  if (people.length < 2) return null
  return <Chips label={t('forWhom')} value={value ?? 'all'} onChange={(v) => onChange(v === 'all' ? null : v)} options={[...(all ? [{ value: 'all', label: t('everyone') }] : []), ...people.map((p) => ({ value: p.id, label: `${p.relation === 'SELF' ? t('you') : p.name}${several ? `, ${p.at}` : ''}` }))]} />
}
