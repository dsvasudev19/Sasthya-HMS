import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Phone, Plus, Siren } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import { Empty, Load, Notice, Pill, Problem, Tabs } from '../../components/States'
import { Button, Field, inputCls, PageHeader, RowMenu, SearchBox, Table, toast, Toolbar } from '../../components/ui'
import { api } from '../../lib/api'
import { useDebounced, usePaged } from '../../lib/paged'
import { rupees } from '../../lib/format'
import { useMoney } from '../../lib/money'
import type { PatientRow } from '../../lib/types'
import { priceOptions, usePrices } from './blood/Records'
import { chargeSaid, type Charge } from './blood/shared'
import { Choose, filled, fmtAt, fmtDate, fmtWhen, FormModal, localNow, opts, toIso, useSave, useTab } from './kit'

type State = 'EXPIRED' | 'DUE' | 'OK' | 'NOT_ENTERED'
interface Vehicle { id: string; regNo: string; name: string | null; kind: string; ownership: string; active: boolean; note: string | null; onTrip: { id: string; tripNo: string } | null; papers: { id: string; kind: string; number: string | null; expiresOn: string; state: State }[] }
interface Driver { id: string; fullName: string; phone: string; licenceNo: string | null; licenceExpiresOn: string | null; licenceState: State; active: boolean; onTrip: { id: string; tripNo: string } | null }
interface Setup { docKinds: Record<string, string>; remindDays: number; charges: { baseFeeItemId?: string; includedKm: number; perKmFeeItemId?: string }; vehicles: Vehicle[]; drivers: Driver[] }
interface Trip {
  id: string; tripNo: string; purpose: string; callerName: string | null; callerPhone: string | null; patientLabel: string; condition: string | null; pickup: string; destination: string; toUs: boolean; status: string; attendant: string | null
  calledAt: string; assignedAt: string | null; startedAt: string | null; reachedAt: string | null; leftAt: string | null; arrivedAt: string | null; closedAt: string | null; expectedAt: string | null; startKm: number | null; distanceKm: number | null; alertTriage: number | null; alertNote: string | null; cancelReason: string | null; billStatus: string; billReason: string | null
  vehicle: { regNo: string; name: string | null } | null; driver: { fullName: string; phone: string } | null; patient: { id: string; fullName: string; patientNo: string } | null; erVisit: { id: string; arrivalNo: string } | null; invoice: { id: string; invoiceNo: string; totalPaise: number } | null
}
const KIND: Record<string, string> = { BASIC: 'Basic life support', ADVANCED: 'Advanced life support', TRANSPORT: 'Patient transport', MORTUARY: 'Mortuary van' }
const PURPOSE: Record<string, string> = { EMERGENCY: 'Emergency', TRANSFER: 'Transfer', DISCHARGE: 'Going home', OTHER: 'Other' }
const STATUS: Record<string, [string, string]> = { REQUESTED: ['Needs a vehicle', 'bg-red-100 text-red-700'], ASSIGNED: ['Vehicle chosen', 'bg-amber-100 text-amber-800'], STARTED: ['On the way to the patient', 'bg-sky-100 text-sky-800'], REACHED: ['With the patient', 'bg-violet-100 text-violet-800'], LEFT: ['On the way with the patient', 'bg-violet-100 text-violet-800'], ARRIVED: ['Arrived', 'bg-emerald-100 text-emerald-800'], CLOSED: ['Back at base', 'bg-slate-100 text-slate-700'], CANCELLED: ['Cancelled', 'bg-slate-100 text-slate-700'] }
/** What is pressed next. A reading of the kilometre counter is asked for at the start and at the end. */
const NEXT: Record<string, { step: string; label: string; km?: boolean }> = { ASSIGNED: { step: 'STARTED', label: 'Vehicle has left', km: true }, STARTED: { step: 'REACHED', label: 'Reached the patient' }, REACHED: { step: 'LEFT', label: 'Left with the patient' }, LEFT: { step: 'ARRIVED', label: 'Arrived' }, ARRIVED: { step: 'CLOSED', label: 'Back at base', km: true } }
const TRIAGE = ['Resuscitation', 'Emergent', 'Urgent', 'Less urgent', 'Non-urgent']
const PAPER: Record<State, string> = { EXPIRED: 'font-semibold text-red-700', DUE: 'font-semibold text-amber-800', OK: 'text-ink', NOT_ENTERED: 'text-muted' }
const useSetup = () => { const { branchId } = useAuth(); return useQuery({ queryKey: ['ambulance', 'setup', branchId], queryFn: () => api<Setup>('/ambulance/setup') }) }

