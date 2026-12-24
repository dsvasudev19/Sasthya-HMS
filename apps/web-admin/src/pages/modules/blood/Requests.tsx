import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, Printer } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../../../auth'
import { useAsk } from '../../../components/Ask'
import Select from '../../../components/Select'
import { Empty, Load, Notice, Pill, Problem } from '../../../components/States'
import { Button, Fact, Field, inputCls, PageHeader, rowCls, Table, toast, Toolbar } from '../../../components/ui'
import { api, openFile } from '../../../lib/api'
import { ageText } from '../../../lib/format'
import { useMoney } from '../../../lib/money'
import { Choose, fmtDate, fmtWhen, FormModal, localNow, toIso, useSave } from '../kit'
import { chargeSaid, Group, GroupPick, groupOf, ISSUE_STATUS, REQUEST_STATUS, URGENCY, useSetup, useStaff, type Charge } from './shared'

interface Row { id: string; requestNo: string; component: string; quantity: number; urgency: string; indication: string; neededBy: string | null; status: string; createdAt: string; requestedByName: string | null; issued: number; kept: number; patient: { id: string; fullName: string; patientNo: string; bloodGroup: string | null } }

export default function Requests({ patientId }: { patientId?: string }) {
  const go = useNavigate(), setup = useSetup(), [status, setStatus] = useState('OPEN')
  const q = useQuery({ queryKey: ['blood', 'requests', status, patientId], queryFn: () => api<Row[]>(`/blood/requests?status=${status}${patientId ? `&patientId=${patientId}` : ''}`), refetchInterval: 30_000 })
  const names = setup.data?.lists.components ?? {}
  return (
    <div>
      {!patientId && <Toolbar><div className="w-44"><Select ariaLabel="Which requests" value={status} onChange={setStatus} options={[{ value: 'OPEN', label: 'Open' }, { value: 'DONE', label: 'All sent' }, { value: 'CANCELLED', label: 'Cancelled' }]} /></div></Toolbar>}
      <Load q={q} what="The requests">{(rows) => (
        <Table label="Requests for blood" minWidth={740} head={['Request', 'Patient', 'Asked for', 'How soon', { label: 'Sent', right: true }, 'State']} empty={!rows.length && <Empty>{patientId ? 'No blood has been asked for.' : status === 'OPEN' ? 'No request is waiting.' : 'Nothing here yet.'}</Empty>}>
          {rows.map((r) => (
            <tr key={r.id} className={rowCls} onClick={() => go(`/blood/requests/${r.id}`)}>
              <td><Link to={`/blood/requests/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-brand-700 hover:underline">{r.requestNo}</Link><span className="block text-xs text-muted">{fmtWhen(r.createdAt)}, {r.requestedByName}</span></td>
              <td><span className="font-medium">{r.patient.fullName}</span><span className="block text-xs text-muted">{r.patient.patientNo}</span></td>
              <td>{r.quantity} × {names[r.component]}<span className="block max-w-72 truncate text-xs text-muted">{r.indication}</span></td>
              <td><Pill className={URGENCY[r.urgency]![1]}>{URGENCY[r.urgency]![0]}</Pill>{r.neededBy && <span className="mt-1 block text-xs text-muted">by {fmtWhen(r.neededBy)}</span>}</td>
              <td className="whitespace-nowrap text-right tabular-nums">{r.issued} of {r.quantity}</td>
              <td><Pill className={REQUEST_STATUS[r.status]![1]}>{REQUEST_STATUS[r.status]![0]}</Pill>{r.kept > 0 && <span className="mt-1 block text-xs text-muted">{r.kept} cross-matched and kept</span>}</td>
            </tr>))}
        </Table>
      )}</Load>
    </div>
  )
}

interface Choice { id: string; unitNo: string; abo: string; rh: string; volumeMl: number; expiresAt: string; location: string | null; fits: 'YES' | 'DOCTOR'; mayIssue: boolean; code: string | null; why: string }
interface Detail extends Omit<Row, 'patient'> {
  consent: boolean; cancelReason: string | null; patient: { id: string; fullName: string; patientNo: string; gender: string | null; dateOfBirth: string | null; bloodGroup: string | null }
  group: { abo: string | null; rh: string | null; settled: boolean; warning: string | null; validUntil: string | null; antibodyScreen?: string; canCrossmatch: boolean; sampleNo: string | null }
  needsCrossmatch: boolean; choices: Choice[]
  overrides: { id: string; kind: string; reason: string; doctorName: string | null; createdAt: string }[]
  groupings: { id: string; sampleNo: string; sampleTakenAt: string; sampleTakenByName: string | null; abo: string; rh: string; antibodyScreen: string; testedAt: string; testedByName: string | null }[]
  crossmatches: { id: string; result: string; method: string; testedAt: string; testedByName: string | null; unit: { unitNo: string; abo: string; rh: string } }[]
  issues: { id: string; unitId: string; status: string; issuedAt: string; issuedByName: string | null; takenBy: string; crossmatchId: string | null; unit: { unitNo: string; abo: string; rh: string } }[]
}
const ALLOW: Record<string, { label: string; button: string; warn: string }> = {
  UNCROSSMATCHED: { label: 'Blood before the cross-match is done', button: 'Allow blood without a cross-match', warn: 'Only when waiting for the cross-match is the greater danger. The blood bank sends group O, or the patient’s own group once it is known, and still does the cross-match afterwards.' },
  RH_POSITIVE: { label: 'Rh-positive blood for an Rh-negative patient', button: 'Allow Rh-positive blood', warn: 'It can cause antibodies that harm a later pregnancy or transfusion. Only when no Rh-negative blood can be had in time.' },
  PLATELET_GROUP: { label: 'Platelets of another group', button: 'Allow platelets of another group', warn: 'They can work less well and carry a small risk of breaking down red cells.' },
}
const SCREEN: Record<string, string> = { NEGATIVE: 'No antibodies found', POSITIVE: 'Antibodies found', NOT_DONE: 'Not tested for antibodies' }

export function RequestPage() {
  const { id = '' } = useParams(), { can, me } = useAuth(), ask = useAsk(), qc = useQueryClient(), setup = useSetup()
  const [grouping, setGrouping] = useState(false), [matching, setMatching] = useState<{ unitId: string; unitNo: string; after?: boolean } | null>(null), [sending, setSending] = useState<Choice | null>(null)
  const q = useQuery({ queryKey: ['blood', 'request', id], queryFn: () => api<Detail>(`/blood/requests/${id}`), refetchInterval: 20_000 })
  const names = setup.data?.lists.components ?? {}, bank = can('blood:bank'), doctor = can('blood:request') && !!me?.user.roles.includes('DOCTOR')
  const [slip, setSlip] = useState<Error | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['blood'] })
  const allow = (kind: string) => ask({ title: ALLOW[kind]!.button, body: ALLOW[kind]!.warn, yes: 'Allow it, under my name', danger: true, input: { label: 'Your reason, for the record', min: 10, max: 500, long: true }, run: async (reason) => { await api(`/blood/requests/${id}/allow`, { method: 'POST', body: JSON.stringify({ kind, reason }) }); await refresh() } })
  return (
    <Load q={q} what="This request">{(r) => {
      const open = r.status === 'OPEN', left = r.quantity - r.issues.filter((x) => x.status !== 'RETURNED').length, ready = r.choices.find((c) => c.mayIssue)?.id, owed = r.needsCrossmatch && r.issues.some((x) => !x.crossmatchId && x.status !== 'RETURNED' && !r.crossmatches.some((m) => m.unit.unitNo === x.unit.unitNo)), missing = (k: string) => !r.overrides.some((o) => o.kind === k)
      return (
        <div className="space-y-5 pb-6">
          <PageHeader back={<Link className="hover:text-ink hover:underline" to="/blood?tab=requests">Blood bank requests</Link>} title={<>{r.requestNo} <Pill className={URGENCY[r.urgency]![1]}>{URGENCY[r.urgency]![0]}</Pill> <Pill className={REQUEST_STATUS[r.status]![1]}>{REQUEST_STATUS[r.status]![0]}</Pill></>} sub={`${r.quantity} × ${names[r.component] ?? ''} for ${r.patient.fullName}`}>
            {open && (bank || can('blood:request')) && <Button variant="ghost" onClick={() => void ask({ title: 'Cancel this request?', body: 'Bags kept for it go back on the shelf.', yes: 'Cancel the request', danger: true, input: { label: 'Why it is not needed any more' }, run: async (reason) => { await api(`/blood/requests/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }); await refresh() } })}>Cancel the request</Button>}
            {(open || owed) && bank && <Button variant={r.group.canCrossmatch || !r.needsCrossmatch || ready ? 'ghost' : 'primary'} onClick={() => setGrouping(true)}>Enter a group test</Button>}
          </PageHeader>
          <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
            <section className="rounded-2xl p-5 ring-1 ring-line">
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Fact label="Patient"><Link className="text-brand-700 hover:underline" to={`/patients/${r.patient.id}`}>{r.patient.fullName}</Link></Fact>
                <Fact label="Number, age">{[r.patient.patientNo, ageText({ dateOfBirth: r.patient.dateOfBirth })].filter(Boolean).join(', ')}</Fact>
                <Fact label="Asked by">{r.requestedByName}, {fmtWhen(r.createdAt)}</Fact>
                <Fact label="Why">{r.indication}</Fact>
                <Fact label="Needed by">{r.neededBy ? fmtWhen(r.neededBy) : 'As soon as possible'}</Fact>
                <Fact label="Consent">{r.consent ? 'Recorded' : <span className="text-amber-800">Not recorded, emergency</span>}</Fact>
              </dl>
              {r.cancelReason && <p className="mt-4 text-sm text-muted">Cancelled: {r.cancelReason}</p>}
              {r.overrides.map((o) => <div key={o.id} className="mt-4"><Notice title={`Allowed by ${o.doctorName ?? 'a doctor'}: ${ALLOW[o.kind]!.label.toLowerCase()}`}>{o.reason}</Notice></div>)}
              {open && doctor && <div className="mt-4 flex flex-wrap gap-2 empty:hidden">{r.needsCrossmatch && missing('UNCROSSMATCHED') && <Button size="sm" variant="ghost" onClick={() => void allow('UNCROSSMATCHED')}>{ALLOW.UNCROSSMATCHED!.button}</Button>}{r.needsCrossmatch && missing('RH_POSITIVE') && r.group.rh === 'NEG' && <Button size="sm" variant="ghost" onClick={() => void allow('RH_POSITIVE')}>{ALLOW.RH_POSITIVE!.button}</Button>}{r.component === 'PLATELETS' && missing('PLATELET_GROUP') && <Button size="sm" variant="ghost" onClick={() => void allow('PLATELET_GROUP')}>{ALLOW.PLATELET_GROUP!.button}</Button>}</div>}
            </section>
            <section className={clsx('rounded-2xl p-5 ring-1', r.group.settled ? 'ring-line' : 'bg-amber-50 ring-amber-200')} aria-label="The patient's blood group">
              <p className="text-xs text-muted">The patient’s group</p>
              <div className="my-2">{r.group.settled ? <Group abo={r.group.abo} rh={r.group.rh} big /> : <p className="text-lg font-semibold">Not settled</p>}</div>
              {r.group.antibodyScreen && r.group.settled && <p className={clsx('text-sm', r.group.antibodyScreen === 'POSITIVE' ? 'font-semibold text-red-700' : 'text-muted')}>{SCREEN[r.group.antibodyScreen]}</p>}
              {r.group.warning && <p className="mt-2 flex gap-2 text-sm text-amber-900"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{r.group.warning}</p>}
              {r.group.canCrossmatch && <p className="mt-2 text-xs text-muted">Sample {r.group.sampleNo} can be used until {fmtWhen(r.group.validUntil)}.</p>}
            </section>
          </div>

          {open && (
            <section>
              <h2 className="mb-1 text-lg font-semibold">Bags that could go</h2>
              <p className="mb-3 text-sm text-muted">{left} still to send. Bags whose group does not suit this patient are left out. The one to use first is on top.</p>
              <Table label="Bags that could go" minWidth={740} head={['Bag', 'Group', 'Good until', 'For this patient', { label: '', sr: 'Actions' }]} empty={!r.choices.length && <Empty>No bag on the shelf suits this patient{r.group.settled ? '' : ' until the group is settled. In an emergency a doctor can allow group O'}.</Empty>}>
                {r.choices.map((c) => (
                  <tr key={c.id}>
                    <td className="font-semibold">{c.unitNo}<span className="block text-xs font-normal text-muted">{c.volumeMl} ml{c.location ? `, ${c.location}` : ''}</span></td><td><Group abo={c.abo} rh={c.rh} /></td><td className="whitespace-nowrap">{fmtDate(c.expiresAt)}</td>
                    <td className={clsx('max-w-80', c.code === 'INCOMPATIBLE' && 'font-semibold text-red-700')}>{c.why}</td>
                    <td className="text-right">{bank && <div className="flex justify-end gap-2">{r.needsCrossmatch && r.group.canCrossmatch && !r.crossmatches.some((x) => x.unit.unitNo === c.unitNo) && <Button size="sm" variant="ghost" onClick={() => setMatching({ unitId: c.id, unitNo: c.unitNo })}>Cross-match</Button>}{c.mayIssue && <Button size="sm" variant={c.id === ready ? 'primary' : 'ghost'} onClick={() => setSending(c)}>Send</Button>}</div>}</td>
                  </tr>))}
              </Table>
            </section>
          )}

          {r.issues.length > 0 && (
            <section>
              <h2 className="mb-3 text-lg font-semibold">Sent to the patient</h2>
              <Problem error={slip} />
              <Table label="Bags sent" minWidth={740} head={['Bag', 'Group', 'Sent', 'State', { label: '', sr: 'Actions' }]}>
                {r.issues.map((x) => { const late = r.needsCrossmatch && !x.crossmatchId && !r.crossmatches.some((m) => m.unit.unitNo === x.unit.unitNo) && x.status !== 'RETURNED'; return (
                  <tr key={x.id}><td className="font-semibold">{x.unit.unitNo}</td><td><Group abo={x.unit.abo} rh={x.unit.rh} /></td><td>{fmtWhen(x.issuedAt)}<span className="block text-xs text-muted">{x.issuedByName}, carried by {x.takenBy}</span></td>
                    <td><Pill className={ISSUE_STATUS[x.status]![1]}>{ISSUE_STATUS[x.status]![0]}</Pill>{late && <span className="mt-1 block text-xs font-medium text-amber-800">Went out before the cross-match</span>}</td>
                    <td className="text-right"><div className="flex justify-end gap-2">{bank && late && r.group.canCrossmatch && <Button size="sm" variant="ghost" onClick={() => setMatching({ unitId: x.unitId, unitNo: x.unit.unitNo, after: true })}>Cross-match now</Button>}<Button size="sm" variant="ghost" onClick={() => { setSlip(null); openFile(`/blood/issues/${x.id}/slip.pdf`).catch(setSlip) }}><Printer size={14} /> Label</Button></div></td></tr>) })}
              </Table>
            </section>
          )}
          {(r.groupings.length > 0 || r.crossmatches.length > 0) && (
            <section className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl p-5 ring-1 ring-line"><h2 className="mb-3 font-semibold">Group tests</h2>{r.groupings.length === 0 ? <p className="text-sm text-muted">None for this request.</p> : <ul className="space-y-3 text-sm">{r.groupings.map((g) => <li key={g.id}><span className="font-semibold">{groupOf(g.abo, g.rh)}</span> on sample {g.sampleNo}. {SCREEN[g.antibodyScreen]}.<span className="block text-xs text-muted">Taken {fmtWhen(g.sampleTakenAt)} by {g.sampleTakenByName}, tested {fmtWhen(g.testedAt)} by {g.testedByName}</span></li>)}</ul>}</div>
              <div className="rounded-2xl p-5 ring-1 ring-line"><h2 className="mb-3 font-semibold">Cross-matches</h2>{r.crossmatches.length === 0 ? <p className="text-sm text-muted">None yet.</p> : <ul className="space-y-3 text-sm">{r.crossmatches.map((x) => <li key={x.id}><span className={clsx('font-semibold', x.result !== 'COMPATIBLE' && 'text-red-700')}>{x.result === 'COMPATIBLE' ? 'Matches' : 'Does not match'}</span>, bag {x.unit.unitNo} ({groupOf(x.unit.abo, x.unit.rh)})<span className="block text-xs text-muted">{x.method === 'AHG' ? 'Antiglobulin method' : 'Immediate spin'}, {fmtWhen(x.testedAt)}, {x.testedByName}</span></li>)}</ul>}</div>
            </section>
          )}
          {grouping && <GroupTest id={id} patient={r.patient.fullName} onClose={() => setGrouping(false)} />}
          {matching && <CrossMatch id={id} m={matching} patient={r.patient.fullName} onClose={() => setMatching(null)} />}
          {sending && <SendBag id={id} c={sending} r={r} onClose={() => setSending(null)} />}
        </div>
      )
    }}</Load>
  )
}

