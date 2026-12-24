import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Hold, MoneyNotice } from '../../components/Money'
import Select from '../../components/Select'
import { Empty, Problem, Loading, LoadError, MoneyInput, Pill, toPaise } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { useMoney } from '../../lib/money'
import { fmtDay, isoDay, STATUS_LABEL, type ClaimRow, type Payer } from '../../lib/payers'

interface Remittance { id: string; reference: string; receivedOn: string; amountPaise: number; tdsPaise: number; unmatchedPaise: number; unmatchedTdsPaise: number; note: string | null; payer: { id: string; name: string } }
interface Detail extends Remittance { createdByName: string | null; lines: { id: string; amountPaise: number; tdsPaise: number; claim: { id: string; claimNo: string; payerClaimNo: string | null; status: string; patient: { fullName: string } } }[] }
interface Line { amount: string; tds: string; final: boolean; reason: string }

function NewPayment({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const qc = useQueryClient()
  const payers = useQuery({ queryKey: ['payers'], queryFn: () => api<Payer[]>('/insurance/payers') })
  const [f, setF] = useState({ payerId: '', reference: '', receivedOn: isoDay(), amount: '', tds: '' })
  const save = useMoney<Remittance>({ scope: 'insurer-payment', label: `${rupees(toPaise(f.amount))} from an insurer`, path: '/insurance/remittances', body: () => ({ payerId: f.payerId, reference: f.reference, receivedOn: f.receivedOn, amountPaise: toPaise(f.amount), tdsPaise: toPaise(f.tds) }), onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['remittances'] }); void qc.invalidateQueries({ queryKey: ['ins-summary'] }); onDone(r.id) } })
  return (
    <Modal title="Record a payment from an insurer" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.send() }}>
        <Hold m={save} className="space-y-4">
        <p className="text-sm text-muted">Enter the bank credit once. Next you match it to the claims it covers.</p>
        <Field label="From"><Select ariaLabel="From" value={f.payerId} onChange={(payerId) => setF({ ...f, payerId })} placeholder="Choose" options={(payers.data ?? []).filter((p) => p.kind !== 'CORPORATE').map((p) => ({ value: p.id, label: p.name }))} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="UTR or cheque number"><input className={inputCls} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
          <Field label="Date received"><input type="date" max={isoDay()} className={inputCls} value={f.receivedOn} onChange={(e) => setF({ ...f, receivedOn: e.target.value })} /></Field>
          <Field label="Amount in the bank (₹)"><MoneyInput value={f.amount} onChange={(amount) => setF({ ...f, amount })} /></Field>
          <Field label="Tax deducted, TDS (₹)"><MoneyInput value={f.tds} onChange={(tds) => setF({ ...f, tds })} placeholder="0" /></Field>
        </div>
        <Problem error={payers.error} />
        <Button type="submit" className="w-full" disabled={!f.payerId || f.reference.trim().length < 3 || toPaise(f.amount) <= 0 || !f.receivedOn}>{save.isPending ? 'Saving…' : 'Save and match to claims'}</Button>
        </Hold>
        <MoneyNotice m={save} />
      </form>
    </Modal>
  )
}

