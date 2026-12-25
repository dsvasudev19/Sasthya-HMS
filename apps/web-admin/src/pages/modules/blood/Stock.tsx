import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../../auth'
import { useAsk } from '../../../components/Ask'
import { Kpi } from '../../../components/charts'
import Select from '../../../components/Select'
import { Empty, Load, Notice, Pill } from '../../../components/States'
import { Button, Fact, Field, inputCls, Modal, RowMenu, SearchBox, Table, Toolbar } from '../../../components/ui'
import { api } from '../../../lib/api'
import { useDebounced, usePaged } from '../../../lib/paged'
import { Check, fmtDate, fmtWhen, FormModal, opts, useSave } from '../kit'
import { DONATION_STATUS, Group, GroupPick, ISSUE_STATUS, UNIT_STATUS, useSetup, type Setup } from './shared'

interface Summary { stock: { component: string; groups: { group: string; free: number; reserved: number }[] }[]; onShelf: number; quarantine: number; expired: number; expiringSoon: number; openRequests: number; emergencies: number; withPatients: number; reactionsToReview: number; issuedThisMonth: { component: string; units: number }[] }
interface Unit { id: string; unitNo: string; component: string; abo: string; rh: string; volumeMl: number; collectedOn: string; expiresAt: string; status: string; expired: boolean; location: string | null; sourceCentre: string | null; testing: string; receivedByName: string | null; discardReason: string | null; keptFor: { id: string; requestNo: string; until: string; patient: { fullName: string } } | null }
const VIEWS = { SHELF: 'On the shelf', QUARANTINE: 'In quarantine', ISSUED: 'With patients', EXPIRED: 'Past the expiry date', GONE: 'Given or discarded' }