function GroupTest({ id, patient, onClose }: { id: string; patient: string; onClose: () => void }) {
  const people = useStaff()
  const [f, setF] = useState({ sampleNo: '', sampleTakenAt: localNow(), sampleTakenBy: '', abo: '', rh: '', antibodyScreen: '' })
  const save = useSave<void, { settled: boolean; warning: string | null }>({ path: `/blood/requests/${id}/grouping`, body: () => ({ ...f, sampleTakenAt: toIso(f.sampleTakenAt) }), keys: ['blood'], said: (r) => (r.settled ? 'Group saved' : 'Saved. The group is not settled yet: read the note on the page'), done: onClose })
  return (
    <FormModal title={`Group test for ${patient}`} size="lg" onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={f.sampleNo.trim().length >= 3 && !!f.sampleTakenAt && !!f.sampleTakenBy && !!f.abo && !!f.rh && !!f.antibodyScreen} action="Save the group">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Sample number" required hint="From the tube."><input className={inputCls} autoFocus value={f.sampleNo} onChange={(e) => setF({ ...f, sampleNo: e.target.value })} maxLength={40} /></Field>
        <Field label="Taken at" required><input type="datetime-local" className={inputCls} value={f.sampleTakenAt} onChange={(e) => setF({ ...f, sampleTakenAt: e.target.value })} /></Field>
        <Field label="Taken by" required><Select value={f.sampleTakenBy} onChange={(sampleTakenBy) => setF({ ...f, sampleTakenBy })} placeholder="Choose" options={(people.data ?? []).map((p) => ({ value: p.id, label: p.name ?? 'Staff' }))} /></Field>
      </div>
      <GroupPick abo={f.abo} rh={f.rh} onAbo={(abo) => setF({ ...f, abo })} onRh={(rh) => setF({ ...f, rh })} />
      <Field label="Antibody screen" group required><Choose label="Antibody screen" value={f.antibodyScreen} onChange={(antibodyScreen) => setF({ ...f, antibodyScreen })} options={[{ value: 'NEGATIVE', label: 'Negative' }, { value: 'POSITIVE', label: 'Positive' }, { value: 'NOT_DONE', label: 'Not done' }]} /></Field>
    </FormModal>
  )
}

