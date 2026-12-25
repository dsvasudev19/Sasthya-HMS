import { ConfirmModal, Empty, Field, Load, PageHeader, Problem, Table, Tabs, toast, useAct } from '@hms/ui-web'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import Select from '../components/Select'
import { Button, inputCls, Modal } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, fmtTime, rupees } from '../lib/format'
import { methodLabel } from '../lib/money'
import { countAttention } from '../offline/engine'

type Item = { medicineId: string; qty: number; pricePaise: number }
interface Record_ {
  id: string; kind: 'ARRIVAL' | 'VITALS' | 'SALE'; localNo: string; capturedAt: string; receivedAt: string; status: 'DONE' | 'LOOK' | 'HELD' | 'DISMISSED'; reason: string | null; message: string | null; by: string | null; settledByName: string | null; settledAt: string | null; settledNote: string | null
  payload: { patient?: { fullName: string; phone?: string; ageYears?: number }; customerName?: string; customerPhone?: string; prescriber?: string; doctorId?: string | null; reason?: string; vitals?: Record<string, number>; items?: Item[]; payment?: { method: string; amountPaise: number }; payments?: { method: string; amountPaise: number }[] }
  detail: { patients?: { id: string; fullName: string; patientNo: string; phone: string | null }[]; appointmentId?: string; feePaise?: number; changed?: { name: string; then: { pricePaise: number; gstPercent: number }; now: { pricePaise: number; gstPercent: number } }[]; countedOn?: string; saved?: Record<string, number> } | null
  computer: { code: string; label: string }; patient: { id: string; fullName: string; patientNo: string } | null; appointment: { id: string; tokenNo: number | null } | null; invoice: { id: string; invoiceNo: string; totalPaise: number; paidPaise: number } | null
}
const KIND = { ARRIVAL: 'Arrival', VITALS: 'Vitals', SALE: 'Medicine sale' }, NAME: Record<string, string> = { bpSystolic: 'BP upper', bpDiastolic: 'BP lower', pulse: 'pulse', tempC: '°C', spo2: 'SpO₂', weightKg: 'kg', heightCm: 'cm' }
const readings = (v: Record<string, number> = {}) => Object.entries(v).filter(([k]) => NAME[k]).map(([k, x]) => `${NAME[k]} ${x}`).join(', ')
const paidOf = (r: Record_) => [r.payload.payment, ...(r.payload.payments ?? [])].filter((p) => !!p)

/** What was entered in internet cuts, with the real numbers, and first of all what could not go in by itself. */
export default function OfflineRecords() {
  const [params, setParams] = useSearchParams(), show = params.get('show') === 'all' ? 'all' : 'open', { can, branchId } = useAuth(), [open, setOpen] = useState<Record_ | null>(null), qc = useQueryClient()
  const q = useQuery({ queryKey: ['offline-entries', show, branchId], queryFn: () => api<{ waiting: number; entries: Record_[] }>(`/offline/entries?show=${show}`) })
  const done = async () => { setOpen(null); await qc.invalidateQueries({ queryKey: ['offline-entries'] }); await countAttention() }
  return (
    <>
      <PageHeader title="Records from internet cuts" sub={can('offline:settle') ? 'What was entered without a connection. Those that did not fit wait here until somebody decides.' : 'What you entered without a connection. Those that did not fit wait here until somebody decides.'} />
      <div className="mb-4"><Tabs value={show} onChange={(k) => setParams(k === 'all' ? { show: 'all' } : {})} tabs={[{ key: 'open', label: 'Needs a decision', count: q.data?.waiting, alert: !!q.data?.waiting }, { key: 'all', label: 'All' }]} /></div>
      {!q.data ? <Load q={q} what="The records" /> : (
        <Table label="Records from internet cuts" minWidth={860} head={['Provisional number', 'What', 'Who', 'When', { label: 'Paid', right: true }, 'What became of it', { label: '', sr: 'Decide' }]} empty={q.data.entries.length ? undefined : <Empty>{show === 'open' ? 'Nothing needs a decision.' : 'Nothing has been entered in an internet cut yet.'}</Empty>}>
          {q.data.entries.map((r) => { const money = paidOf(r).reduce((n, p) => n + p.amountPaise, 0); return (
            <tr key={r.id}><td><b className="whitespace-nowrap">{r.localNo}</b><span className="block text-xs text-muted">{r.computer.label}{r.by ? `, ${r.by}` : ''}</span></td><td>{KIND[r.kind]}</td><td>{r.patient ? <Link className="font-semibold text-brand-700 underline-offset-2 hover:underline" to={`/patients/${r.patient.id}`}>{r.patient.fullName}</Link> : r.payload.patient?.fullName ?? r.payload.customerName ?? (r.kind === 'SALE' ? 'Walk-in customer' : 'Not known yet')}</td>
              <td className="whitespace-nowrap">{fmtDate(r.capturedAt)}, {fmtTime(r.capturedAt)}</td><td className="text-right tabular-nums">{money ? rupees(money) : ''}</td>
              <td className="min-w-64">{r.status === 'HELD' || r.status === 'LOOK' ? <span className="text-amber-800">{r.message}</span> : r.status === 'DISMISSED' ? `Set aside by ${r.settledByName ?? 'somebody'}: ${r.settledNote}` : [r.appointment?.tokenNo && r.kind !== 'SALE' ? `Token ${r.appointment.tokenNo}` : '', r.kind !== 'VITALS' ? r.invoice?.invoiceNo : 'Saved', r.detail?.countedOn ? `Counted on ${fmtDate(r.detail.countedOn)}, because the day was closed` : ''].filter(Boolean).join(' · ')}</td>
              <td className="text-right">{(r.status === 'HELD' || r.status === 'LOOK') && <Button size="sm" onClick={() => setOpen(r)}>Decide<span className="sr-only"> about {r.localNo}</span></Button>}</td></tr>) })}
        </Table>)}
      {q.data && q.data.entries.length >= 200 && <p className="mt-2 text-xs text-muted">The newest 200 are shown. An older one is found by its number, in the search at the top.</p>}
      {open && <Decide r={open} onClose={() => setOpen(null)} onDone={done} />}
    </>
  )
}

