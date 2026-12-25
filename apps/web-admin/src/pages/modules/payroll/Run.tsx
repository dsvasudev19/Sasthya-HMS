import { useQuery, useQueryClient } from '@tanstack/react-query'
import { istDate } from '@hms/contracts'
import clsx from 'clsx'
import { AlertTriangle, Check, Download, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAuth } from '../../../auth'
import { useAsk } from '../../../components/Ask'
import { Kpi } from '../../../components/charts'
import Select from '../../../components/Select'
import { Load, MoneyInput, Notice, Problem, toPaise } from '../../../components/States'
import { Button, Fact, Field, inputCls, Modal, numCls, PageHeader, rowCls, RowMenu, Table, toast } from '../../../components/ui'
import { api, downloadFile } from '../../../lib/api'
import { rupees } from '../../../lib/format'
import { filled, fmtDate, fmtWhen, FormModal, useSave } from '../kit'
import { useRates } from './Rates'
import { days, month, OpenPdf, PAY_MODE, RunPill, SlipLines, type Line, type Slip } from './shared'

interface Totals { [k: string]: number }
interface Run {
  id: string; period: string; kind: 'MONTHLY' | 'FINAL'; status: string; createdByName: string | null; createdAt: string; checkedByName: string | null; checkedAt: string | null; approvedByName: string | null; approvedAt: string | null; lockedByName: string | null; paidOn: string | null; paymentRef: string | null; sentBackReason: string | null; cancelReason: string | null
  rulesFrom: string; leftOn: string | null; preparedByMe: boolean; stops: number; totals: { people: number; grossPaise: number; deductionsPaise: number; netPaise: number; employerPaise: number }; statutory: { totals: Totals }; slips: Slip[]; changed?: boolean
}

