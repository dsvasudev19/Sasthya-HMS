import { useQuery, useQueryClient } from '@tanstack/react-query'
import { addDaysTo, istDate } from '@hms/contracts'
import clsx from 'clsx'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../../auth'
import Select from '../../../components/Select'
import { Empty, Load, Notice, Pill } from '../../../components/States'
import { Button, Fact, Field, inputCls, Modal, rowCls, SearchBox, Table, Toolbar } from '../../../components/ui'
import { api } from '../../../lib/api'
import { useDebounced, usePaged } from '../../../lib/paged'
import { ageOf } from '../../../lib/format'
import { Check, Choose, filled, fmtDate, fmtWhen, FormModal, localNow, opts, toIso, useSave } from '../kit'
import { DONATION_STATUS, Group, GroupPick, UNIT_STATUS, useSetup, useStaff } from './shared'

interface Donor { id: string; donorNo: string; fullName: string; gender: string; dateOfBirth: string; phone: string | null; address: string | null; abo: string | null; rh: string | null; deferred: boolean; permanentlyDeferred: boolean; deferredUntil: string | null; donations: number; lastDonationAt: string | null }
interface DonorFull extends Omit<Donor, 'donations'> { deferrals: { id: string; label: string; note: string | null; startsOn: string; endsOn: string | null }[]; donations: { id: string; donationNo: string; collectedAt: string; volumeMl: number; status: string; units: { id: string; component: string; status: string }[] }[] }
const GENDER: Record<string, string> = { FEMALE: 'Female', MALE: 'Male', OTHER: 'Other' }
const standing = (d: { deferred: boolean; permanentlyDeferred: boolean; deferredUntil: string | null }) => (!d.deferred ? <Pill className="bg-emerald-100 text-emerald-800">May be examined</Pill> : d.permanentlyDeferred ? <Pill className="bg-red-100 text-red-700">May not donate</Pill> : <Pill className="bg-amber-100 text-amber-800">Not before {fmtDate(d.deferredUntil)}</Pill>)