export default function Stock() {
  const { can } = useAuth(), setup = useSetup(), ask = useAsk()
  const [sp, setSp] = useSearchParams()
  const view = (Object.keys(VIEWS).includes(sp.get('view') ?? '') ? sp.get('view') : 'SHELF') as keyof typeof VIEWS, setView = (v: string) => setSp({ tab: 'stock', view: v }, { replace: true })
  const [f, setF] = useState({ component: '', q: '' })
  const [releasing, setReleasing] = useState<Unit | null>(null), [open, setOpen] = useState<string | null>(null)
  const sum = useQuery({ queryKey: ['blood', 'summary'], queryFn: () => api<Summary>('/blood/summary'), refetchInterval: 60_000 })
  const find = useDebounced(f.q.trim()), list = usePaged<Unit>(['blood', 'units'], '/blood/units', { status: view, component: f.component, q: find })
  const names = setup.data?.lists.components ?? {}
  const discard = (u: Unit) => ask({ title: `Discard bag ${u.unitNo}?`, body: 'It leaves the stock for good and goes into the discard register.', yes: 'Discard the bag', danger: true, input: { label: 'Why it is discarded', placeholder: 'Leaking, clots, past its date' }, run: async (reason) => { await api(`/blood/units/${u.id}/discard`, { method: 'POST', body: JSON.stringify({ reason }) }); void sum.refetch(); void list.refetch() } })
  return (
    <div className="space-y-5">
      <Load q={sum} what="The stock">{(s) => (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Bags on the shelf" value={s.onShelf} sub={s.expiringSoon ? `${s.expiringSoon} ${s.expiringSoon === 1 ? 'ends' : 'end'} within 3 days` : 'None ends within 3 days'} />
            <Kpi label="In quarantine" value={s.quarantine} sub="Waiting for a second person" onClick={() => setView('QUARANTINE')} />
            <Kpi label="Open requests" value={s.openRequests} sub={s.emergencies ? `${s.emergencies} emergency` : 'No emergency'} tone={s.emergencies ? 'alert' : 'plain'} onClick={() => setSp({ tab: 'requests' })} />
            <Kpi label="Past the expiry date" value={s.expired} sub={s.expired ? 'Take them out and discard them' : 'Nothing to take out'} tone={s.expired ? 'warn' : 'plain'} onClick={() => setView('EXPIRED')} />
          </div>
          <Table label="Bags ready by group" dense minWidth={620} head={['Ready to use', ...s.stock[0]!.groups.map((g) => ({ label: g.group.replace('-', '−'), right: true }))]}>
            {s.stock.map((c) => <tr key={c.component}><th scope="row" className="whitespace-nowrap px-3 py-2 text-left font-medium">{names[c.component] ?? c.component}</th>{c.groups.map((g) => <td key={g.group} className="text-right tabular-nums"><span className={clsx('font-semibold', g.free ? 'text-ink' : 'text-slate-500')}>{g.free}</span>{g.reserved > 0 && <span className="block text-xs text-muted">+{g.reserved} kept</span>}</td>)}</tr>)}
          </Table>
        </>
      )}</Load>
      <div>
        <Toolbar>
          <SearchBox value={f.q} onChange={(q) => setF({ ...f, q })} placeholder="Bag number" label="Search by bag number" />
          <div className="w-52"><Select ariaLabel="Which bags" value={view} onChange={setView} options={opts(VIEWS)} /></div>
          <div className="w-52"><Select ariaLabel="Component" value={f.component} onChange={(component) => setF({ ...f, component })} options={[{ value: '', label: 'All components' }, ...opts(names)]} /></div>
        </Toolbar>
        <Load q={list} what="The list of bags">{({ rows }) => (
          <Table label="Bags" minWidth={740} head={['Bag', 'Group', 'Component', 'Good until', 'State', { label: '', sr: 'Actions' }]} empty={!rows.length && <Empty>{find ? `No bag matches "${find}".` : view === 'EXPIRED' ? 'Nothing is past its date.' : view === 'QUARANTINE' ? 'No bag is waiting for release.' : 'No bags here.'}</Empty>}>
            {rows.map((u) => { const [label, tone] = UNIT_STATUS[u.status]!; return (
              <tr key={u.id}>
                <td><button className="font-semibold text-brand-700 underline-offset-2 hover:underline" onClick={() => setOpen(u.id)}>{u.unitNo}</button><span className="block text-xs text-muted">{u.sourceCentre ?? 'Collected here'}{u.location ? ` · ${u.location}` : ''}</span></td>
                <td><Group abo={u.abo} rh={u.rh} /></td><td>{names[u.component]}<span className="block text-xs text-muted">{u.volumeMl} ml</span></td>
                <td className={clsx('whitespace-nowrap', u.expired && 'font-semibold text-red-700')}>{fmtDate(u.expiresAt)}{u.expired && ' · expired'}</td>
                <td><Pill className={tone}>{label}</Pill>{u.keptFor && <span className="mt-1 block text-xs text-muted">{u.keptFor.patient.fullName}, until {fmtWhen(u.keptFor.until)}</span>}{u.status === 'QUARANTINE' && u.testing !== 'SUPPLIER' && <span className="mt-1 block text-xs text-muted">{DONATION_STATUS[u.testing]![0]}</span>}{u.discardReason && <span className="mt-1 block text-xs text-muted">{u.discardReason}</span>}</td>
                <td className="text-right"><div className="flex items-center justify-end gap-1">{u.status === 'QUARANTINE' && !u.expired && can('blood:release') && ['CLEARED', 'SUPPLIER'].includes(u.testing) && <Button size="sm" variant="ghost" onClick={() => setReleasing(u)}>Release</Button>}<RowMenu label={`Actions for bag ${u.unitNo}`} items={[{ label: 'Where it came from and went', onSelect: () => setOpen(u.id) }, can('blood:bank') && ['QUARANTINE', 'AVAILABLE', 'RESERVED'].includes(u.status) && { label: 'Discard the bag', danger: true, onSelect: () => void discard(u) }]} /></div></td>
              </tr>) })}
          </Table>
        )}</Load>
        {list.pager}
      </div>
      {releasing && <Release u={releasing} onClose={() => setReleasing(null)} />}
      {open && <Trace id={open} names={names} onClose={() => setOpen(null)} />}
    </div>
  )
}