function CrossMatch({ id, m, patient, onClose }: { id: string; m: { unitId: string; unitNo: string; after?: boolean }; patient: string; onClose: () => void }) {
  const [f, setF] = useState({ method: 'AHG', result: '' })
  const [stop, setStop] = useState<string | null>(null)
  const save = useSave<void, { stop: string | null }>({ path: `/blood/requests/${id}/crossmatch`, body: () => ({ unitId: m.unitId, ...f }), keys: ['blood', 'inbox'], done: (r) => { if (r.stop) setStop(r.stop); else { toast(f.result === 'COMPATIBLE' ? (m.after ? 'Cross-match saved: it matches' : `Bag ${m.unitNo} is kept for ${patient}`) : `Bag ${m.unitNo} does not match and will not be sent`); onClose() } } })
  return (
    <FormModal title={`Cross-match bag ${m.unitNo} with ${patient}`} dirty={!stop} onClose={onClose} onSubmit={() => (stop ? onClose() : save.mutate())} save={save} ready={!!stop || !!f.result} action={stop ? 'I have told the ward' : 'Save the result'} danger={!!stop}>
      {stop ? <Notice tone="red" title="This blood is already with the patient">{stop}</Notice> : <>
        <Field label="Method" group><Choose label="Method" value={f.method} onChange={(method) => setF({ ...f, method })} options={[{ value: 'AHG', label: 'Antiglobulin (AHG)' }, { value: 'IMMEDIATE_SPIN', label: 'Immediate spin' }]} /></Field>
        <Field label="Result" group required><Choose label="Result" value={f.result} onChange={(result) => setF({ ...f, result })} options={[{ value: 'COMPATIBLE', label: 'Matches' }, { value: 'INCOMPATIBLE', label: 'Does not match' }]} /></Field>
      </>}
    </FormModal>
  )
}