export default function Ambulance() {
  const { can, canStart } = useAuth(), [tab, setTab] = useTab(['calls', 'past', 'fleet'] as const), [open, setOpen] = useState(false)
  return (
    <div className="pb-6">
      <PageHeader title="Ambulance" sub="Calls, vehicles and drivers. Times are as pressed by the desk or the crew.">{can('ambulance:write') && canStart('ambulance') && tab === 'calls' && <Button onClick={() => setOpen(true)}><Plus size={16} /> New call</Button>}</PageHeader>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'calls', label: 'Open calls' }, { key: 'past', label: 'Past calls' }, { key: 'fleet', label: 'Vehicles, drivers and charges' }]} />
      <div className="mt-5">{tab === 'calls' ? <Calls /> : tab === 'past' ? <Past /> : <Fleet />}</div>
      {open && <NewCall onClose={() => setOpen(false)} />}
    </div>
  )
}

function Calls() {
  const { can } = useAuth(), ask = useAsk(), qc = useQueryClient(), write = can('ambulance:write')
  const [act, setAct] = useState<{ what: 'assign' | 'step' | 'alert' | 'bill'; t: Trip } | null>(null), close = () => setAct(null)
  const q = useQuery({ queryKey: ['ambulance', 'trips', 'open'], queryFn: () => api<Trip[]>('/ambulance/trips'), refetchInterval: 15_000 })
  const step = useSave<Trip>({ path: (t) => `/ambulance/trips/${t.id}/step`, body: (t) => ({ step: NEXT[t.status]!.step }), keys: ['ambulance'] })
  const arrive = useSave<Trip>({ path: (t) => `/ambulance/trips/${t.id}/arrival`, body: () => ({}), keys: ['ambulance', 'er', 'inbox'], said: 'Registered in the emergency department' })
  const post = async (path: string, body: object) => { await api(path, { method: 'POST', body: JSON.stringify(body) }); await qc.invalidateQueries({ queryKey: ['ambulance'] }) }
  return (
    <div className="space-y-4">
      <Problem error={step.error ?? arrive.error} />
      <Load q={q} what="The calls">{(rows) => rows.length === 0 ? <Empty>No open calls.</Empty> : (
        <ul className="grid gap-4 xl:grid-cols-2">{rows.map((t) => { const next = NEXT[t.status], live = !['CLOSED', 'CANCELLED'].includes(t.status); return (
          <li key={t.id} className={clsx('space-y-3 rounded-2xl p-5 text-sm ring-1', t.status === 'REQUESTED' ? 'ring-2 ring-red-300' : 'ring-line')}>
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-44 flex-1"><p className="text-base font-semibold">{t.patient ? <Link className="hover:underline" to={`/patients/${t.patient.id}`}>{t.patientLabel}</Link> : t.patientLabel}</p><p className="text-muted">{t.tripNo}, {PURPOSE[t.purpose]?.toLowerCase()}, called {fmtWhen(t.calledAt)}</p></div>
              <Pill className={STATUS[t.status]![1]}>{STATUS[t.status]![0]}</Pill>
              {write && <RowMenu label={`Actions for ${t.tripNo}`} items={[t.status === 'ASSIGNED' && { label: 'Change the vehicle or driver', onSelect: () => setAct({ what: 'assign', t }) }, live && t.toUs && !t.erVisit && { label: t.alertTriage ? 'Change what emergency was told' : 'Tell emergency', onSelect: () => setAct({ what: 'alert', t }) }, live && t.status !== 'ARRIVED' && { label: 'Cancel the call', danger: true, onSelect: () => void ask({ title: `Cancel call ${t.tripNo}?`, yes: 'Cancel the call', danger: true, input: { label: 'Why' }, run: (reason) => post(`/ambulance/trips/${t.id}/cancel`, { reason }) }) }]} />}
            </div>
            {t.condition && <p>{t.condition}</p>}
            <dl className="grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1"><dt className="text-muted">From</dt><dd>{t.pickup}</dd><dt className="text-muted">To</dt><dd>{t.destination}</dd>{(t.callerName || t.callerPhone) && <><dt className="text-muted">Caller</dt><dd>{t.callerName} {t.callerPhone && <a className="font-medium text-brand-700 hover:underline" href={`tel:${t.callerPhone.replace(/\s/g, '')}`}>{t.callerPhone}</a>}</dd></>}{t.vehicle && <><dt className="text-muted">Vehicle</dt><dd>{t.vehicle.regNo}, {t.driver?.fullName} <a className="font-medium text-brand-700 hover:underline" href={`tel:${t.driver?.phone.replace(/\s/g, '')}`}><Phone size={12} className="inline" /> {t.driver?.phone}</a>{t.attendant ? `, with ${t.attendant}` : ''}</dd></>}</dl>
            {t.alertTriage && !t.erVisit && live && <p className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-red-700"><Siren size={16} className="mt-0.5 shrink-0" />Emergency is told: level {t.alertTriage}, {t.alertNote}{t.expectedAt && `, expected ${fmtAt(t.expectedAt)}`}</p>}
            {t.erVisit && <p className="text-emerald-800">Registered in emergency as {t.erVisit.arrivalNo}</p>}
            <Steps t={t} />
            <div className="flex flex-wrap gap-2">
              {write && t.status === 'REQUESTED' && <Button className="min-h-11" onClick={() => setAct({ what: 'assign', t })}>Send a vehicle</Button>}
              {write && next && <Button className="min-h-11" disabled={step.isPending} onClick={() => (next.km ? setAct({ what: 'step', t }) : step.mutate(t))}>{next.label}</Button>}
              {t.toUs && t.alertTriage && !t.erVisit && ['LEFT', 'ARRIVED'].includes(t.status) && can('er:write') && <Button className="min-h-11" variant="ghost" disabled={arrive.isPending} onClick={() => arrive.mutate(t)}>Register in emergency</Button>}
              {write && t.billStatus === 'OPEN' && ['ARRIVED', 'CLOSED'].includes(t.status) && <><Button className="min-h-11" variant="ghost" onClick={() => setAct({ what: 'bill', t })}>Charge for it</Button><Button className="min-h-11" variant="quiet" onClick={() => void ask({ title: 'Mark this call as free?', yes: 'No charge', input: { label: 'Why nothing is charged' }, run: (reason) => post(`/ambulance/trips/${t.id}/no-charge`, { reason }) })}>No charge</Button></>}
            </div>
          </li>) })}</ul>
      )}</Load>
      {act?.what === 'assign' && <Assign t={act.t} onClose={close} />}
      {act?.what === 'step' && <Reading t={act.t} onClose={close} />}
      {act?.what === 'alert' && <Alert t={act.t} onClose={close} />}
      {act?.what === 'bill' && <Bill t={act.t} onClose={close} />}
    </div>
  )
}
function Steps({ t }: { t: Trip }) {
  const at = ([['Left', t.startedAt], ['With the patient', t.reachedAt], ['Set off', t.leftAt], ['Arrived', t.arrivedAt], ['Back', t.closedAt]] as const).filter(([, v]) => v)
  return at.length ? <p className="text-xs text-muted">{at.map(([l, v]) => `${l} ${fmtAt(v!)}`).join(' · ')}{t.distanceKm !== null && ` · ${t.distanceKm} km`}</p> : null
}

function NewCall({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(), [patient, setPatient] = useState<PatientRow | null>(null)
  const [f, setF] = useState({ purpose: 'EMERGENCY', callerName: '', callerPhone: '', patientLabel: '', condition: '', pickup: '', destination: 'This hospital' })
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }), [toUs, setToUs] = useState('YES')
  const send = useMoney<{ tripNo: string }>({ scope: 'ambulance-call', label: 'Ambulance call', path: '/ambulance/trips', body: () => ({ ...filled(f), toUs: toUs === 'YES', ...(patient ? { patientId: patient.id, patientLabel: undefined } : {}) }), onSuccess: (t) => { void qc.invalidateQueries({ queryKey: ['ambulance'] }); toast(`Call ${t.tripNo} saved. Send a vehicle next`); onClose() } })
  return (
    <FormModal title="New ambulance call" size="lg" onClose={onClose} onSubmit={() => (send.unsure ? send.retry() : send.send())} save={send} ready={send.unsure || ((!!patient || f.patientLabel.trim().length > 1) && f.pickup.trim().length > 2 && f.destination.trim().length > 2)} action={send.unsure ? 'Save it again' : 'Save the call'}>
      <Field label="What for" group><Choose label="What for" value={f.purpose} onChange={(purpose) => setF({ ...f, purpose })} options={opts(PURPOSE)} /></Field>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Caller’s phone"><input className={inputCls} autoFocus inputMode="tel" value={f.callerPhone} onChange={up('callerPhone')} maxLength={16} /></Field><Field label="Caller’s name"><input className={inputCls} value={f.callerName} onChange={up('callerName')} maxLength={80} /></Field></div>
      <Field label="Pick-up address" required><input className={inputCls} value={f.pickup} onChange={up('pickup')} placeholder="House, street, landmark" maxLength={300} /></Field>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Coming to this hospital?" group><Choose label="Coming to this hospital" value={toUs} onChange={(v) => { setToUs(v); setF({ ...f, destination: v === 'YES' ? 'This hospital' : '' }) }} options={[{ value: 'YES', label: 'Yes' }, { value: 'NO', label: 'No' }]} /></Field><Field label="Where to" required><input className={inputCls} value={f.destination} onChange={up('destination')} maxLength={300} /></Field></div>
      <Field label="Patient, if registered here"><PatientSearch value={patient} onChange={setPatient} allowCreate={false} /></Field>
      {!patient && <Field label="Name, or how to recognise them" required><input className={inputCls} value={f.patientLabel} onChange={up('patientLabel')} placeholder="Man, about 60" maxLength={120} /></Field>}
      <Field label="What is wrong"><input className={inputCls} value={f.condition} onChange={up('condition')} placeholder="Chest pain for an hour" maxLength={300} /></Field>
      {send.unsure && <Notice>No answer came back. Save it again: the call will not be made twice.</Notice>}
    </FormModal>
  )
}