/** The second person tests the bag themselves. The group on the label is not shown, so that nobody just copies it. */
function Release({ u, onClose }: { u: Unit; onClose: () => void }) {
  const [f, setF] = useState({ abo: '', rh: '', looksGood: false, location: u.location ?? '' })
  const save = useSave({ path: `/blood/units/${u.id}/release`, body: () => ({ ...f, location: f.location.trim() || undefined }), keys: ['blood'], said: `Bag ${u.unitNo} is ready for use`, done: onClose })
  return (
    <FormModal title={`Release bag ${u.unitNo}`} onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={!!f.abo && !!f.rh && f.looksGood} action="Release for use">
      <p className="text-muted">Group the bag again from its own segment and enter what you find, not what the label says.</p>
      <GroupPick abo={f.abo} rh={f.rh} onAbo={(abo) => setF({ ...f, abo })} onRh={(rh) => setF({ ...f, rh })} />
      <Check checked={f.looksGood} onChange={(looksGood) => setF({ ...f, looksGood })}>The bag is sealed, does not leak, and has no clots or change of colour.</Check>
      <Field label="Where it is kept"><input className={inputCls} value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Refrigerator 1, shelf B" maxLength={60} /></Field>
    </FormModal>
  )
}

export function Receive({ setup, onClose }: { setup: Setup; onClose: () => void }) {
  const [f, setF] = useState({ unitNo: '', component: 'RED_CELLS', abo: '', rh: '', volumeMl: '', collectedOn: '', expiresOn: '', sourceCentre: setup.centre?.motherCentre ?? '', sourceCertificate: '', location: '' })
  const save = useSave<boolean>({ path: '/blood/units', body: () => ({ ...f, volumeMl: Number(f.volumeMl), location: f.location.trim() || undefined }), keys: ['blood'], said: `Bag ${f.unitNo} is in quarantine until somebody else releases it`, done: onClose })
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  return (
    <FormModal title="Receive a bag from another blood centre" size="lg" onClose={onClose} onSubmit={() => save.mutate(true)} save={save} ready={f.unitNo.trim().length >= 3 && !!f.abo && !!f.rh && Number(f.volumeMl) >= 10 && !!f.collectedOn && !!f.expiresOn && f.sourceCentre.trim().length > 1 && f.sourceCertificate.trim().length > 1} action="Put in quarantine">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Bag number" required hint="Scan or type it as printed."><input className={inputCls} autoFocus value={f.unitNo} onChange={up('unitNo')} maxLength={40} /></Field>
        <Field label="Component"><Select value={f.component} onChange={(component) => setF({ ...f, component })} options={opts(setup.lists.components)} /></Field>
      </div>
      <GroupPick abo={f.abo} rh={f.rh} onAbo={(abo) => setF({ ...f, abo })} onRh={(rh) => setF({ ...f, rh })} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Volume, ml" required><input className={inputCls} inputMode="numeric" value={f.volumeMl} onChange={up('volumeMl')} /></Field>
        <Field label="Collected on" required><input type="date" className={inputCls} value={f.collectedOn} onChange={up('collectedOn')} /></Field>
        <Field label="Good until" required hint="From the label."><input type="date" className={inputCls} value={f.expiresOn} onChange={up('expiresOn')} /></Field>
        <Field label="Supplied by" required className="sm:col-span-2"><input className={inputCls} value={f.sourceCentre} onChange={up('sourceCentre')} maxLength={120} /></Field>
        <Field label="Test certificate no." required hint="Infection tests are clear."><input className={inputCls} value={f.sourceCertificate} onChange={up('sourceCertificate')} maxLength={80} /></Field>
      </div>
      <Field label="Where it is kept"><input className={inputCls} value={f.location} onChange={up('location')} placeholder="Quarantine shelf" maxLength={60} /></Field>
    </FormModal>
  )
}