function MatchModal({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const [lines, setLines] = useState<Record<string, Line>>({})
  const [find, setFind] = useState('')
  const r = useQuery({ queryKey: ['remittances', id], queryFn: () => api<Detail>(`/insurance/remittances/${id}`) })
  const claims = useQuery({ queryKey: ['claims', 'to-match', r.data?.payer.id], queryFn: () => api<ClaimRow[]>(`/insurance/claims?stage=money&payerId=${r.data!.payer.id}`), enabled: !!r.data })
  const picked = Object.entries(lines).filter(([, l]) => toPaise(l.amount) + toPaise(l.tds) > 0)
  const save = useMoney({
    scope: `insurer-payment:${id}`, label: 'Matching a payment to claims', path: `/insurance/remittances/${id}/lines`, body: () => ({ lines: picked.map(([claimId, l]) => ({ claimId, amountPaise: toPaise(l.amount), tdsPaise: toPaise(l.tds), final: l.final, reason: l.final ? l.reason.trim() : undefined })) }),
    onSuccess: () => { setLines({}); for (const k of ['remittances', 'claims', 'claim', 'ins-summary', 'invoices']) void qc.invalidateQueries({ queryKey: [k] }) },
  })
  if (!r.data) return <Modal title="Payment" onClose={onClose} size="xl">{r.error ? <LoadError what="This payment" error={r.error} retry={() => void r.refetch()} /> : <Loading />}</Modal>
  const d = r.data
  const money = picked.reduce((a, [, l]) => a + toPaise(l.amount), 0), tds = picked.reduce((a, [, l]) => a + toPaise(l.tds), 0)
  const left = d.unmatchedPaise - money, leftTds = d.unmatchedTdsPaise - tds
  const open = d.unmatchedPaise > 0 || d.unmatchedTdsPaise > 0
  const list = (claims.data ?? []).filter((c) => c.payTo === 'HOSPITAL' && `${c.claimNo} ${c.payerClaimNo ?? ''} ${c.patient.fullName}`.toLowerCase().includes(find.toLowerCase()))
  const set = (cid: string, p: Partial<Line>) => setLines({ ...lines, [cid]: { ...{ amount: '', tds: '', final: false, reason: '' }, ...lines[cid], ...p } })
  const noReason = picked.some(([, l]) => l.final && l.reason.trim().length < 3)
  return (
    <Modal title={`${d.payer.name} · ${d.reference}`} onClose={onClose} size="xl">
      <div className="space-y-5 text-sm">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[['Received', rupees(d.amountPaise)], ['Tax deducted', rupees(d.tdsPaise)], ['Date', fmtDay(d.receivedOn)], ['Not matched yet', rupees(Math.max(0, left)) + (leftTds > 0 ? ` + ${rupees(leftTds)} tax` : '')]].map(([l, v]) => <div key={l} className="rounded-xl bg-surface p-3"><p className="text-xs text-muted">{l}</p><p className="font-bold">{v}</p></div>)}</div>
        {d.lines.length > 0 && <section><h3 className="mb-2 font-semibold">Matched</h3><ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{d.lines.map((l) => <li key={l.id} className="flex flex-wrap gap-x-4 gap-y-1 px-4 py-2.5"><Link className="font-semibold text-brand-700" to={`/insurance/claims/${l.claim.id}`}>{l.claim.claimNo}</Link><span className="mr-auto">{l.claim.patient.fullName} <span className="text-muted">{STATUS_LABEL[l.claim.status]}</span></span><span>{rupees(l.amountPaise)}{l.tdsPaise > 0 && <span className="text-muted"> + {rupees(l.tdsPaise)} tax</span>}</span></li>)}</ul></section>}
        {open && can('insurance:write') && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center gap-3"><h3 className="mr-auto font-semibold">Claims waiting for money from {d.payer.name}</h3><input aria-label="Find a claim" className={`${inputCls} max-w-60`} placeholder="Claim number or patient" value={find} onChange={(e) => setFind(e.target.value)} /></div>
            {claims.isLoading ? <Loading /> : claims.error ? <LoadError what="Claims" error={claims.error} retry={() => void claims.refetch()} /> : list.length === 0 ? <Empty>No approved claim of theirs is waiting for money.</Empty> : (
              <ul className="space-y-2">{list.map((c) => {
                const l = lines[c.id], got = l ? toPaise(l.amount) + toPaise(l.tds) : 0, short = c.outstandingPaise - got
                return (
                  <li key={c.id} className="space-y-2 rounded-2xl p-3 ring-1 ring-line">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="mr-auto min-w-40"><p className="font-semibold">{c.claimNo} <span className="font-normal">{c.patient.fullName}</span></p><p className="text-xs text-muted">{c.payerClaimNo ? `Their no. ${c.payerClaimNo} · ` : ''}due {rupees(c.outstandingPaise)}</p></div>
                      <MoneyInput label={`Received for ${c.claimNo}`} className="!w-32" placeholder="Received ₹" value={l?.amount ?? ''} onChange={(amount) => set(c.id, { amount })} />
                      <MoneyInput label={`Tax for ${c.claimNo}`} className="!w-28" placeholder="Tax ₹" value={l?.tds ?? ''} onChange={(v) => set(c.id, { tds: v })} />
                      <Button variant="ghost" onClick={() => set(c.id, { amount: String(Math.min(c.outstandingPaise, Math.max(0, left + toPaise(l?.amount ?? ''))) / 100), tds: '' })}>Full</Button>
                    </div>
                    {got > 0 && short < 0 && <p className="text-red-600">{rupees(-short)} more than is due on this claim.</p>}
                    {got > 0 && short > 0 && <div className="flex flex-wrap items-center gap-3"><label className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={l?.final ?? false} onChange={(e) => set(c.id, { final: e.target.checked })} />They will not pay the other {rupees(short)}</label>{l?.final && <input aria-label="Reason for the short payment" className={`${inputCls} min-w-52 flex-1`} placeholder="Their reason" value={l.reason} onChange={(e) => set(c.id, { reason: e.target.value })} />}</div>}
                  </li>
                )
              })}</ul>
            )}
            {(left < 0 || leftTds < 0) && <p role="alert" className="text-red-600">These lines come to more than the payment.</p>}
            <MoneyNotice m={save} />
            <Button className="w-full" disabled={!picked.length || left < 0 || leftTds < 0 || noReason || save.isPending || save.unsure} onClick={() => save.send()}>{save.isPending ? 'Matching…' : picked.length ? `Match ${rupees(money)} to ${picked.length} claim${picked.length > 1 ? 's' : ''}` : 'Enter what each claim received'}</Button>
          </section>
        )}
      </div>
    </Modal>
  )
}