export default function Donors({ adding, onAdded }: { adding: boolean; onAdded: () => void }) {
  const [search, setSearch] = useState(''), [open, setOpen] = useState<string | null>(null)
  const find = useDebounced(search.trim()), q = usePaged<Donor>(['blood', 'donors'], '/blood/donors', { q: find })
  return (
    <div>
      <Toolbar><SearchBox value={search} onChange={setSearch} placeholder="Name, phone or donor number" label="Search donors" className="w-full sm:w-80" /></Toolbar>
      <Load q={q} what="The donors">{({ rows }) => (
        <Table label="Donors" minWidth={740} head={['Donor', 'Group', 'Phone', { label: 'Donations', right: true }, 'Last time', 'Standing']} empty={!rows.length && <Empty>{find ? `No donor matches "${find}".` : 'No donors yet.'}</Empty>}>
          {rows.map((d) => <tr key={d.id} className={rowCls} onClick={() => setOpen(d.id)}><td><button className="font-semibold text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); setOpen(d.id) }}>{d.fullName}</button><span className="block text-xs text-muted">{d.donorNo}, {GENDER[d.gender]}, {ageOf(d.dateOfBirth)} y</span></td><td><Group abo={d.abo} rh={d.rh} /></td><td>{d.phone ?? '-'}</td><td className="text-right tabular-nums">{d.donations}</td><td className="whitespace-nowrap">{fmtDate(d.lastDonationAt)}</td><td>{standing(d)}</td></tr>)}
        </Table>
      )}</Load>
      {q.pager}
      {adding && <AddDonor onClose={onAdded} onAdded={(id) => { onAdded(); setOpen(id) }} />}
      {open && <DonorModal id={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

function AddDonor({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => void }) {
  const [f, setF] = useState({ fullName: '', gender: '', dateOfBirth: '', phone: '', address: '' })
  const save = useSave<void, { id: string }>({ path: '/blood/donors', body: () => filled(f), keys: ['blood'], said: 'Donor added', done: (d) => onAdded(d.id) })
  return (
    <FormModal title="Add a donor" onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={f.fullName.trim().length > 1 && !!f.gender && !!f.dateOfBirth} action="Add the donor">
      <Field label="Full name" required><input className={inputCls} autoFocus value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} maxLength={120} /></Field>
      <Field label="Sex" group required><Choose label="Sex" value={f.gender} onChange={(gender) => setF({ ...f, gender })} options={opts(GENDER)} /></Field>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Date of birth" required hint="Donors are 18 to 65 years old."><input type="date" className={inputCls} value={f.dateOfBirth} onChange={(e) => setF({ ...f, dateOfBirth: e.target.value })} /></Field><Field label="Phone"><input className={inputCls} inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} maxLength={20} /></Field></div>
      <Field label="Address"><input className={inputCls} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} maxLength={300} /></Field>
    </FormModal>
  )
}

function DonorModal({ id, onClose }: { id: string; onClose: () => void }) {
  const setup = useSetup(), names = setup.data?.lists.components ?? {}, [act, setAct] = useState<'collect' | 'defer' | null>(null)
  const q = useQuery({ queryKey: ['blood', 'donor', id], queryFn: () => api<DonorFull>(`/blood/donors/${id}`) })
  if (act === 'collect' && q.data) return <Collect d={q.data} onClose={() => setAct(null)} />
  if (act === 'defer' && q.data) return <Defer d={q.data} onClose={() => setAct(null)} />
  return (
    <Modal title={q.data?.fullName ?? 'Donor'} size="lg" onClose={onClose}>
      <Load q={q} what="This donor">{(d) => (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center gap-3"><Group abo={d.abo} rh={d.rh} big />{standing(d)}<div className="ml-auto flex gap-2">{!d.permanentlyDeferred && <Button size="sm" variant="ghost" onClick={() => setAct('defer')}>Turn away for now</Button>}{!d.deferred && <Button size="sm" onClick={() => setAct('collect')}>Record a donation</Button>}</div></div>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4"><Fact label="Donor number">{d.donorNo}</Fact><Fact label="Sex, age">{GENDER[d.gender]}, {ageOf(d.dateOfBirth)} y</Fact><Fact label="Phone">{d.phone ?? '-'}</Fact><Fact label="Address">{d.address ?? '-'}</Fact></dl>
          {d.deferrals.length > 0 && <div><h3 className="mb-2 font-semibold">Turned away</h3><ul className="space-y-2">{d.deferrals.map((x) => <li key={x.id}>{x.label}, from {fmtDate(x.startsOn)} {x.endsOn ? `until ${fmtDate(x.endsOn)}` : 'for good'}{x.note && <span className="block text-xs text-muted">{x.note}</span>}</li>)}</ul></div>}
          <div><h3 className="mb-2 font-semibold">Donations</h3>{d.donations.length === 0 ? <p className="text-muted">None yet.</p> : <ul className="space-y-2">{d.donations.map((x) => <li key={x.id} className="flex flex-wrap items-center gap-2 rounded-xl p-3 ring-1 ring-line"><span className="font-semibold">{x.donationNo}</span><span className="text-muted">{fmtWhen(x.collectedAt)}, {x.volumeMl} ml</span><Pill className={clsx('ml-auto', DONATION_STATUS[x.status]![1])}>{DONATION_STATUS[x.status]![0]}</Pill>{x.units.length > 0 && <span className="w-full text-xs text-muted">{x.units.map((u) => `${names[u.component]}: ${UNIT_STATUS[u.status]![0].toLowerCase()}`).join(' · ')}</span>}</li>)}</ul>}</div>
        </div>
      )}</Load>
    </Modal>
  )
}

function Defer({ d, onClose }: { d: DonorFull; onClose: () => void }) {
  const setup = useSetup(), list = setup.data?.lists.deferrals ?? {}
  const [f, setF] = useState({ reasonCode: '', endsOn: '', note: '' }), rule = list[f.reasonCode]
  const save = useSave({ path: `/blood/donors/${d.id}/deferrals`, body: () => filled(f), keys: ['blood'], said: 'Saved', done: onClose })
  return (
    <FormModal title={`Turn away ${d.fullName}`} onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={!!f.reasonCode && (rule?.days !== 0 || !!f.endsOn)} action="Save">
      <Field label="Reason" required><Select value={f.reasonCode} onChange={(reasonCode) => setF({ ...f, reasonCode, endsOn: '' })} placeholder="Choose" options={Object.entries(list).map(([value, r]) => ({ value, label: r.label, hint: r.days === null ? 'For good' : r.days ? `At least ${r.days} days` : 'Until a day you choose' }))} /></Field>
      {rule && (rule.days === null ? <Notice>This donor will not be able to donate again.</Notice> : <Field label="May come again on" required={rule.days === 0} hint={rule.days ? `At the earliest ${fmtDate(addDaysTo(istDate(), rule.days))}. Leave it empty for that day.` : undefined}><input type="date" className={inputCls} value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></Field>)}
      <Field label="Note"><input className={inputCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={300} /></Field>
    </FormModal>
  )
}

const BAGS = { SINGLE: 'Single', DOUBLE: 'Double', TRIPLE: 'Triple', QUADRUPLE: 'Quadruple' }
function Collect({ d, onClose }: { d: DonorFull; onClose: () => void }) {
  const people = useStaff(), officers = (people.data ?? []).filter((p) => p.roles.some((r) => r === 'DOCTOR' || r === 'PATHOLOGIST'))
  const [f, setF] = useState({ donationNo: '', donorKind: 'VOLUNTARY', replacementFor: '', collectedAt: localNow(), volumeMl: '350', bagType: 'TRIPLE', anticoagulant: 'CPDA-1', bagLot: '', bagMaker: '', weightKg: '', hb: '', systolic: '', diastolic: '', pulse: '', temp: '', examinedBy: '' })
  const [q, setQ] = useState({ wellToday: false, noRecentIllness: false, noInfectionRisk: false }), [consent, setConsent] = useState(false)
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }), n = (v: string) => Number(v)
  const save = useSave({
    path: `/blood/donors/${d.id}/donations`, keys: ['blood'], said: `Donation ${f.donationNo} saved. Enter its components and tests next`, done: onClose,
    body: () => ({ donationNo: f.donationNo, donorKind: f.donorKind, collectedAt: toIso(f.collectedAt), volumeMl: n(f.volumeMl), bagType: f.bagType, anticoagulant: f.anticoagulant, bagLot: f.bagLot, weightKg: Math.round(n(f.weightKg)), hbTenths: Math.round(n(f.hb) * 10), systolic: n(f.systolic), diastolic: n(f.diastolic), pulse: n(f.pulse), questionnaire: q, consent, examinedBy: f.examinedBy, ...filled({ replacementFor: f.donorKind === 'REPLACEMENT' ? f.replacementFor : '', bagMaker: f.bagMaker, temperatureTenths: f.temp ? Math.round(n(f.temp) * 10) : undefined }) }),
  })
  const num = (k: 'weightKg' | 'hb' | 'systolic' | 'diastolic' | 'pulse' | 'temp', label: string, required = true) => <Field label={label} required={required}><input className={inputCls} inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
  const ready = f.donationNo.trim().length > 2 && !!f.bagLot.trim() && !!f.examinedBy && !!f.weightKg && !!f.hb && !!f.systolic && !!f.diastolic && !!f.pulse && Object.values(q).every(Boolean) && consent && (f.donorKind !== 'REPLACEMENT' || !!f.replacementFor.trim())
  return (
    <FormModal title={`Donation by ${d.fullName}`} size="xl" onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={ready} action="Save the donation">
      <h3 className="font-semibold">Before the donation</h3>
      <div className="grid gap-3 lg:grid-cols-3"><Check checked={q.wellToday} onChange={(wellToday) => setQ({ ...q, wellToday })}>Feels well, has slept and eaten</Check><Check checked={q.noRecentIllness} onChange={(noRecentIllness) => setQ({ ...q, noRecentIllness })}>No recent illness, operation, vaccine or medicine that rules it out</Check><Check checked={q.noInfectionRisk} onChange={(noInfectionRisk) => setQ({ ...q, noInfectionRisk })}>No risk of an infection passed on by blood</Check></div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">{num('weightKg', 'Weight, kg')}{num('hb', 'Hb, g/dl')}{num('systolic', 'BP, upper')}{num('diastolic', 'BP, lower')}{num('pulse', 'Pulse')}{num('temp', 'Temp, °C', false)}</div>
      <Field label="Examined and passed by" required><Select value={f.examinedBy} onChange={(examinedBy) => setF({ ...f, examinedBy })} placeholder="Choose the medical officer" options={officers.map((p) => ({ value: p.id, label: p.name ?? 'Doctor' }))} /></Field>
      <Check checked={consent} onChange={setConsent}>The donor has signed that they agree to donate, to the tests on their blood, and to being told if a result needs care.</Check>
      <h3 className="border-t border-line pt-4 font-semibold">The bag</h3>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Bag number" required><input className={inputCls} value={f.donationNo} onChange={up('donationNo')} maxLength={40} /></Field>
        <Field label="Collected at" required><input type="datetime-local" className={inputCls} value={f.collectedAt} onChange={up('collectedAt')} /></Field>
        <Field label="Volume" group><Choose label="Volume" value={f.volumeMl} onChange={(volumeMl) => setF({ ...f, volumeMl })} options={[{ value: '350', label: '350 ml' }, { value: '450', label: '450 ml' }]} /></Field>
        <Field label="Bag"><Select value={f.bagType} onChange={(bagType) => setF({ ...f, bagType })} options={opts(BAGS)} /></Field>
        <Field label="Anticoagulant"><Select value={f.anticoagulant} onChange={(anticoagulant) => setF({ ...f, anticoagulant })} options={[{ value: 'CPDA-1', label: 'CPDA-1' }, { value: 'CPD-SAGM', label: 'CPD with SAGM' }, { value: 'OTHER', label: 'Another one' }]} /></Field>
        <Field label="Bag lot number" required><input className={inputCls} value={f.bagLot} onChange={up('bagLot')} maxLength={60} /></Field>
      </div>
      <Field label="Kind of donation" group><Choose label="Kind of donation" value={f.donorKind} onChange={(donorKind) => setF({ ...f, donorKind })} options={[{ value: 'VOLUNTARY', label: 'Voluntary' }, { value: 'REPLACEMENT', label: 'For a relative' }]} /></Field>
      {f.donorKind === 'REPLACEMENT' && <Field label="Which patient it replaces blood for" required><input className={inputCls} value={f.replacementFor} onChange={up('replacementFor')} maxLength={120} /></Field>}
    </FormModal>
  )
}

// ── after the donation: components and infection tests ──
interface Donation { id: string; donationNo: string; collectedAt: string; volumeMl: number; anticoagulant: string; status: string; testsDone: number; donor: { id: string; donorNo: string; fullName: string; abo: string | null; rh: string | null }; units: { id: string; component: string; status: string }[]; tests: { id: string; test: string; result: string; enteredAt: string }[] | null }
const RESULT = [{ value: 'NON_REACTIVE', label: 'Non-reactive' }, { value: 'REACTIVE', label: 'Reactive' }, { value: 'INDETERMINATE', label: 'Not clear' }]

export function Donations() {
  const { can } = useAuth(), setup = useSetup(), lists = setup.data?.lists, [open, setOpen] = useState('1'), [act, setAct] = useState<{ what: 'split' | 'test'; d: Donation } | null>(null)
  const q = usePaged<Donation>(['blood', 'donations'], '/blood/donations', { open })
  return (
    <div>
      <Toolbar><div className="w-52"><Select ariaLabel="Which donations" value={open} onChange={setOpen} options={[{ value: '1', label: 'Work to do' }, { value: '', label: 'All, newest first' }]} /></div></Toolbar>
      <Load q={q} what="The donations">{({ rows }) => (
        <Table label="Donations" minWidth={740} head={['Donation', 'Donor', 'Components', 'Infection tests', { label: '', sr: 'Actions' }]} empty={!rows.length && <Empty>{open ? 'Every donation has its components and tests.' : 'No donations yet.'}</Empty>}>
          {rows.map((d) => <tr key={d.id}><td className="font-semibold">{d.donationNo}<span className="block text-xs font-normal text-muted">{fmtWhen(d.collectedAt)}, {d.volumeMl} ml</span></td><td>{d.donor.fullName}<span className="block text-xs text-muted">{d.donor.donorNo}</span></td><td>{d.units.length ? d.units.map((u) => lists?.components[u.component]).join(', ') : <span className="text-amber-800">Not entered</span>}</td><td><Pill className={DONATION_STATUS[d.status]![1]}>{DONATION_STATUS[d.status]![0]}</Pill>{d.status === 'COLLECTED' && <span className="mt-1 block text-xs text-muted">{d.testsDone} of 5 entered</span>}</td>
            <td className="text-right"><div className="flex justify-end gap-2">{!d.units.length && !['REACTIVE', 'HELD'].includes(d.status) && <Button size="sm" variant="ghost" onClick={() => setAct({ what: 'split', d })}>Enter components</Button>}{can('blood:results') && <Button size="sm" variant="ghost" onClick={() => setAct({ what: 'test', d })}>{d.status === 'COLLECTED' ? 'Enter tests' : 'Tests'}</Button>}</div></td></tr>)}
        </Table>
      )}</Load>
      {q.pager}
      {act?.what === 'split' && <Split d={act.d} onClose={() => setAct(null)} />}
      {act?.what === 'test' && <Tests d={act.d} onClose={() => setAct(null)} />}
    </div>
  )
}

function Split({ d, onClose }: { d: Donation; onClose: () => void }) {
  const setup = useSetup(), names = setup.data?.lists.components ?? {}
  const [g, setG] = useState({ abo: '', rh: '' }), [parts, setParts] = useState<Record<string, { volumeMl: string; expiresOn: string }>>({})
  const save = useSave({ path: `/blood/donations/${d.id}/components`, body: () => ({ ...g, components: Object.entries(parts).map(([component, p]) => ({ component, volumeMl: Number(p.volumeMl), expiresOn: p.expiresOn })) }), keys: ['blood'], said: 'Components are in quarantine', done: onClose })
  const chosen = Object.values(parts)
  return (
    <FormModal title={`Components of ${d.donationNo}`} size="lg" onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={!!g.abo && !!g.rh && chosen.length > 0 && chosen.every((p) => Number(p.volumeMl) >= 10 && p.expiresOn)} action="Put in quarantine">
      <GroupPick {...g} onAbo={(abo) => setG({ ...g, abo })} onRh={(rh) => setG({ ...g, rh })} />
      <fieldset className="space-y-2"><legend className="mb-1.5 font-semibold">What was made</legend>
        {Object.entries(names).map(([k, label]) => { const p = parts[k]; return (
          <div key={k} className="grid items-center gap-2 sm:grid-cols-[1fr_8rem_11rem]">
            <Check checked={!!p} onChange={(on) => { const next = { ...parts }; if (on) next[k] = { volumeMl: '', expiresOn: '' }; else delete next[k]; setParts(next) }}>{label}</Check>
            {p && <><input className={inputCls} inputMode="numeric" aria-label={`${label}, volume in ml`} placeholder="ml" value={p.volumeMl} onChange={(e) => setParts({ ...parts, [k]: { ...p, volumeMl: e.target.value.replace(/\D/g, '') } })} /><input type="date" className={inputCls} aria-label={`${label}, good until`} value={p.expiresOn} onChange={(e) => setParts({ ...parts, [k]: { ...p, expiresOn: e.target.value } })} /></>}
          </div>) })}
      </fieldset>
      <p className="text-muted">Volume in ml, then the last day the component may be used. A day beyond the longest allowed is refused.</p>
    </FormModal>
  )
}

interface LookBack { status: string; lookBack: { unitNo: string; component: string; issuedAt: string; patient: { id: string; fullName: string; patientNo: string } }[] }
function Tests({ d, onClose }: { d: Donation; onClose: () => void }) {
  const qc = useQueryClient(), setup = useSetup(), lists = setup.data?.lists
  const [r, setR] = useState<Record<string, string>>({}), [kit, setKit] = useState({ method: '', kitLot: '' }), [found, setFound] = useState<LookBack | null>(null)
  const save = useSave<void, LookBack>({ path: `/blood/donations/${d.id}/tests`, body: () => ({ tests: Object.entries(r).filter(([, v]) => v).map(([test, result]) => ({ test, result, ...filled(kit) })) }), keys: ['blood'], said: (x) => (x.status === 'CLEARED' ? 'All five tests are clear. Somebody else can release the bags' : 'Results saved'), done: (x) => { if (x.status === 'REACTIVE') { void qc.invalidateQueries({ queryKey: ['blood'] }); setFound(x) } else onClose() } })
  const before = (t: string) => d.tests?.filter((x) => x.test === t).at(-1), reactive = Object.values(r).includes('REACTIVE')
  if (found) return (
    <Modal title={`${d.donationNo} did not pass`} size="lg" onClose={onClose}>
      <div className="space-y-4 text-sm"><Notice tone="red">Everything made from this donation is discarded, and the donor may not donate again. Tell the donor in private and refer them for care.</Notice>
        {found.lookBack.length > 0 ? <div><h3 className="mb-2 font-semibold">Patients who received blood from this donor before</h3><ul className="space-y-2">{found.lookBack.map((x, i) => <li key={i} className="rounded-xl p-3 ring-1 ring-line"><Link to={`/patients/${x.patient.id}`} className="font-semibold text-brand-700 hover:underline">{x.patient.fullName}</Link> <span className="text-muted">{x.patient.patientNo}, {lists?.components[x.component]?.toLowerCase()} {x.unitNo}, {fmtDate(x.issuedAt)}</span></li>)}</ul></div> : <p className="text-muted">Nobody has received blood from this donor here.</p>}
        <div className="flex justify-end"><Button onClick={onClose}>Close</Button></div></div>
    </Modal>
  )
  return (
    <FormModal title={`Infection tests of ${d.donationNo}`} size="lg" onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={Object.values(r).some(Boolean)} action={reactive ? 'Save and discard the bags' : 'Save the results'} danger={reactive}>
      <p className="text-muted">Results are kept as entered and cannot be changed. A repeat is added after them.</p>
      {Object.entries(lists?.tests ?? {}).map(([k, label]) => { const b = before(k); return <Field key={k} label={label} group hint={b ? `Entered before: ${RESULT.find((x) => x.value === b.result)?.label.toLowerCase()}, ${fmtWhen(b.enteredAt)}` : undefined}><Choose label={label} value={r[k] ?? ''} onChange={(v) => setR({ ...r, [k]: r[k] === v ? '' : v })} options={RESULT} /></Field> })}
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Method"><input className={inputCls} value={kit.method} onChange={(e) => setKit({ ...kit, method: e.target.value })} placeholder="ELISA" maxLength={80} /></Field><Field label="Kit lot number"><input className={inputCls} value={kit.kitLot} onChange={(e) => setKit({ ...kit, kitLot: e.target.value })} maxLength={60} /></Field></div>
      {reactive && <Notice tone="red">Saving a reactive result discards every bag of this donation and stops the donor for good.</Notice>}
    </FormModal>
  )
}