export default function RunPage() {
  const { id = '' } = useParams(), { can, me } = useAuth(), ask = useAsk(), qc = useQueryClient()
  const [open, setOpen] = useState<string | null>(null), [paying, setPaying] = useState(false), [bad, setBad] = useState<Error | null>(null), [busy, setBusy] = useState(false), [note, setNote] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['payroll', 'run', id], queryFn: () => api<Run>(`/payroll/runs/${id}`) }), write = can('payroll:write')
  const keep = (r: Run) => { qc.setQueryData(['payroll', 'run', id], r); void qc.invalidateQueries({ queryKey: ['payroll', 'runs'] }) }
  const act = async (path: string, body?: object) => { setBusy(true); setBad(null); setNote(null); try { const r = await api<Run>(`/payroll/runs/${id}/${path}`, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) }); if (path !== 'cancel') keep(r); return r } catch (e) { setBad(e as Error); return null } finally { setBusy(false) } }
  const file = (name: string, as: string) => { setBad(null); downloadFile(`/payroll/runs/${id}/${name}`, as).catch(setBad) }
  return (
    <Load q={q} what="This payroll">{(r) => {
      const draft = r.status === 'DRAFT', done = ['APPROVED', 'LOCKED'].includes(r.status), t = r.statutory.totals, slip = r.slips.find((s) => s.id === open)
      const title = r.kind === 'FINAL' ? `Final settlement of ${r.slips[0]?.name ?? ''}` : `Payroll for ${month(r.period)}`
      return (
        <div className="space-y-5 pb-6">
          <PageHeader back={<Link className="hover:text-ink hover:underline" to="/payroll">Payroll</Link>} title={<>{title} <RunPill status={r.status} /></>} sub={`With the rates from ${fmtDate(r.rulesFrom)}${r.leftOn ? `. Last working day ${fmtDate(r.leftOn)}` : ''}`}>
            {draft && write && <Button variant="ghost" disabled={busy} onClick={() => void act('recalculate').then((x) => x && toast(x.changed ? 'Worked out again. Some figures changed' : 'Worked out again. Nothing changed'))}><RefreshCw size={16} /> Work it out again</Button>}
            {draft && write && <Button disabled={busy || r.stops > 0} onClick={() => void act('check').then((x) => x && (x.changed ? setNote('Attendance, leave or a salary changed since you opened this page. The figures below are new: look at them, then send it again.') : toast('Sent for approval')))}><Check size={16} /> Send for approval</Button>}
            {r.status === 'CHECKED' && can('payroll:approve') && !r.preparedByMe && <Button disabled={busy} onClick={() => void ask({ title: `Approve ${rupees(r.totals.netPaise)} for ${r.totals.people} ${r.totals.people === 1 ? 'person' : 'people'}?`, body: 'After this the figures cannot be changed, and the bank sheet can be downloaded.', yes: 'Approve the payroll', run: async () => { keep(await api<Run>(`/payroll/runs/${id}/approve`, { method: 'POST', body: JSON.stringify({ netPaise: r.totals.netPaise }) })) } })}>Approve</Button>}
            {r.status === 'APPROVED' && write && <Button onClick={() => setPaying(true)}>Mark as paid</Button>}
            {(done || (write && draft) || r.status === 'CHECKED') && <RowMenu label="More for this payroll" items={[
              done && write && { label: 'Bank transfer sheet', icon: <Download size={16} />, hint: 'Holds whole account numbers', onSelect: () => file('bank.csv', `bank-transfer-${r.period}.csv`) }, { label: 'Salary register', icon: <Download size={16} />, onSelect: () => file('register.csv', `salary-register-${r.period}.csv`) }, { label: 'PF, ESI and tax figures', icon: <Download size={16} />, onSelect: () => file('statutory.csv', `statutory-${r.period}.csv`) },
              ['CHECKED', 'APPROVED'].includes(r.status) && can('payroll:write', 'payroll:approve') && { label: 'Send it back to draft', onSelect: () => void ask({ title: 'Send this payroll back?', body: 'It becomes a draft again and has to be approved again.', yes: 'Send it back', input: { label: 'What has to be corrected' }, run: async (reason) => keep(await api<Run>(`/payroll/runs/${id}/send-back`, { method: 'POST', body: JSON.stringify({ reason }) })) }) },
              ['DRAFT', 'CHECKED'].includes(r.status) && write && { label: 'Cancel this payroll', danger: true, onSelect: () => void ask({ title: 'Cancel this payroll?', body: 'The month can be started again afterwards.', yes: 'Cancel the payroll', danger: true, input: { label: 'Why' }, run: async (reason) => { await api(`/payroll/runs/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }); await qc.invalidateQueries({ queryKey: ['payroll'] }) } }) },
            ]} />}
          </PageHeader>
          <Problem error={bad} />
          {note && <Notice title="The figures have changed">{note}</Notice>}
          {draft && r.sentBackReason && <Notice title="Sent back">{r.sentBackReason}</Notice>}
          {draft && r.stops > 0 && <Notice tone="red" title={`${r.stops} ${r.stops === 1 ? 'thing has' : 'things have'} to be settled first`}>They are marked in red below.</Notice>}
          {r.status === 'CHECKED' && r.preparedByMe && can('payroll:approve') && <Notice>You worked on this payroll, so somebody else has to approve it.</Notice>}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4"><Kpi label="Net pay" value={rupees(r.totals.netPaise)} sub={`${r.totals.people} ${r.totals.people === 1 ? 'person' : 'people'}`} /><Kpi label="Gross pay" value={rupees(r.totals.grossPaise)} /><Kpi label="Deductions" value={rupees(r.totals.deductionsPaise)} /><Kpi label="Paid by the hospital on top" value={rupees(r.totals.employerPaise)} sub="Provident fund and ESI" /></div>
          <Table label="Payslips" minWidth={740} head={['Person', { label: 'Days paid', right: true }, { label: 'Gross', right: true }, { label: 'Deductions', right: true }, { label: 'Net pay', right: true }, 'To look at']}>
            {r.slips.map((s) => <tr key={s.id} className={rowCls} onClick={() => setOpen(s.id)}><td><button className="text-left font-semibold text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); setOpen(s.id) }}>{s.name}</button><span className="block text-xs text-muted">{[s.employeeNo, s.designation].filter(Boolean).join(', ')}</span></td><td className={numCls}>{days(s.paidHalfDays)} of {s.daysInMonth}{s.daysBy && <span className="block text-xs text-muted">corrected</span>}</td><td className={numCls}>{rupees(s.grossPaise)}</td><td className={numCls}>{rupees(s.deductionsPaise)}</td><td className={clsx(numCls, 'font-semibold')}>{rupees(s.netPaise)}</td><td className="max-w-72">{s.flags.length ? <span className={clsx('flex items-start gap-1.5 text-xs', s.flags.some((f) => f.stop) ? 'font-semibold text-red-700' : 'text-amber-800')}><AlertTriangle size={14} className="mt-px shrink-0" /><span className="line-clamp-2">{(s.flags.find((f) => f.stop) ?? s.flags[0])!.text}{s.flags.length > 1 && ` And ${s.flags.length - 1} more.`}</span></span> : <span className="text-xs text-muted">Nothing</span>}</td></tr>)}
          </Table>
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-2xl p-5 text-sm ring-1 ring-line"><h2 className="mb-1 font-semibold">To pay to the authorities</h2><p className="mb-3 text-muted">Figures for the returns. The filing itself is done on the government portals.</p>
              <dl className="space-y-1.5">{([['Provident fund, employees', t.pfPaise], ['Provident fund, hospital', t.epfEmployerPaise], ['Pension scheme', t.epsPaise], ['Deposit-linked insurance', t.edliPaise], ['Provident fund administration', t.pfAdminPaise], ['ESI, employees', t.esiPaise], ['ESI, hospital', t.esiEmployerPaise], ['Profession tax', t.ptPaise], ['Income tax', t.tdsPaise]] as [string, number][]).map(([l, v]) => <div key={l} className="flex justify-between gap-3"><dt>{l}</dt><dd className="tabular-nums">{rupees(v)}</dd></div>)}<div className="flex justify-between gap-3 border-t border-line pt-2 font-semibold"><dt>Provident fund, all together</dt><dd className="tabular-nums">{rupees(t.pfPayablePaise!)}</dd></div></dl></section>
            <section className="rounded-2xl p-5 text-sm ring-1 ring-line"><h2 className="mb-3 font-semibold">Who did what</h2><dl className="grid gap-4 sm:grid-cols-2"><Fact label="Started">{r.createdByName}, {fmtWhen(r.createdAt)}</Fact><Fact label="Checked">{r.checkedByName ? `${r.checkedByName}, ${fmtWhen(r.checkedAt)}` : 'Not yet'}</Fact><Fact label="Approved">{r.approvedByName ? `${r.approvedByName}, ${fmtWhen(r.approvedAt)}` : 'Not yet'}</Fact><Fact label="Paid">{r.paidOn ? `${fmtDate(r.paidOn)}, ${r.paymentRef}` : 'Not yet'}</Fact></dl>{r.cancelReason && <p className="mt-4 text-muted">Cancelled: {r.cancelReason}</p>}</section>
          </div>
          {slip && <SlipModal s={slip} draft={draft && write && slip.identityId !== me?.user.id} onChanged={keep} onClose={() => setOpen(null)} />}
          {paying && <Paid id={id} onPaid={keep} onClose={() => setPaying(false)} />}
        </div>
      )
    }}</Load>
  )
}

function Paid({ id, onPaid, onClose }: { id: string; onPaid: (r: Run) => void; onClose: () => void }) {
  const [f, setF] = useState({ paidOn: istDate(), reference: '' }), save = useSave<void, Run>({ path: `/payroll/runs/${id}/lock`, body: () => f, keys: ['payroll'], said: 'Marked as paid. Everybody can now see their own payslip', done: (r) => { onPaid(r); onClose() } })
  return <FormModal title="Mark as paid" onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={!!f.paidOn && f.reference.trim().length > 1} action="Mark as paid"><p className="text-muted">Do this once the money has left the bank. It cannot be undone, and the payslips open to each person.</p><div className="grid gap-3 sm:grid-cols-2"><Field label="Paid on" required><input type="date" max={istDate()} className={inputCls} value={f.paidOn} onChange={(e) => setF({ ...f, paidOn: e.target.value })} /></Field><Field label="Bank reference" required><input className={inputCls} autoFocus value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} maxLength={80} /></Field></div></FormModal>
}

const COUNT: Record<string, string> = { worked: 'worked', paidLeave: 'on paid leave', rest: 'without a shift', unpaidLeave: 'on unpaid leave', absent: 'absent' }
function SlipModal({ s, draft, onChanged, onClose }: { s: Slip; draft: boolean; onChanged: (r: Run) => void; onClose: () => void }) {
  const [act, setAct] = useState<'days' | 'line' | null>(null), ask = useAsk()
  const remove = (l: Line) => void ask({ title: `Remove ${l.label.toLowerCase()} of ${rupees(l.amountPaise)}?`, yes: 'Remove it', run: async () => onChanged(await api<Run>(`/payroll/slips/${s.id}/lines/${l.id}`, { method: 'DELETE' })) })
  if (act === 'days') return <DaysForm s={s} onChanged={onChanged} onClose={() => setAct(null)} />
  if (act === 'line') return <LineForm s={s} onChanged={onChanged} onClose={() => setAct(null)} />
  return (
    <Modal title={`${s.name}, ${month(s.period)}`} size="lg" onClose={onClose}>
      <div className="space-y-4 text-sm">
        {s.flags.map((f) => <Notice key={f.text} tone={f.stop ? 'red' : 'amber'}>{f.text}</Notice>)}
        <div className="flex flex-wrap items-center gap-3"><div className="mr-auto"><p className="font-semibold">Paid for {days(s.paidHalfDays)} of {s.daysInMonth} days</p><p className="text-muted">{s.daysBy ? `Corrected: ${s.daysNote}. The records say ${days(s.countedHalfDays)}.` : Object.entries(COUNT).filter(([k]) => s.dayCounts[k]).map(([k, l]) => `${s.dayCounts[k]} ${l}`).join(', ')}</p></div>{draft && <><Button size="sm" variant="ghost" onClick={() => setAct('days')}>Correct the days</Button><Button size="sm" variant="ghost" onClick={() => setAct('line')}>Add an amount</Button></>}<OpenPdf path={`/payroll/slips/${s.id}/pdf`} /></div>
        <SlipLines s={s} onRemove={draft ? remove : undefined} />
        <p className="text-muted">{PAY_MODE[s.payMode]}{s.payMode === 'BANK' && s.accountLast4 ? ` to the account ending in ${s.accountLast4}` : ''}. Wages for provident fund, ESI and gratuity: {rupees(s.wagesPaise)}.</p>
      </div>
    </Modal>
  )
}
function DaysForm({ s, onChanged, onClose }: { s: Slip; onChanged: (r: Run) => void; onClose: () => void }) {
  const [f, setF] = useState({ paidDays: days(s.paidHalfDays), reason: '' }), done = (r: Run) => { onChanged(r); onClose() }
  const save = useSave<boolean, Run>({ path: `/payroll/slips/${s.id}/days`, method: 'PUT', body: (clear) => (clear ? { paidDays: null } : { paidDays: Number(f.paidDays), reason: f.reason.trim() }), keys: [], done })
  return <FormModal title={`Days paid to ${s.name}`} onClose={onClose} onSubmit={() => save.mutate(false)} save={save} ready={f.paidDays !== '' && Number.isInteger(Number(f.paidDays) * 2) && f.reason.trim().length > 2} action="Save the days" aside={s.daysBy && <Button type="button" variant="quiet" onClick={() => save.mutate(true)}>Go back to the records ({days(s.countedHalfDays)})</Button>}><Field label="Days paid" required hint={`Whole or half days, ${days(s.employedHalfDays)} at the most.`}><input className={inputCls} autoFocus inputMode="decimal" value={f.paidDays} onChange={(e) => setF({ ...f, paidDays: e.target.value.replace(/[^\d.]/g, '') })} /></Field><Field label="Why" required><input className={inputCls} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Forgot to sign in on 4 December" maxLength={200} /></Field></FormModal>
}
function LineForm({ s, onChanged, onClose }: { s: Slip; onChanged: (r: Run) => void; onClose: () => void }) {
  const rates = useRates(), kinds = rates.data?.extras ?? {}, [f, setF] = useState({ type: '', amount: '', reason: '', label: '' }), k = kinds[f.type]
  const save = useSave<void, Run>({ path: `/payroll/slips/${s.id}/lines`, body: () => ({ type: f.type, amountPaise: toPaise(f.amount), reason: f.reason.trim(), ...filled({ label: f.label.trim() }) }), keys: [], done: (r) => { onChanged(r); onClose() } })
  return (
    <FormModal title={`Add an amount for ${s.name}`} onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={!!f.type && toPaise(f.amount) > 0 && f.reason.trim().length > 2} action={k?.kind === 'DEDUCTION' ? 'Take it off' : 'Add it'}>
      <Field label="What it is" required hint={k ? `${k.kind === 'EARNING' ? 'Added to the pay' : 'Taken off the pay'}${k.kind === 'EARNING' ? `, ${k.taxable ? 'with income tax' : 'without income tax'}, ${k.wages ? 'counted as wages for provident fund and ESI' : 'not counted for provident fund and ESI'}` : ''}.` : undefined}><Select value={f.type} onChange={(type) => setF({ ...f, type })} placeholder="Choose" options={Object.entries(kinds).map(([value, x]) => ({ value, label: x.label, hint: x.kind === 'EARNING' ? 'Added' : 'Taken off' }))} /></Field>
      <Field label="Amount, ₹" required><MoneyInput label="Amount in rupees" value={f.amount} onChange={(amount) => setF({ ...f, amount })} /></Field>
      {f.type.startsWith('OTHER') && <Field label="Name on the payslip"><input className={inputCls} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} maxLength={60} /></Field>}
      <Field label="Why" required><input className={inputCls} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Two extra nights in December" maxLength={200} /></Field>
      {f.type === 'GRATUITY' && <Notice>Work out the amount with your accountant. It is not worked out here.</Notice>}
    </FormModal>
  )
}
