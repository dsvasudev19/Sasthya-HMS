import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Linking, View } from 'react-native'
import { ago, istToday, readVitals, stamp, useWaiting, uuid, type Entry, type Loaded, type VitalField } from '@hms/mobile-core'
import { Busy, Button, Chips, Confirm, Empty, Field, Muted, Note, Row, T, Tag, useNav, type Icon } from '@hms/ui-native'
import { core } from './core'
import type { Bedside, Doctor, Page, Person, Readings, Tab } from './types'

export type Nav = ReturnType<typeof useNav<Tab, Page>>
export const NavCtx = createContext<Nav | null>(null)
export const useGo = () => useContext(NavCtx)!

// ── words ──
export const dr = (name: string | null | undefined) => (name ? `Dr ${name.replace(/^Dr\.?\s+/i, '')}` : null)
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
/** Years for most, months and days for the very young, "about" when the date of birth is a guess. */
export function ageOf(dob: string | null | undefined, about?: boolean): string | null {
  if (!dob) return null
  const [y, m, d] = dob.slice(0, 10).split('-').map(Number) as [number, number, number], [ty, tm, td] = istToday(core.client.now()).split('-').map(Number) as [number, number, number]
  const months = (ty - y) * 12 + tm - m - (td < d ? 1 : 0)
  const text = months >= 24 ? `${Math.floor(months / 12)} y` : months >= 1 ? `${months} mo` : `${Math.max(0, Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(y, m - 1, d)) / 86_400_000))} days`
  return about ? `about ${text}` : text
}
const SEX: Record<string, string> = { MALE: 'Male', FEMALE: 'Female', OTHER: 'Other' }
export const about = (p: Person) => [ageOf(p.dateOfBirth, p.dobEstimated), p.gender ? SEX[p.gender] : null, p.patientNo].filter(Boolean).join(' · ')

/** What must never be missed, before anything else about the patient. "Not asked yet" is shown as loudly as an allergy, because it is not the same as none. */
export function Allergies({ p, onPress }: { p: Person; onPress?: () => void }) {
  const list = (p.allergies ?? []).filter((a) => a.trim())
  const action = onPress ? { label: list.length || p.allergyStatus === 'NONE_KNOWN' ? 'Change' : 'Ask and record', onPress } : undefined
  if (list.length) return <Note tone="bad" icon="warning" action={action}>{<T bold>{`Allergic to: ${list.join(', ')}`}</T>}</Note>
  if (p.allergyStatus === 'NONE_KNOWN') return <Note tone="good" action={action}>No known allergies</Note>
  return <Note tone="warn" action={action}>Allergies have not been asked about yet</Note>
}
export function Head({ p, sub, onAllergies }: { p: Person; sub?: string | null; onAllergies?: () => void }) {
  return <View style={{ gap: 8 }}><View><T size="head" bold role="header">{p.fullName}</T><Muted>{about(p)}</Muted>{sub ? <Muted>{sub}</Muted> : null}</View><Allergies p={p} onPress={onAllergies} /></View>
}
export const Call = ({ phone, name }: { phone: string | null | undefined; name: string }) => (phone ? <Button small kind="ghost" icon="call" title={`Call ${phone}`} hint={`Rings ${name}`} onPress={() => void Linking.openURL(`tel:${phone}`)} /> : null)

/** Owners and administrators may hold a doctor's permissions without seeing patients. Where doctors have profiles, only those are offered. */
export const seeing = (l: Doctor[]) => (l.some((d) => d.hasProfile) ? l.filter((d) => d.hasProfile) : l)

// ── loading, old, empty, wrong ──
/** Everything a list or a record needs around it: how old it is, that it is loading, that there is nothing, and what went wrong with a way to try again. */
export function Show<X>({ d, children, empty, isEmpty }: { d: Loaded<X>; children: (data: X) => ReactNode; empty?: { icon?: Icon; title: string; text?: string }; isEmpty?: (data: X) => boolean }) {
  if (d.data === null) return d.loading ? <Busy /> : d.error ? <Empty icon={d.error.unreachable ? 'cloud-offline-outline' : 'alert-circle-outline'} title={d.error.unreachable ? 'No connection, and nothing saved on this phone' : 'This cannot be shown'} action={{ label: 'Try again', onPress: () => void d.reload() }}>{d.error.unreachable ? 'It will load by itself when the phone is connected again.' : d.error.message}</Empty> : null
  return (
    <>
      {d.stale && d.asOf ? <Note tone="warn" icon="time">{`Saved copy from ${stamp(d.asOf, core.client.now())}${core.client.now() - d.asOf > 60_000 ? ` (${ago(d.asOf, core.client.now())} old)` : ''}. It may have changed since.`}</Note> : null}
      {empty && isEmpty?.(d.data) ? <Empty icon={empty.icon} title={empty.title}>{empty.text}</Empty> : children(d.data)}
    </>
  )
}
/** Entries about one record that are still on this phone. */
export const usePending = (path: string): Entry[] => useWaiting(core).entries.filter((e) => e.path === path)
export function PendingNote({ entries }: { entries: Entry[] }) {
  const nav = useGo()
  if (!entries.length) return null
  const refused = entries.filter((e) => e.state === 'refused').length
  return refused ? <Note tone="bad" action={{ label: 'See what happened', onPress: () => nav.open({ at: 'waiting' }) }}>{`${plural(refused, 'entry was', 'entries were')} not accepted by the server.`}</Note>
    : <Note tone="warn" icon="cloud-upload">{`${plural(entries.length, 'entry is', 'entries are')} on this phone only, waiting for a connection.`}</Note>
}