function Assign({ t, onClose }: { t: Trip; onClose: () => void }) {
  const setup = useSetup(), [f, setF] = useState({ vehicleId: '', driverId: '', attendant: t.attendant ?? '' })
  const save = useSave<void, { warnings: string[] }>({ path: `/ambulance/trips/${t.id}/assign`, body: () => filled(f), keys: ['ambulance'], said: (r) => (r.warnings.length ? `Sent. ${r.warnings.join('. ')}` : 'Vehicle and driver chosen'), done: onClose })
  const free = <T extends { active: boolean; onTrip: { id: string } | null }>(l: T[] | undefined) => (l ?? []).filter((x) => x.active && (!x.onTrip || x.onTrip.id === t.id)), v = free(setup.data?.vehicles), d = free(setup.data?.drivers)
  const bad = [...(v.find((x) => x.id === f.vehicleId)?.papers.filter((p) => p.state === 'EXPIRED').map((p) => `${setup.data!.docKinds[p.kind]} of this vehicle ran out on ${fmtDate(p.expiresOn)}`) ?? []), ...(d.find((x) => x.id === f.driverId)?.licenceState === 'EXPIRED' ? ['This driver’s licence has run out'] : [])]
  return (
    <FormModal title={`Send a vehicle for ${t.patientLabel}`} onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={!!f.vehicleId && !!f.driverId} action="Send">
      {setup.data && (!v.length || !d.length) && <Notice>{!v.length ? 'No vehicle is free.' : 'No driver is free.'} Vehicles and drivers on another call are not listed.</Notice>}
      <Field label="Vehicle" required><Select value={f.vehicleId} onChange={(vehicleId) => setF({ ...f, vehicleId })} placeholder="Choose" options={v.map((x) => ({ value: x.id, label: x.name ? `${x.regNo}, ${x.name}` : x.regNo, hint: KIND[x.kind] }))} /></Field>
      <Field label="Driver" required><Select value={f.driverId} onChange={(driverId) => setF({ ...f, driverId })} placeholder="Choose" options={d.map((x) => ({ value: x.id, label: x.fullName, hint: x.phone }))} /></Field>
      <Field label="Nurse or attendant"><input className={inputCls} value={f.attendant} onChange={(e) => setF({ ...f, attendant: e.target.value })} maxLength={80} /></Field>
      <Notice title="Papers to renew" items={bad} />
    </FormModal>
  )
}

