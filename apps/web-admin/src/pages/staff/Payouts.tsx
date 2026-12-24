import { Empty, Load, Notice, numCls, Panel, Pill, Problem, Table, toast, Toolbar } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileDown, Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import { Hold, MoneyNotice } from '../../components/Money'
import Select from '../../components/Select'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { onlyAmount, useMoney } from '../../lib/money'
import { fieldError, restOf } from '../../lib/unsaved'
import { iso } from './shared'

interface Doctor { doctorId: string; doctor: string | null; grossPaise: number; sharePaise: number; /** What earlier months below zero take off. */ broughtPaise: number; payablePaise: number; carryPaise: number; lines: { source: string; bills: number; netPaise: number; percent: number; sharePaise: number }[]; payout: { id: string; status: string; sharePaise: number; paidAt: string | null; reference: string | null } | null }
interface Statement { period: string; doctors: Doctor[] }
interface Share { id: string; doctorId: string; doctor: string | null; source: string; percent: number; effectiveFrom: string }
const SOURCE: Record<string, string> = { CONSULTATION: 'Consultations', IPD: 'Inpatient stays' }
const monthName = (p: string) => new Date(`${p}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })

/** The money leaves outside the app; this records that it did, with the bank's or cheque's reference. */
function PayDoctor({ p, onClose }: { p: { id: string; doctor: string; sharePaise: number }; onClose: () => void }) {
  const qc = useQueryClient()
  const [reference, setReference] = useState('')
  const pay = useMoney({ scope: `payout:${p.id}`, label: `Payout to ${p.doctor}`, path: `/payouts/${p.id}/pay`, body: () => ({ reference: reference.trim() }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['payouts'] }); toast(`${rupees(p.sharePaise)} to ${p.doctor} marked as paid`); onClose() } })
  return (
    <Modal title={`Mark ${p.doctor} as paid`} onClose={onClose}>
      <Hold m={pay} className="space-y-4 text-sm">
        <p>Pay <b>{rupees(p.sharePaise)}</b> from your bank or by cheque, then note the reference here. Swasthya does not send the money.</p>
        <Field label="UTR or cheque number"><input className={inputCls} maxLength={80} autoFocus value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
        <Button className="w-full" disabled={reference.trim().length < 2 || pay.isPending} onClick={() => pay.send()}>{pay.isPending ? 'Saving…' : 'Mark as paid'}</Button>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={pay} /></div>
    </Modal>
  )
}

function SetShare({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const doctors = useQuery({ queryKey: ['doctors'], queryFn: () => api<{ id: string; name: string | null }[]>('/doctors') })
  const [f, setF] = useState({ doctorId: '', source: 'CONSULTATION', percent: '', effectiveFrom: `${iso(new Date()).slice(0, 8)}01` })
  const save = useMutation({ mutationFn: () => api('/payouts/shares', { method: 'PUT', body: JSON.stringify({ ...f, percent: Number(f.percent) }) }), onSuccess: () => { for (const k of ['shares', 'payouts']) void qc.invalidateQueries({ queryKey: [k] }); toast('Share saved'); onClose() } })
  return (
    <Modal title="Set a doctor’s share" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate() }}>
        <Field label="Doctor" error={fieldError(save.error, 'doctorId')}><Select value={f.doctorId} ariaLabel="Doctor" onChange={(doctorId) => setF({ ...f, doctorId })} placeholder="Choose" options={(doctors.data ?? []).map((d) => ({ value: d.id, label: d.name ?? 'Doctor' }))} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="On money received for"><Select value={f.source} ariaLabel="On money received for" onChange={(source) => setF({ ...f, source })} options={Object.entries(SOURCE).map(([value, label]) => ({ value, label }))} /></Field>
          <Field label="Share (%)" error={fieldError(save.error, 'percent')}><input className={inputCls} required inputMode="decimal" value={f.percent} onChange={(e) => setF({ ...f, percent: onlyAmount(e.target.value) })} placeholder="40" /></Field>
        </div>
        <Field label="From" error={fieldError(save.error, 'effectiveFrom')} hint="Statements for earlier days keep the share that applied then."><input type="date" required className={inputCls} value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} /></Field>
        <Problem error={restOf(save.error, 'doctorId', 'percent', 'effectiveFrom')} />
        <Button type="submit" className="w-full" disabled={!f.doctorId || f.percent === '' || Number(f.percent) > 100 || save.isPending}>{save.isPending ? 'Saving…' : 'Save the share'}</Button>
      </form>
    </Modal>
  )
}

/** What each doctor has earned from money that really came in, month by month. */
export default function Payouts() {
  const { can } = useAuth()
  const ask = useAsk(), qc = useQueryClient()
  const now = iso(new Date()).slice(0, 7), manage = can('payouts:manage')
  const [period, setPeriod] = useState(now)
  const [paying, setPaying] = useState<{ id: string; doctor: string; sharePaise: number } | null>(null)
  const [setting, setSetting] = useState(false)
  const s = useQuery({ queryKey: ['payouts', period], queryFn: () => api<Statement>(`/payouts/statement?period=${period}`) })
  const shares = useQuery({ queryKey: ['shares'], queryFn: () => api<Share[]>('/payouts/shares') })
  const pdf = useMutation({ mutationFn: (doctorId: string) => openFile(`/payouts/statement.pdf?period=${period}&doctorId=${doctorId}`) })
  const approve = (d: Doctor) => void ask({ title: `Approve ${rupees(d.payablePaise)} for ${d.doctor}?`, body: `${d.carryPaise < 0 ? `There is nothing to pay for ${monthName(period)}. ${rupees(-d.carryPaise)} comes off the next month that is approved.` : `What is to be paid for ${monthName(period)}.`} The figure is fixed once approved, even if a bill of that month is refunded later.`, yes: 'Approve', run: () => api('/payouts/approve', { method: 'POST', body: JSON.stringify({ period, doctorId: d.doctorId }) }) }).then((v) => { if (v !== null) { void qc.invalidateQueries({ queryKey: ['payouts'] }); toast('Payout approved') } })
  const open = period >= now
  return (
    <div className="space-y-6">
      <div>
        <Toolbar>
          <input type="month" aria-label="Month" className={`${inputCls} !w-auto`} value={period} max={now} onChange={(e) => e.target.value && setPeriod(e.target.value)} />
          <p className="mr-auto max-w-xl text-sm text-muted">Worked out on money received in the month, less refunds, at each doctor’s share.{open && ' This month can be approved once it has ended.'}</p>
          {manage && <Button variant="ghost" onClick={() => setSetting(true)}><Plus size={16} /> Set a share</Button>}
        </Toolbar>
        <Problem error={pdf.error} />
        <Load q={s} what="The payouts">{(d) => (
          <Table label={`Doctor payouts, ${monthName(period)}`} head={['Doctor', { label: 'Received for them', right: true }, { label: 'To pay them', right: true }, 'Status', { label: '', sr: 'Actions' }]} empty={d.doctors.length ? undefined : <Empty>No money was received for a doctor with a share in {monthName(period)}.</Empty>}>
            {d.doctors.map((x) => (
              <tr key={x.doctorId}>
                <td className="font-semibold">{x.doctor ?? 'Doctor'}<span className="block text-xs font-normal text-muted">{x.lines.map((l) => `${SOURCE[l.source] ?? l.source}: ${l.percent}% of ${rupees(l.netPaise)}, ${l.bills} ${l.bills === 1 ? 'bill' : 'bills'}`).join(' · ')}</span></td>
                <td className={numCls}>{rupees(x.grossPaise)}</td><td className={`${numCls} font-semibold`}>{rupees(x.payablePaise)}{(x.broughtPaise < 0 || x.carryPaise < 0) && <span className="block text-xs font-normal text-muted">{[`earned ${rupees(x.payout ? x.payablePaise + x.carryPaise - x.broughtPaise : x.sharePaise)}`, x.broughtPaise < 0 && `${rupees(x.broughtPaise)} from an earlier month`, x.carryPaise < 0 && `${rupees(x.carryPaise)} goes on to the next month`].filter(Boolean).join(', ')}</span>}</td>
                <td>{!x.payout ? <Pill className="bg-slate-100 text-slate-600">{open ? 'Month still open' : 'Not approved'}</Pill> : x.payout.status === 'PAID' ? <><Pill className="bg-brand-100 text-brand-700">Paid</Pill><span className="block pt-1 text-xs text-muted">{[x.payout.reference, x.payout.paidAt && fmtDate(x.payout.paidAt)].filter(Boolean).join(' · ')}</span></> : x.payout.status === 'CARRIED' ? <Pill className="bg-slate-100 text-slate-600">Approved, nothing to pay</Pill> : <Pill className="bg-amber-100 text-amber-800">Approved, to pay</Pill>}</td>
                <td className="text-right"><span className="inline-flex gap-1.5">
                  <Button size="sm" variant="ghost" disabled={pdf.isPending} onClick={() => pdf.mutate(x.doctorId)}><FileDown size={14} /> Statement</Button>
                  {manage && !x.payout && !open && <Button size="sm" onClick={() => approve(x)}>Approve</Button>}
                  {manage && x.payout && x.payout.status === 'APPROVED' && <Button size="sm" onClick={() => setPaying({ id: x.payout!.id, doctor: x.doctor ?? 'this doctor', sharePaise: x.payout!.sharePaise })}>Mark as paid</Button>}
                </span></td>
              </tr>
            ))}
          </Table>
        )}</Load>
      </div>
      <Panel title="Agreed shares">
        <Load q={shares} what="The shares">{(rows) => rows.length === 0 ? <Notice title="No doctor has a share yet">{manage ? 'Set a share to see what each doctor has earned.' : 'Someone who manages payouts can set one.'}</Notice> : (
          <ul className="divide-y divide-line text-sm">{rows.map((x) => <li key={x.id} className="flex flex-wrap justify-between gap-2 py-2.5"><span><b className="font-semibold">{x.doctor}</b> · {SOURCE[x.source] ?? x.source}</span><span className="text-muted">{x.percent}% from {fmtDate(x.effectiveFrom)}</span></li>)}</ul>
        )}</Load>
      </Panel>
      {paying && <PayDoctor p={paying} onClose={() => setPaying(null)} />}
      {setting && <SetShare onClose={() => setSetting(false)} />}
    </div>
  )
}
