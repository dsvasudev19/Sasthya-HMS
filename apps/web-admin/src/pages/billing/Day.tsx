import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { Hold, MoneyNotice } from '../../components/Money'
import { Load } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { methodLabel, onlyAmount, paiseOf, useMoney } from '../../lib/money'
import type { Closing, Collections } from '../../lib/types'

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
const COUNTED = ['CASH', 'UPI', 'CARD', 'CHEQUE', 'BANK_TRANSFER'] as const
const HINT: Record<string, string> = { CASH: 'in the drawer', UPI: 'in the UPI app', CARD: 'on the card machine slip', CHEQUE: 'cheques in hand', BANK_TRANSFER: 'in the bank' }
const signed = (p: number) => (p < 0 ? `−${rupees(-p)}` : rupees(p))
const diffText = (d: number) => (d === 0 ? 'Matches' : `${rupees(Math.abs(d))} ${d > 0 ? 'over' : 'short'}`)
const Diff = ({ d }: { d: number }) => <span className={clsx('font-semibold', d === 0 ? 'text-brand-700' : 'text-red-600')}>{diffText(d)}</span>

function CloseDay({ date, data, onDone }: { date: string; data: Collections; onDone: () => void }) {
  const [counted, setCounted] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState('')
  const [shiftsOk, setShiftsOk] = useState(false)
  const [sure, setSure] = useState(false)
  const typed = COUNTED.filter((t) => (counted[t] ?? '') !== '')
  const close = useMoney({
    scope: 'day-close', label: `Closing ${fmtDate(date)}`, path: '/billing/closings', onSuccess: onDone,
    body: () => ({ date, countedCashPaise: paiseOf(counted['CASH'] ?? ''), counted: Object.fromEntries(typed.filter((t) => t !== 'CASH').map((t) => [t, paiseOf(counted[t]!)])), openShiftsOk: shiftsOk, notes: notes.trim() || undefined }),
  })
  const off = typed.filter((t) => paiseOf(counted[t]!) !== (data.byMethod[t] ?? 0))
  return (
    <section className="max-w-2xl space-y-4 rounded-2xl p-5 text-sm ring-1 ring-line">
      <div><h3 className="font-semibold">Close {fmtDate(date)}</h3><p className="text-xs text-muted">Count what is really there and type it beside what the system expects. Cash is needed; check the others when you can.</p></div>
      <Hold m={close} className="space-y-4">
        <div className="overflow-x-auto"><table className="w-full min-w-[480px]">
          <thead className="text-left text-xs text-muted"><tr><th className="py-1 font-semibold">Way of paying</th><th className="py-1 font-semibold">Expected</th><th className="py-1 font-semibold">Counted (₹)</th><th className="py-1 font-semibold">Difference</th></tr></thead>
          <tbody>{COUNTED.map((t) => { const e = data.byMethod[t] ?? 0, v = counted[t] ?? ''; return (
            <tr key={t}><td className="py-1.5">{methodLabel(t)}<span className="block text-xs text-muted">{HINT[t]}</span></td><td className="py-1.5">{signed(e)}</td>
              <td className="py-1.5 pr-3"><input className={`${inputCls} !w-36 !py-2`} inputMode="decimal" disabled={sure} aria-label={`${methodLabel(t)} counted`} value={v} onChange={(x) => setCounted({ ...counted, [t]: onlyAmount(x.target.value) })} /></td>
              <td className="py-1.5">{v === '' ? <span className="text-muted">{t === 'CASH' ? '' : 'Not checked'}</span> : <Diff d={paiseOf(v) - e} />}</td></tr>) })}</tbody>
        </table></div>
        <Field label={off.length ? 'What explains the difference' : 'Note (optional)'}><input className={inputCls} disabled={sure} maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        {data.openShifts > 0 && <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-amber-900 ring-1 ring-amber-200"><input type="checkbox" className="mt-0.5 size-4" disabled={sure} checked={shiftsOk} onChange={(e) => setShiftsOk(e.target.checked)} /><span>{data.openShifts} pharmacy counter{data.openShifts > 1 ? 's have' : ' has'} a shift open. Close {data.openShifts > 1 ? 'them' : 'it'} first, or tick this to close the day with {data.openShifts > 1 ? 'them' : 'it'} open.</span></label>}
        {sure ? (
          <div className="space-y-3 rounded-xl bg-amber-50 p-4 text-amber-900 ring-1 ring-amber-200">
            <p>After this nothing more can be added to {fmtDate(date)}. Money taken later is counted on the next open day.{off.length > 0 && <> <b>{off.map((t) => `${methodLabel(t)} is ${diffText(paiseOf(counted[t]!) - (data.byMethod[t] ?? 0))}`).join(', ')}.</b></>}</p>
            <div className="flex gap-2"><Button onClick={() => close.send()}>{close.isPending ? 'Saving…' : 'Yes, close the day'}</Button><Button variant="ghost" onClick={() => setSure(false)}>Go back</Button></div>
          </div>
        ) : <Button disabled={(counted['CASH'] ?? '') === '' || (data.openShifts > 0 && !shiftsOk) || (off.length > 0 && notes.trim().length < 3)} onClick={() => setSure(true)}>Close the day</Button>}
      </Hold>
      <MoneyNotice m={close} />
    </section>
  )
}

function Reopen({ c, onClose }: { c: Closing; onClose: () => void }) {
  const qc = useQueryClient()
  const [reason, setReason] = useState('')
  const go = useMoney({ scope: `reopen:${c.id}`, label: `Opening ${fmtDate(c.date)} again`, path: `/billing/closings/${c.id}/reopen`, body: () => ({ reason: reason.trim() }), onSuccess: () => { for (const k of ['collections', 'closings']) void qc.invalidateQueries({ queryKey: [k] }); onClose() } })
  return (
    <Modal title={`Open ${fmtDate(c.date)} again?`} onClose={onClose}>
      <Hold m={go} className="space-y-4 text-sm">
        <p>The closing stays on record with your name and reason. The day has to be counted and closed again afterwards.</p>
        <Field label="Why it is opened again (at least 10 letters)"><textarea className={inputCls} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Button className="w-full" disabled={reason.trim().length < 10} onClick={() => go.send()}>{go.isPending ? 'Saving…' : 'Open the day again'}</Button>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={go} /></div>
    </Modal>
  )
}

function Closed({ c, onReopen }: { c: Closing; onReopen?: () => void }) {
  const old = c.basis === 'PAYMENTS_ONLY'
  const expected = c.expected ?? { CASH: c.expectedCashPaise }, counted = c.counted ?? { CASH: c.countedCashPaise }
  return (
    <section className="max-w-2xl space-y-3 rounded-2xl bg-brand-50 p-5 text-sm ring-1 ring-brand-200">
      <div className="flex flex-wrap items-center gap-3"><div className="mr-auto"><h3 className="font-semibold text-brand-800">Day closed</h3><p className="text-xs text-muted">{new Date(c.closedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</p></div>{onReopen && <Button variant="ghost" onClick={onReopen}>Open the day again</Button>}</div>
      <table className="w-full"><tbody>{COUNTED.filter((t) => t === 'CASH' || expected[t] || counted[t] !== undefined).map((t) => <tr key={t}><td className="py-1">{methodLabel(t)}</td><td className="py-1">expected {signed(expected[t] ?? 0)}</td><td className="py-1">{counted[t] === undefined ? <span className="text-muted">not checked</span> : `counted ${rupees(counted[t]!)}`}</td><td className="py-1 text-right">{counted[t] !== undefined && <Diff d={counted[t]! - (expected[t] ?? 0)} />}</td></tr>)}</tbody></table>
      {c.openShifts > 0 && <p className="text-xs text-amber-800">Closed while {c.openShifts} pharmacy counter{c.openShifts > 1 ? 's were' : ' was'} still open.</p>}
      {old && <p className="text-xs text-amber-800">This day was closed when only bill payments were counted. Deposits and refunds of that day are not in these figures, and the closing has been left as it was.</p>}
      {c.notes && <p className="text-xs text-muted">Note: {c.notes}</p>}
    </section>
  )
}

/** The day's money: what came in and went out, by the way it moved, and the count that closes it. */
export default function Day() {
  const { can, branchId } = useAuth()
  const qc = useQueryClient()
  const [date, setDate] = useState(today())
  const [reopen, setReopen] = useState<Closing | null>(null)
  const q = useQuery({ queryKey: ['collections', date, branchId], queryFn: () => api<Collections>(`/billing/collections?date=${date}`) })
  const history = useQuery({ queryKey: ['closings', branchId], queryFn: () => api<Closing[]>('/billing/closings') })
  const d = q.data
  const stat = (label: string, paise: number, sub?: string, accent?: boolean) => <div key={label} className={clsx('rounded-2xl p-4 ring-1 ring-line', accent ? 'bg-brand-100' : 'bg-surface')}><p className="text-xs text-muted">{label}</p><p className="mt-1 text-xl font-bold tracking-tight">{signed(paise)}</p>{sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}</div>
  const kind = (k: string) => d?.byKind[k] ?? 0
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3"><input type="date" aria-label="Day" value={date} max={today()} onChange={(e) => e.target.value && setDate(e.target.value)} className={`${inputCls} !w-auto`} />{d && <span className="text-sm text-muted">{d.paymentCount} receipt{d.paymentCount === 1 ? '' : 's'} · {d.invoicesIssued} bill{d.invoicesIssued === 1 ? '' : 's'}</span>}</div>
      {d?.postingTo && d.postingTo > today() && <p role="status" className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">Today is closed. Money taken now is counted on {fmtDate(d.postingTo)}.</p>}
      {!d ? <Load q={q} what="The day's money" /> : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {stat('Received less given back', d.collectedPaise, d.refundedPaise > 0 ? `${rupees(d.refundedPaise)} given back` : undefined, true)}
            {COUNTED.map((t) => stat(methodLabel(t), d.byMethod[t] ?? 0))}
            {(d.byMethod['INSURANCE'] ?? 0) !== 0 && stat('Insurance', d.byMethod['INSURANCE']!)}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="space-y-1.5 rounded-2xl p-5 text-sm ring-1 ring-line"><h3 className="mb-2 font-semibold">Where it came from</h3>
              {([['Payments on bills', kind('BILL')], ['Deposits taken', kind('DEPOSIT')], ['Refunds on bills', kind('REFUND')], ['Deposits given back', kind('DEPOSIT_REFUND')], ['Cheques that came back unpaid', kind('CHEQUE_RETURNED')]] as const).filter(([, v], i) => i < 2 || v !== 0).map(([l, v]) => <p key={l} className="flex justify-between"><span>{l}</span><span>{signed(v)}</span></p>)}
              {d.depositsUsedPaise !== 0 && <p className="border-t border-line pt-2 text-xs text-muted">{rupees(d.depositsUsedPaise)} of older deposits was used on bills. It is not counted here, because it was counted on the day each deposit was taken.</p>}
            </section>
            <section className="space-y-1.5 rounded-2xl p-5 text-sm ring-1 ring-line"><h3 className="mb-2 font-semibold">Bills made this day</h3><p className="flex justify-between"><span>Billed</span><span>{rupees(d.billedPaise)}</span></p><p className="flex justify-between"><span>Still unpaid on them</span><span>{rupees(d.outstandingPaise)}</span></p></section>
          </div>
          {d.closing ? <Closed c={d.closing} onReopen={can('billing:reopen') ? () => setReopen(d.closing) : undefined} />
            : branchId === 'all' ? <p className="text-sm text-muted">Choose one branch at the top to close its day. Each branch counts its own drawer.</p>
              : can('billing:close') ? <CloseDay key={date} date={date} data={d} onDone={() => { for (const k of ['collections', 'closings']) void qc.invalidateQueries({ queryKey: [k] }) }} />
                : <p className="text-sm text-muted">The owner or an admin closes the day.</p>}
        </>
      )}
      <section>
        <h3 className="mb-2 text-sm font-semibold">Recent closings</h3>
        {!history.data ? <Load q={history} what="The closings" /> : history.data.length === 0 ? <p className="text-sm text-muted">No day has been closed yet.</p> : (
          <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-surface text-xs font-semibold"><tr>{['Day', 'Received', 'Cash expected', 'Cash counted', 'Difference', 'Closed by'].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {history.data.map((c) => (
                  <tr key={c.id} className={c.reopenedAt ? 'text-muted' : ''}><td className="px-4 py-3"><button className="font-semibold text-brand-700 hover:underline" onClick={() => setDate(c.date.slice(0, 10))}>{fmtDate(c.date)}</button>{branchId === 'all' && c.branch ? <span className="block text-xs text-muted">{c.branch.name}</span> : null}</td><td className="px-4 py-3">{signed(c.totalCollectedPaise)}</td><td className="px-4 py-3">{signed(c.expectedCashPaise)}</td><td className="px-4 py-3">{rupees(c.countedCashPaise)}</td>
                    <td className="px-4 py-3"><Diff d={c.differencePaise} /></td>
                    <td className="px-4 py-3">{c.closedByName ?? '-'}{c.reopenedAt && <span className="block text-xs text-amber-800">Opened again by {c.reopenedByName ?? 'staff'}: {c.reopenReason}</span>}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {reopen && <Reopen c={reopen} onClose={() => setReopen(null)} />}
    </div>
  )
}