function Decide({ r: first, onClose, onDone }: { r: Record_; onClose: () => void; onDone: () => Promise<void> }) {
  const { can } = useAuth(), settle = can('offline:settle'), [r, setR] = useState(first), act = useAct(), [aside, setAside] = useState(false), [text, setText] = useState(''), [doctor, setDoctor] = useState('')
  const doctors = useQuery({ queryKey: ['doctors'], queryFn: () => api<{ id: string; name: string | null; fullName?: string }[]>('/doctors'), enabled: r.reason === 'DOCTOR_GONE' })
  useEffect(() => setText(''), [r.reason])
  // One answer can bring up the next question: then the dialog stays and asks it.
  const send = (body: object) => act.run(async () => { const x = await api<Record_>(`/offline/entries/${r.id}/settle`, { method: 'POST', body: JSON.stringify(body) }); if (x.status === 'HELD') setR({ ...r, ...x }); else { toast(x.status === 'DISMISSED' ? 'Set aside' : `${r.localNo} is settled`); await onDone() } })
  const go = (choices: object = {}) => void send({ do: 'APPLY', choices }), b = (label: string, c?: object, quiet?: boolean) => <Button key={label} disabled={act.busy} variant={quiet ? 'ghost' : 'primary'} onClick={() => go(c)}>{label}</Button>
  const right = (x: ReactNode) => (settle ? x : <p>This is about money or stock. Somebody who settles these records has to decide.</p>)
  const p = r.payload, money = paidOf(r)
  const answers: Record<string, ReactNode> = {
    POSSIBLE_DUPLICATE: <><ul className="space-y-2">{r.detail?.patients?.map((x) => <li key={x.id} className="flex flex-wrap items-center gap-3 rounded-xl p-3 ring-1 ring-line"><span className="min-w-0 flex-1"><b>{x.fullName}</b><span className="block text-xs text-muted">{x.patientNo}{x.phone ? `, ${x.phone}` : ''}</span></span>{b('Same person', { patientId: x.id })}</li>)}</ul>{b('None of these: make a new record', { notDuplicate: true }, true)}</>,
    HAS_VISIT: <>{b('It is the same visit', { appointmentId: r.detail?.appointmentId })}{b('It is a second visit', { another: true }, true)}</>,
    FEE_CHANGED: right(<><p>{(r.detail?.feePaise ?? 0) < (money[0]?.amountPaise ?? 0) ? `What was paid over ${rupees(r.detail?.feePaise ?? 0)} is kept as the patient's deposit.` : 'What is missing stays due on the bill.'}</p>{b('Record what was paid', { asCharged: true })}</>),
    PRICE_CHANGED: right(<><ul className="space-y-1">{r.detail?.changed?.map((c) => <li key={c.name}>{c.name}: sold at {rupees(c.then.pricePaise)} with {c.then.gstPercent}% GST, now {rupees(c.now.pricePaise)} with {c.now.gstPercent}%</li>)}</ul>{b('Bill it as it was sold', { asCharged: true })}</>),
    SHIFT_CLOSED: right(<>{b('The cash was counted when that shift was closed', { drawer: 'NONE' })}{b('The cash is in the drawer that is open now', { drawer: 'OPEN' }, true)}</>),
    SAFETY_ALERTS: <><Field label="The medicine has already been handed over. What was done?" hint="At least ten letters. It stays with the sale."><textarea className={`${inputCls} min-h-20`} value={text} maxLength={500} onChange={(e) => setText(e.target.value)} placeholder="Patient phoned, …" /></Field><Button disabled={act.busy || text.trim().length < 10} onClick={() => go({ safetyReason: text.trim() })}>Record the sale</Button></>,
    NEWER_READINGS: <><p>Saved now: {readings(r.detail?.saved)}</p>{b('Put these in their place', { replaceNewer: true })}</>,
    TOO_OLD: b('Save them with the time they were taken', { late: true }),
    DOCTOR_GONE: <><Field label="Who should see the patient?" group><Select ariaLabel="Who should see the patient?" value={doctor} onChange={setDoctor} placeholder="Choose" options={[{ value: 'any', label: 'Any available doctor' }, ...(doctors.data ?? []).map((d) => ({ value: d.id, label: d.name ?? d.fullName ?? 'Doctor' }))]} /></Field><Button disabled={act.busy || !doctor} onClick={() => go({ doctorId: doctor === 'any' ? null : doctor })}>Go on</Button></>,
    SHORTAGE: right(<><p>Count the shelf. If the stock is wrong, correct it under Pharmacy, Stock.</p><Button disabled={act.busy} onClick={() => void send({ do: 'SEEN' })}>I have looked at it</Button></>),
  }
  const again = b(['PERSON_GONE', 'PERSON_AWAY', 'COMPUTER_ENDED'].includes(r.reason ?? '') ? 'It is right: let it go in' : 'Try again')
  return (
    <Modal title={`${KIND[r.kind]} ${r.localNo}`} onClose={onClose} size="lg">
      <div className="space-y-4 text-sm">
        <p className="rounded-xl bg-amber-50 p-3 font-medium text-amber-900 ring-1 ring-amber-200">{r.message}</p>
        <div className="space-y-1 rounded-xl p-3 ring-1 ring-line">
          <p className="text-xs text-muted">Entered by {r.by ?? 'somebody'} on {fmtDate(r.capturedAt)} at {fmtTime(r.capturedAt)}, on {r.computer.label}</p>
          <p><b>{r.patient?.fullName ?? p.patient?.fullName ?? p.customerName ?? ''}</b> {[p.patient?.phone ?? p.customerPhone, p.patient?.ageYears !== undefined ? `${p.patient.ageYears} years` : '', p.reason, p.prescriber ? `prescribed by ${p.prescriber}` : ''].filter(Boolean).join(', ')}</p>
          {p.vitals && <p>{readings(p.vitals)}</p>}
          {p.items && <p>{p.items.reduce((n, i) => n + i.qty, 0)} units of {p.items.length} {p.items.length === 1 ? 'medicine' : 'medicines'}, {rupees(p.items.reduce((n, i) => n + i.qty * i.pricePaise, 0))}</p>}
          {money.map((m, i) => <p key={i}>Paid {rupees(m.amountPaise)}, {methodLabel(m.method).toLowerCase()}</p>)}
        </div>
        <div className="space-y-3 [&>button]:mr-2">{answers[r.reason ?? ''] ?? again}</div>
        <Problem error={act.error} />
        {settle && r.status === 'HELD' && <div className="border-t border-line pt-4"><Button size="sm" variant="quiet" onClick={() => setAside(true)}>Make nothing of it</Button></div>}
        {aside && <ConfirmModal title={`Set ${r.localNo} aside?`} action="Set aside" danger reason={{ label: 'Why is nothing made of it?', min: 10, long: true }} onClose={() => setAside(false)} onConfirm={async (note) => { await api(`/offline/entries/${r.id}/settle`, { method: 'POST', body: JSON.stringify({ do: 'DISMISS', note }) }); toast('Set aside'); await onDone() }}><p>No visit, sale or payment is made from it. What was entered stays in the list with your reason.{money.length ? ` ${rupees(money.reduce((n, m) => n + m.amountPaise, 0))} was taken for it: say what happened to the money.` : ''}</p></ConfirmModal>}
      </div>
    </Modal>
  )
}