function Reading({ t, onClose }: { t: Trip; onClose: () => void }) {
  const n = NEXT[t.status]!, leaving = n.step === 'STARTED', known = t.startKm !== null, [km, setKm] = useState(''), [distance, setDistance] = useState('')
  const save = useSave({ path: `/ambulance/trips/${t.id}/step`, body: () => ({ step: n.step, ...(km ? { km: Number(km) } : {}), ...(distance ? { distanceKm: Number(distance) } : {}) }), keys: ['ambulance'], done: onClose })
  return (
    <FormModal title={n.label} dirty={false} onClose={onClose} onSubmit={() => save.mutate()} save={save} action={n.label}>
      {leaving || known ? <Field label="Kilometre counter" hint={leaving ? 'Leave it empty if nobody read it.' : `It was ${t.startKm!.toLocaleString('en-IN')} at the start.`}><input className={inputCls} autoFocus inputMode="numeric" value={km} onChange={(e) => setKm(e.target.value.replace(/\D/g, ''))} /></Field>
        : <Field label="Distance driven, km" hint="The counter was not read at the start."><input className={inputCls} autoFocus inputMode="numeric" value={distance} onChange={(e) => setDistance(e.target.value.replace(/\D/g, ''))} /></Field>}
    </FormModal>
  )
}