interface Full extends Unit {
  sourceCertificate: string | null; releasedByName: string | null; releasedAt: string | null; receivedAt: string; discardedByName: string | null; discardedAt: string | null
  donation: { id: string; donationNo: string; collectedAt: string; status: string; donor: { id: string; donorNo: string; fullName: string; phone: string | null } | null; siblings: { id: string; component: string; status: string }[] } | null
  crossmatches: { id: string; result: string; testedAt: string; testedByName: string | null; request: { requestNo: string; patient: { fullName: string } } }[]
  issues: { id: string; status: string; issuedAt: string; issuedByName: string | null; takenBy: string; firstCheckByName: string | null; secondCheckByName: string | null; returnedByName: string | null; patient: { id: string; fullName: string; patientNo: string }; request: { id: string; requestNo: string } }[]
}
/** From the donor to the patient, or the other way round. */
export function Trace({ id, names, onClose }: { id: string; names: Record<string, string>; onClose: () => void }) {
  const [at, setAt] = useState(id)
  const q = useQuery({ queryKey: ['blood', 'unit', at], queryFn: () => api<Full>(`/blood/units/${at}`) })
  return (
    <Modal title={q.data ? `Bag ${q.data.unitNo}` : 'Bag'} size="lg" onClose={onClose}>
      <Load q={q} what="This bag">{(u) => (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center gap-3"><Group abo={u.abo} rh={u.rh} big /><div><p className="font-semibold">{names[u.component]}, {u.volumeMl} ml</p><p className="text-muted">Good until {fmtDate(u.expiresAt)}</p></div><Pill className={clsx('ml-auto', UNIT_STATUS[u.status]![1])}>{UNIT_STATUS[u.status]![0]}</Pill></div>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Fact label="Came from">{u.donation ? (u.donation.donor ? `${u.donation.donor.fullName} (${u.donation.donor.donorNo})` : 'A donor of this blood centre') : u.sourceCentre}</Fact>
            <Fact label="Collected">{fmtDate(u.collectedOn)}</Fact>
            <Fact label="Infection tests">{u.donation ? DONATION_STATUS[u.donation.status]![0] : `Certificate ${u.sourceCertificate}`}</Fact>
            <Fact label="Entered by">{u.receivedByName}</Fact><Fact label="Released by">{u.releasedByName ? `${u.releasedByName}, ${fmtWhen(u.releasedAt)}` : 'Not released'}</Fact>
            {u.discardReason && <Fact label="Discarded">{u.discardReason}, {fmtWhen(u.discardedAt)}{u.discardedByName ? ` by ${u.discardedByName}` : ''}</Fact>}
          </dl>
          {!!u.donation?.siblings.length && <div><h3 className="mb-2 font-semibold">From the same donation</h3><div className="flex flex-wrap gap-2">{u.donation.siblings.map((s) => <Button key={s.id} type="button" size="sm" variant="ghost" onClick={() => setAt(s.id)}>{names[s.component]}: {UNIT_STATUS[s.status]![0].toLowerCase()}</Button>)}</div></div>}
          <div><h3 className="mb-2 font-semibold">Where it went</h3>
            {u.issues.length === 0 ? <p className="text-muted">It has not left the blood bank.</p> : <ul className="space-y-2">{u.issues.map((x) => <li key={x.id} className="rounded-xl p-3 ring-1 ring-line"><div className="flex flex-wrap items-center gap-2"><Link to={`/patients/${x.patient.id}`} className="font-semibold text-brand-700 hover:underline">{x.patient.fullName}</Link><span className="text-muted">{x.patient.patientNo}</span><Pill className={clsx('ml-auto', ISSUE_STATUS[x.status]![1])}>{ISSUE_STATUS[x.status]![0]}</Pill></div><p className="mt-1 text-muted">Sent {fmtWhen(x.issuedAt)} by {x.issuedByName}, carried by {x.takenBy}.{x.secondCheckByName && ` Checked at the bedside by ${x.firstCheckByName} and ${x.secondCheckByName}.`}{x.returnedByName && ` Taken back by ${x.returnedByName}.`} <Link className="font-medium text-brand-700 hover:underline" to={`/blood/requests/${x.request.id}`}>Request {x.request.requestNo}</Link></p></li>)}</ul>}
          </div>
          {u.crossmatches.length > 0 && <div><h3 className="mb-2 font-semibold">Cross-matches</h3><ul className="space-y-1">{u.crossmatches.map((x) => <li key={x.id}><span className={x.result === 'COMPATIBLE' ? '' : 'font-semibold text-red-700'}>{x.result === 'COMPATIBLE' ? 'Matches' : 'Does not match'}</span> {x.request.patient.fullName}, {fmtWhen(x.testedAt)}, {x.testedByName}</li>)}</ul></div>}
          {u.expired && !['TRANSFUSED', 'DISCARDED'].includes(u.status) && <Notice tone="red">This bag is past its date.</Notice>}
        </div>
      )}</Load>
    </Modal>
  )
}