// ── not losing what was typed ──
/** Holds the way back while something is typed but not saved. Put the returned element anywhere on the screen. */
export function useGuard(dirty: boolean): ReactNode {
  const nav = useGo(), [ask, setAsk] = useState(false), { guard } = nav
  useEffect(() => { if (!dirty) return; guard.current = () => { setAsk(true); return false }; return () => { guard.current = null } }, [dirty, guard])
  return ask ? <Confirm title="Leave without saving?" yes="Leave, do not save" no="Stay here" danger onNo={() => setAsk(false)} onYes={() => { guard.current = null; setAsk(false); nav.back(true) }}>What you typed on this screen will be lost.</Confirm> : null
}
/** One id for one thing the person is about to do: sent again after a lost answer it is done once. A new one is made after it has worked. */
export function useKey() { const k = useRef(uuid()); return { get: () => k.current, renew: () => { k.current = uuid() } } }

// ── readings ──
const pair = (fields: VitalField[], v: Readings) => { const hi = v['bpSystolic'] ?? v['systolic'], lo = v['bpDiastolic'] ?? v['diastolic']; return [...(hi !== undefined || lo !== undefined ? [{ label: 'BP', value: `${hi ?? '?'}/${lo ?? '?'}`, unit: 'mmHg' }] : []), ...fields.filter((f) => !/ystolic|iastolic/.test(f.key) && v[f.key] !== undefined).map((f) => ({ label: f.label, value: String(v[f.key]), unit: f.unit }))] }
export const ACVPU = [{ value: 'A', label: 'Alert' }, { value: 'C', label: 'New confusion' }, { value: 'V', label: 'Responds to voice' }, { value: 'P', label: 'Responds to pain' }, { value: 'U', label: 'Unresponsive' }] as const
const bedsideWords = (v: Readings & Bedside) => [v.oxygen === undefined ? '' : v.oxygen ? 'On oxygen' : 'Room air', ACVPU.find((x) => x.value === v.acvpu)?.label ?? ''].filter(Boolean).join(', ')
export function ReadingsRow({ fields, values }: { fields: VitalField[]; values: Readings }) {
  return <Row style={{ gap: 16 }}>{pair(fields, values).map((r) => <View key={r.label} accessible accessibilityLabel={`${r.label} ${r.value} ${r.unit}`}><T size="tiny" color="muted">{r.label}</T><T bold>{r.value}<T size="tiny" color="muted">{` ${r.unit}`}</T></T></View>)}{bedsideWords(values) ? <T bold style={{ flexBasis: '100%' }}>{bedsideWords(values)}</T> : null}</Row>
}
export const readingsText = (fields: VitalField[], v: Readings) => [...pair(fields, v).map((r) => `${r.label} ${r.value}${r.unit ? ` ${r.unit}` : ''}`), bedsideWords(v)].filter(Boolean).join(', ')

/** Typing readings: big number boxes, mistakes caught as soon as the box is left, and Fahrenheit offered as Celsius, never changed behind one's back. */
export function VitalsForm({ fields, bedside, busy, error, saveLabel = 'Save readings', onSave, onCancel }: { fields: VitalField[]; /** Also asks for oxygen and consciousness, which the early-warning score needs. */ bedside?: boolean; busy: boolean; error?: string | null; saveLabel?: string; onSave: (v: Readings & Bedside) => void; onCancel?: () => void }) {
  const [typed, setTyped] = useState<Record<string, string>>({}), [left, setLeft] = useState<Record<string, boolean>>({}), [tried, setTried] = useState(false)
  const { values, errors, celsius } = readVitals(fields, typed)
  const [seen, setSeen] = useState<Bedside>({})
  const any = Object.values(typed).some((s) => s.trim()) || Object.keys(seen).length > 0
  const guard = useGuard(any && !busy)
  const save = () => { setTried(true); const all = { ...values, ...seen } as Readings & Bedside; if (Object.keys(all).length && !Object.keys(errors).length) onSave(all) }
  return (
    <View style={{ gap: 12 }}>
      <Row style={{ alignItems: 'flex-start' }}>
        {fields.map((f) => (
          <View key={f.key} style={{ flexBasis: '46%', flexGrow: 1 }}>
            <Field label={f.label} unit={f.unit || undefined} keyboardType={f.whole ? 'number-pad' : 'decimal-pad'} maxLength={6} value={typed[f.key] ?? ''} error={tried || left[f.key] ? errors[f.key] : null}
              onBlur={() => setLeft((x) => ({ ...x, [f.key]: true }))} onChangeText={(t) => setTyped((x) => ({ ...x, [f.key]: t }))} />
          </View>
        ))}
      </Row>
      {celsius ? <Button small kind="ghost" title={`Use ${celsius.value} °C`} onPress={() => setTyped((x) => ({ ...x, [celsius.key]: String(celsius.value) }))} /> : null}
      {bedside ? <>
        <Chips label="Breathing" value={seen.oxygen === undefined ? null : seen.oxygen ? 'O2' : 'AIR'} onChange={(x) => setSeen((s) => ({ ...s, oxygen: x === 'O2' }))} options={[{ value: 'AIR', label: 'Room air' }, { value: 'O2', label: 'Extra oxygen' }]} />
        <Chips label="Consciousness" value={seen.acvpu ?? null} onChange={(acvpu) => setSeen((s) => ({ ...s, acvpu }))} options={[...ACVPU]} />
      </> : null}
      {error ? <Note tone="bad">{error}</Note> : null}
      <Button title={saveLabel} loading={busy} disabled={!any} onPress={save} />
      {onCancel ? <Button title="Cancel" kind="quiet" onPress={onCancel} /> : null}
      {guard}
    </View>
  )
}
export const Late = () => <Tag tone="plain" label="Sent later" />