function Alert({ t, onClose }: { t: Trip; onClose: () => void }) {
  const [f, setF] = useState({ triage: t.alertTriage ?? 0, note: t.alertNote ?? t.condition ?? '', expectedAt: localNow(20) })
  const save = useSave({ path: `/ambulance/trips/${t.id}/alert`, body: () => ({ triage: f.triage, note: f.note.trim(), expectedAt: toIso(f.expectedAt) }), keys: ['ambulance', 'inbox'], said: 'It is on the emergency board', done: onClose })
  return (
    <FormModal title={`Tell emergency about ${t.patientLabel}`} onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={f.triage > 0 && f.note.trim().length > 2 && !!f.expectedAt} action="Tell emergency">
      <Field label="How urgent (1 is the sickest)" group required><div role="radiogroup" aria-label="How urgent" className="grid grid-cols-5 gap-2">{TRIAGE.map((l, i) => <button key={l} type="button" role="radio" aria-checked={f.triage === i + 1} onClick={() => setF({ ...f, triage: i + 1 })} className={clsx('rounded-xl px-1 py-2 text-center text-xs font-medium outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200', f.triage === i + 1 ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface')}><span className="block text-lg font-bold">{i + 1}</span>{l}</button>)}</div></Field>
      <Field label="What the doctors should know" required><input className={inputCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Unconscious, on oxygen, BP 80/50" maxLength={300} /></Field>
      <Field label="Expected at" required><input type="datetime-local" className={inputCls} value={f.expectedAt} onChange={(e) => setF({ ...f, expectedAt: e.target.value })} /></Field>
    </FormModal>
  )
}

function Bill({ t, onClose }: { t: Trip; onClose: () => void }) {
  const qc = useQueryClient(), setup = useSetup(), prices = usePrices(), c = setup.data?.charges, price = (id?: string) => prices.data?.items.find((i) => i.id === id)
  const base = price(c?.baseFeeItemId), per = price(c?.perKmFeeItemId), extra = per ? Math.max(0, (t.distanceKm ?? 0) - (c?.includedKm ?? 0)) : 0
  const send = useMoney<Charge>({ scope: `ambulance-bill:${t.id}`, label: `Ambulance call ${t.tripNo}`, path: `/ambulance/trips/${t.id}/bill`, onSuccess: (r) => { for (const k of ['ambulance', 'invoices', 'care-charges', 'ipd']) void qc.invalidateQueries({ queryKey: [k] }); toast(`${rupees(r.amountPaise)} charged.${chargeSaid(r)}`); onClose() } })
  return (
    <FormModal title={`Charge for ${t.tripNo}`} dirty={false} onClose={onClose} onSubmit={() => (send.unsure ? send.retry() : send.send())} save={send} action={send.unsure ? 'Send it again' : 'Charge'}>
      {base ? <dl className="space-y-2 rounded-xl bg-surface p-4"><div className="flex justify-between gap-3"><dt>{base.name}{c!.includedKm ? `, ${c!.includedKm} km included` : ''}</dt><dd className="tabular-nums">{rupees(base.pricePaise)}</dd></div>{per && <div className="flex justify-between gap-3"><dt>{extra} km more, {rupees(per.pricePaise)} each</dt><dd className="tabular-nums">{rupees(extra * per.pricePaise)}</dd></div>}<div className="flex justify-between gap-3 border-t border-line pt-2 font-semibold"><dt>Before tax</dt><dd className="tabular-nums">{rupees(base.pricePaise + extra * (per?.pricePaise ?? 0))}</dd></div></dl> : <p className="text-muted">The price is taken from Vehicles, drivers and charges.</p>}
      <p className="text-muted">It goes on the inpatient bill or the emergency visit when the patient has one, and otherwise on a bill of its own.</p>
      {send.unsure && <Notice>No answer came back. Send it again: it will not be charged twice.</Notice>}
    </FormModal>
  )
}

const BILL: Record<string, string> = { OPEN: 'Not charged yet', BILLED: 'On a bill', ON_CARE: 'On the hospital bill', NO_CHARGE: 'No charge' }
function Past() {
  const [text, setText] = useState(''), search = useDebounced(text.trim()), q = usePaged<Trip>(['ambulance', 'trips', 'past'], '/ambulance/trips', { open: 0, q: search })
  return <div><Toolbar><SearchBox value={text} onChange={setText} placeholder="Name, call number or phone" label="Search past calls" className="w-full sm:w-80" /></Toolbar><Load q={q} what="The past calls">{({ rows }) => (
    <Table label="Past calls" minWidth={740} head={['Call', 'Patient', 'From and to', 'Vehicle', { label: 'Km', right: true }, 'Charge']} empty={!rows.length && <Empty>{search ? `No call matches "${search}".` : 'No past calls.'}</Empty>}>{rows.map((t) => <tr key={t.id}><td className="font-semibold">{t.tripNo}<span className="block text-xs font-normal text-muted">{fmtWhen(t.calledAt)}</span></td><td>{t.patientLabel}{t.status === 'CANCELLED' && <span className="block text-xs text-muted">Cancelled: {t.cancelReason}</span>}</td><td className="max-w-72">{t.pickup}<span className="block text-xs text-muted">to {t.destination}</span></td><td>{t.vehicle?.regNo ?? '-'}<span className="block text-xs text-muted">{t.driver?.fullName}</span></td><td className="text-right tabular-nums">{t.distanceKm ?? '-'}</td><td>{t.invoice ? `${rupees(t.invoice.totalPaise)}, ${t.invoice.invoiceNo}` : BILL[t.billStatus]}{t.billStatus === 'NO_CHARGE' && t.status !== 'CANCELLED' && <span className="block text-xs text-muted">{t.billReason}</span>}</td></tr>)}</Table>
  )}</Load>{q.pager}</div>
}

function Fleet() {
  const { can } = useAuth(), manage = can('ambulance:manage'), q = useSetup(), [act, setAct] = useState<{ what: 'vehicle' | 'driver' | 'licence' | 'paper'; id?: string; name?: string } | null>(null), close = () => setAct(null)
  const flip = useSave<{ what: 'vehicles' | 'drivers'; id: string; active: boolean }>({ path: (v) => `/ambulance/${v.what}/${v.id}`, method: 'PATCH', body: (v) => ({ active: v.active }), keys: ['ambulance'] })
  return (
    <Load q={q} what="The vehicles">{(s) => (
      <div className="space-y-8">
        <Problem error={flip.error} />
        <section><div className="mb-3 flex items-center gap-3"><h2 className="mr-auto text-lg font-semibold">Vehicles</h2>{manage && <Button size="sm" variant="ghost" onClick={() => setAct({ what: 'vehicle' })}><Plus size={14} /> Add a vehicle</Button>}</div>
          <Table label="Vehicles" minWidth={740} head={['Vehicle', 'Kind', 'Papers', 'Now', { label: '', sr: 'Actions' }]} empty={!s.vehicles.length && <Empty>No vehicles yet.</Empty>}>{s.vehicles.map((v) => <tr key={v.id} className={clsx(!v.active && 'text-muted')}><td className="font-semibold">{v.regNo}<span className="block text-xs font-normal text-muted">{v.name}{v.ownership === 'PARTNER' ? ' Partner’s vehicle' : ''}</span></td><td>{KIND[v.kind]}</td><td>{v.papers.length ? <ul className="space-y-0.5">{v.papers.map((p) => <li key={p.id} className={PAPER[p.state]}>{s.docKinds[p.kind]} {p.state === 'EXPIRED' ? 'ran out' : 'until'} {fmtDate(p.expiresOn)}</li>)}</ul> : <span className="text-amber-800">None entered</span>}</td><td>{!v.active ? 'Out of use' : v.onTrip ? `On call ${v.onTrip.tripNo}` : 'Free'}</td><td className="text-right">{manage && <RowMenu label={`Actions for ${v.regNo}`} items={[{ label: 'Add or renew a paper', onSelect: () => setAct({ what: 'paper', id: v.id, name: v.regNo }) }, { label: v.active ? 'Take out of use' : 'Use again', onSelect: () => flip.mutate({ what: 'vehicles', id: v.id, active: !v.active }) }]} />}</td></tr>)}</Table>
        </section>
        <section><div className="mb-3 flex items-center gap-3"><h2 className="mr-auto text-lg font-semibold">Drivers</h2>{manage && <Button size="sm" variant="ghost" onClick={() => setAct({ what: 'driver' })}><Plus size={14} /> Add a driver</Button>}</div>
          <Table label="Drivers" minWidth={640} head={['Driver', 'Phone', 'Driving licence', 'Now', { label: '', sr: 'Actions' }]} empty={!s.drivers.length && <Empty>No drivers yet.</Empty>}>{s.drivers.map((d) => <tr key={d.id} className={clsx(!d.active && 'text-muted')}><td className="font-semibold">{d.fullName}</td><td><a className="text-brand-700 hover:underline" href={`tel:${d.phone.replace(/\s/g, '')}`}>{d.phone}</a></td><td className={PAPER[d.licenceState]}>{d.licenceState === 'NOT_ENTERED' ? 'Not entered' : `${d.licenceState === 'EXPIRED' ? 'Ran out' : 'Until'} ${fmtDate(d.licenceExpiresOn)}`}<span className="block text-xs font-normal text-muted">{d.licenceNo}</span></td><td>{!d.active ? 'Not working here' : d.onTrip ? `On call ${d.onTrip.tripNo}` : 'Free'}</td><td className="text-right">{manage && <RowMenu label={`Actions for ${d.fullName}`} items={[{ label: 'Change the licence', onSelect: () => setAct({ what: 'licence', id: d.id, name: d.fullName }) }, { label: d.active ? 'No longer works here' : 'Works here again', onSelect: () => flip.mutate({ what: 'drivers', id: d.id, active: !d.active }) }]} />}</td></tr>)}</Table>
        </section>
        {manage && <ChargesForm c={s.charges} />}
        {act?.what === 'vehicle' && <AddVehicle onClose={close} />}
        {act?.what === 'paper' && <AddPaper id={act.id!} name={act.name!} kinds={s.docKinds} onClose={close} />}
        {(act?.what === 'driver' || act?.what === 'licence') && <DriverForm id={act.id} name={act.name} onClose={close} />}
      </div>
    )}</Load>
  )
}
function AddVehicle({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ regNo: '', name: '', kind: 'BASIC', ownership: 'OWN' }), save = useSave({ path: '/ambulance/vehicles', body: () => filled(f), keys: ['ambulance'], said: 'Vehicle added. Enter its papers next', done: onClose })
  return <FormModal title="Add a vehicle" onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={f.regNo.trim().length > 4} action="Add the vehicle"><div className="grid gap-3 sm:grid-cols-2"><Field label="Registration number" required><input className={inputCls} autoFocus value={f.regNo} onChange={(e) => setF({ ...f, regNo: e.target.value.toUpperCase() })} placeholder="KA 01 AB 1234" maxLength={16} /></Field><Field label="What you call it"><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Ambulance 1" maxLength={60} /></Field></div><Field label="Kind"><Select value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={opts(KIND)} /></Field><Field label="Whose is it" group><Choose label="Whose is it" value={f.ownership} onChange={(ownership) => setF({ ...f, ownership })} options={[{ value: 'OWN', label: 'The hospital’s' }, { value: 'PARTNER', label: 'A partner’s' }]} /></Field></FormModal>
}
function AddPaper({ id, name, kinds, onClose }: { id: string; name: string; kinds: Record<string, string>; onClose: () => void }) {
  const [f, setF] = useState({ kind: '', number: '', expiresOn: '' }), save = useSave({ path: `/ambulance/vehicles/${id}/documents`, body: () => filled(f), keys: ['ambulance', 'inbox'], said: 'Paper saved', done: onClose })
  return <FormModal title={`Paper for ${name}`} onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={!!f.kind && !!f.expiresOn} action="Save the paper"><Field label="Paper" required><Select value={f.kind} onChange={(kind) => setF({ ...f, kind })} placeholder="Choose" options={opts(kinds)} /></Field><div className="grid gap-3 sm:grid-cols-2"><Field label="Number"><input className={inputCls} value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} maxLength={60} /></Field><Field label="Valid until" required hint="You are reminded 30 days before."><input type="date" className={inputCls} value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} /></Field></div></FormModal>
}
function DriverForm({ id, name, onClose }: { id?: string; name?: string; onClose: () => void }) {
  const [f, setF] = useState({ fullName: '', phone: '', licenceNo: '', licenceExpiresOn: '' }), save = useSave({ path: id ? `/ambulance/drivers/${id}` : '/ambulance/drivers', method: id ? 'PATCH' : 'POST', body: () => filled(f), keys: ['ambulance', 'inbox'], said: 'Saved', done: onClose })
  return <FormModal title={id ? `Driving licence of ${name}` : 'Add a driver'} onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={id ? !!f.licenceExpiresOn : f.fullName.trim().length > 1 && f.phone.trim().length > 5} action="Save">{!id && <div className="grid gap-3 sm:grid-cols-2"><Field label="Full name" required><input className={inputCls} autoFocus value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} maxLength={80} /></Field><Field label="Phone" required><input className={inputCls} inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} maxLength={16} /></Field></div>}<div className="grid gap-3 sm:grid-cols-2"><Field label="Licence number"><input className={inputCls} value={f.licenceNo} onChange={(e) => setF({ ...f, licenceNo: e.target.value })} maxLength={30} /></Field><Field label="Valid until" required={!!id}><input type="date" className={inputCls} value={f.licenceExpiresOn} onChange={(e) => setF({ ...f, licenceExpiresOn: e.target.value })} /></Field></div></FormModal>
}
function ChargesForm({ c }: { c: Setup['charges'] }) {
  const prices = usePrices(), [f, setF] = useState({ baseFeeItemId: c.baseFeeItemId ?? '', includedKm: String(c.includedKm), perKmFeeItemId: c.perKmFeeItemId ?? '' })
  const save = useSave({ path: '/ambulance/charges', method: 'PUT', body: () => ({ ...filled({ baseFeeItemId: f.baseFeeItemId, perKmFeeItemId: f.perKmFeeItemId }), includedKm: Number(f.includedKm || 0) }), keys: ['ambulance'], said: 'Charges saved' })
  return (
    <section className="max-w-3xl"><h2 className="mb-1 text-lg font-semibold">What a call costs</h2><p className="mb-3 text-sm text-muted">Items from the price list in Settings.</p>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}><div className="grid gap-3 sm:grid-cols-3"><Field label="Each call"><Select value={f.baseFeeItemId} onChange={(baseFeeItemId) => setF({ ...f, baseFeeItemId })} options={priceOptions(prices.data?.items, 'Not chosen')} /></Field><Field label="Km included"><input className={inputCls} inputMode="numeric" value={f.includedKm} onChange={(e) => setF({ ...f, includedKm: e.target.value.replace(/\D/g, '') })} /></Field><Field label="Each km after that"><Select value={f.perKmFeeItemId} onChange={(perKmFeeItemId) => setF({ ...f, perKmFeeItemId })} options={priceOptions(prices.data?.items)} /></Field></div><Problem error={save.error ?? prices.error} /><Button type="submit" variant="ghost" disabled={save.isPending}>Save the charges</Button></form>
    </section>
  )
}