export default function Payments() {
  const { can } = useAuth()
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['remittances'], queryFn: () => api<Remittance[]>('/insurance/remittances') })
  const add = can('insurance:write') ? <Button onClick={() => setAdding(true)}><Plus size={15} /> Record a payment</Button> : undefined
  return (
    <div className="space-y-3">
      {q.isLoading ? <Loading /> : q.error ? <LoadError what="Payments" error={q.error} retry={() => void q.refetch()} /> : !q.data?.length ? <Empty action={add}>When an insurer pays many claims in one transfer, record it here and match it claim by claim.</Empty> : (
        <><div className="flex justify-end">{add}</div>
          <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[720px] text-left text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{['Date', 'From', 'Reference', 'Received', 'Tax deducted', 'Not matched', ''].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">{q.data.map((r) => <tr key={r.id}><td className="px-4 py-3 text-muted">{fmtDay(r.receivedOn)}</td><td className="px-4 py-3 font-semibold">{r.payer.name}</td><td className="px-4 py-3">{r.reference}</td><td className="px-4 py-3">{rupees(r.amountPaise)}</td><td className="px-4 py-3">{r.tdsPaise ? rupees(r.tdsPaise) : '-'}</td><td className="px-4 py-3">{r.unmatchedPaise + r.unmatchedTdsPaise > 0 ? <Pill className="bg-amber-100 text-amber-800">{rupees(r.unmatchedPaise + r.unmatchedTdsPaise)}</Pill> : <span className="text-muted">All matched</span>}</td><td className="px-4 py-3 text-right"><Button variant="ghost" onClick={() => setOpen(r.id)}>{r.unmatchedPaise + r.unmatchedTdsPaise > 0 ? 'Match' : 'Open'}</Button></td></tr>)}</tbody></table></div></>
      )}
      {adding && <NewPayment onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); setOpen(id) }} />}
      {open && <MatchModal id={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