function SendBag({ id, c, r, onClose }: { id: string; c: Choice; r: Detail; onClose: () => void }) {
  const qc = useQueryClient(), [takenBy, setTakenBy] = useState('')
  const send = useMoney<{ unitNo: string; charge: Charge | null }>({ scope: `blood-issue:${id}:${c.id}`, label: `Bag ${c.unitNo}`, path: `/blood/requests/${id}/issue`, body: () => ({ unitId: c.id, takenBy: takenBy.trim() }), onSuccess: (x) => { for (const k of ['blood', 'ipd', 'invoices', 'care-charges']) void qc.invalidateQueries({ queryKey: [k] }); toast(`Bag ${x.unitNo} sent.${chargeSaid(x.charge)}`); onClose() } })
  return (
    <FormModal title={`Send bag ${c.unitNo}`} onClose={onClose} onSubmit={() => (send.unsure ? send.retry() : send.send())} save={send} ready={send.unsure || takenBy.trim().length > 1} action={send.unsure ? 'Send it again' : 'Send the bag'}>
      <div className="grid grid-cols-2 gap-3 rounded-xl bg-surface p-4"><div><p className="mb-1.5 text-xs text-muted">Bag</p><Group abo={c.abo} rh={c.rh} big /></div><div><p className="mb-1.5 text-xs text-muted">{r.patient.fullName}</p>{r.group.settled ? <Group abo={r.group.abo} rh={r.group.rh} big /> : <p className="font-semibold">Group not settled</p>}</div></div>
      <p className={clsx(!c.why.startsWith('Cross-matched') && 'font-medium text-amber-900')}>{c.why}</p>
      <Field label="Who carries it" required><input className={inputCls} autoFocus value={takenBy} onChange={(e) => setTakenBy(e.target.value)} placeholder="Name of the nurse or attendant" maxLength={80} /></Field>
      {send.unsure && <Notice>No answer came back. Send it again: it will not go out or be charged twice.</Notice>}
    </FormModal>
  )
}