// ── on the emergency board ──
interface Coming { id: string; tripNo: string; patientLabel: string; triage: number; note: string; expectedAt: string | null; status: string; vehicle: string | null }
/** Who is on the way, above the patients who are already here. Nothing is drawn when the module is off or nobody is coming. */
export function OnTheWay() {
  const { can, hasFeature, isReadOnly } = useAuth(), on = hasFeature('ambulance') || isReadOnly('ambulance')
  const q = useQuery({ queryKey: ['ambulance', 'incoming'], queryFn: () => api<Coming[]>('/ambulance/incoming'), enabled: on, refetchInterval: 15_000 })
  const arrive = useSave<string>({ path: (id) => `/ambulance/trips/${id}/arrival`, body: () => ({}), keys: ['ambulance', 'er', 'inbox'], said: 'Registered. The patient is on the board' })
  if (!on || (!q.data?.length && !q.error)) return null
  return (
    <section aria-label="On the way by ambulance" className="mb-5 space-y-3 rounded-2xl bg-red-50 p-4 ring-1 ring-red-200">
      <h2 className="flex items-center gap-2 font-semibold"><Siren size={18} className="text-red-600" /> On the way by ambulance</h2>
      <Problem error={arrive.error ?? (q.error ? new Error('The list of ambulances on the way could not be loaded.') : null)} retry={q.error && !arrive.error ? () => void q.refetch() : undefined} />
      <ul className="space-y-2">{q.data?.map((t) => { const late = !!t.expectedAt && new Date(t.expectedAt) < new Date(); return <li key={t.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-white p-3 text-sm ring-1 ring-line"><span className={clsx('grid size-9 shrink-0 place-items-center rounded-lg text-base font-bold', t.triage === 1 ? 'bg-red-600 text-white' : t.triage === 2 ? 'bg-orange-500 text-white' : 'bg-amber-200 text-amber-950')} title={TRIAGE[t.triage - 1]}><span className="sr-only">Level </span>{t.triage}</span><span className="min-w-0 flex-1"><span className="block font-semibold">{t.patientLabel}</span><span className="block text-muted">{t.note}</span></span><span className={clsx('whitespace-nowrap', late && 'font-semibold text-red-700')}>{t.status === 'ARRIVED' ? 'At the door' : t.expectedAt ? `${late ? 'Was expected' : 'Expected'} ${fmtAt(t.expectedAt)}` : ''}{t.vehicle && <span className="block text-xs font-normal text-muted">{t.vehicle}</span>}</span>{can('er:write') && <Button variant="ghost" className="min-h-11" disabled={arrive.isPending} onClick={() => arrive.mutate(t.id)}>Has arrived</Button>}</li> })}</ul>
    </section>
  )
}
