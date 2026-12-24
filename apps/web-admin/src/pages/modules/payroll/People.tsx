import { useQuery, useQueryClient } from '@tanstack/react-query'
import { istDate } from '@hms/contracts'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../../auth'
import { useAsk } from '../../../components/Ask'
import Select from '../../../components/Select'
import { Empty, Load, MoneyInput, Notice, Pill, toPaise } from '../../../components/States'
import { Button, Fact, Field, inputCls, Modal, numCls, rowCls, SearchBox, Table, Toolbar } from '../../../components/ui'
import { api } from '../../../lib/api'
import { rupees } from '../../../lib/format'
import { Check, Choose, filled, fmtDate, FormModal, opts, useSave } from '../kit'
import { useRates } from './Rates'
import { month, OpenPdf, PAY_MODE } from './shared'

interface Profile { employeeNo: string; designation: string | null; branchId: string; gender: string | null; joinedOn: string; leftOn: string | null; pfMember: boolean; pfOnFull: boolean; epsMember: boolean; esiMember: boolean; ptState: string | null; tdsMode: string; tdsMonthlyPaise: number; earlierTaxYear: number | null; earlierTaxablePaise: number; earlierTdsPaise: number; uan: string | null; esiNo: string | null; payMode: string; bankName: string | null; ifsc: string | null; accountLast4: string | null; panLast4: string | null }
interface Person { id: string; name: string | null; roles: string[]; profile: Profile | null; monthlyPaise: number | null }
interface Full { id: string; name: string | null; profile: Profile | null; salaries: { id: string; effectiveFrom: string; components: { key: string; paise: number }[]; reason: string; setByName: string | null }[]; slips: { id: string; period: string; netPaise: number; run: { kind: string; status: string } }[] }
const roleText = (r: string) => r[0] + r.slice(1).toLowerCase().replace(/_/g, ' ')

export default function People() {
  const { me } = useAuth(), [search, setSearch] = useState(''), [open, setOpen] = useState<Person | null>(null), q = useQuery({ queryKey: ['payroll', 'people'], queryFn: () => api<Person[]>('/payroll/people') })
  return (
    <Load q={q} what="The staff list">{(all) => { const rows = all.filter((p) => `${p.name} ${p.profile?.employeeNo}`.toLowerCase().includes(search.toLowerCase())), todo = all.filter((p) => !p.profile || (p.monthlyPaise === null && !p.profile.leftOn)).length; return (
      <div>
        <Toolbar><SearchBox value={search} onChange={setSearch} placeholder="Name or employee number" label="Search staff" className="w-full sm:w-80" />{todo > 0 && <p className="text-sm text-muted">{todo} without payroll details or a salary: they are not paid here.</p>}</Toolbar>
        <Table label="People and salaries" minWidth={740} head={['Person', 'Employee no.', 'Joined', { label: 'Salary a month', right: true }, 'Paid by']} empty={!rows.length && <Empty>{search ? `Nobody matches "${search}".` : 'No staff yet.'}</Empty>}>
          {rows.map((p) => <tr key={p.id} className={rowCls} onClick={() => setOpen(p)}><td><button className="font-semibold text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); setOpen(p) }}>{p.name ?? 'No name'}</button>{p.id === me?.user.id && <span className="ml-2 text-xs text-muted">You</span>}<span className="block text-xs text-muted">{p.profile?.designation ?? p.roles.map(roleText).join(', ')}</span></td>{p.profile ? <><td>{p.profile.employeeNo}</td><td className="whitespace-nowrap">{fmtDate(p.profile.joinedOn)}{p.profile.leftOn && <span className="block text-xs text-muted">Left {fmtDate(p.profile.leftOn)}</span>}</td><td className={numCls}>{p.monthlyPaise === null ? <Pill className="bg-amber-100 text-amber-800">No salary</Pill> : rupees(p.monthlyPaise)}</td><td>{PAY_MODE[p.profile.payMode]}{p.profile.payMode === 'BANK' && <span className="block text-xs text-muted">{p.profile.accountLast4 ? `Account ending in ${p.profile.accountLast4}` : 'No account entered'}</span>}</td></> : <td colSpan={4} className="text-muted">Not on the payroll</td>}</tr>)}
        </Table>
        {open && <PersonModal p={open} onClose={() => setOpen(null)} />}
      </div>) }}</Load>
  )
}

function PersonModal({ p, onClose }: { p: Person; onClose: () => void }) {
  const { can, me } = useAuth(), rates = useRates(), go = useNavigate(), ask = useAsk(), qc = useQueryClient(), [act, setAct] = useState<'details' | 'salary' | null>(null), q = useQuery({ queryKey: ['payroll', 'person', p.id], queryFn: () => api<Full>(`/payroll/people/${p.id}`) })
  const labels = Object.fromEntries((rates.data?.rules[0]?.rules.components ?? rates.data?.suggested.rules.components ?? []).map((c) => [c.key, c.label])), mine = p.id === me?.user.id, write = can('payroll:write') && !mine
  if (act === 'details' && q.data) return <Details p={p} old={q.data.profile} onClose={() => setAct(null)} />
  if (act === 'salary' && q.data) return <Salary p={p} joinedOn={q.data.profile?.joinedOn} last={q.data.salaries[0]} onClose={() => setAct(null)} />
  return (
    <Modal title={p.name ?? 'Person'} size="lg" onClose={onClose}>
      <Load q={q} what="These details">{(d) => { const x = d.profile; return (
        <div className="space-y-5 text-sm">
          {mine && <Notice>Somebody else enters and changes your own pay.</Notice>}
          {!x ? <Empty action={write && <Button onClick={() => setAct('details')}>Put on the payroll</Button>}>{p.name} is not on the payroll.</Empty> : <>
            <div className="flex flex-wrap gap-2">{write && <><Button size="sm" variant="ghost" onClick={() => setAct('details')}>Change the details</Button><Button size="sm" variant={d.salaries.length ? 'ghost' : 'primary'} onClick={() => setAct('salary')}>{d.salaries.length ? 'New salary' : 'Enter the salary'}</Button>{x.leftOn && <Button size="sm" variant="ghost" onClick={() => void ask({ title: `Start the final settlement of ${p.name}?`, body: `Works out ${month(x.leftOn!.slice(0, 7))} up to ${fmtDate(x.leftOn)}. Add leave encashment, gratuity or notice pay on the next page. Wages are due within two working days of leaving.`, yes: 'Start it', run: async () => { const r = await api<{ id: string }>(`/payroll/people/${p.id}/final`, { method: 'POST' }); void qc.invalidateQueries({ queryKey: ['payroll'] }); go(`/payroll/runs/${r.id}`) } })}>Final settlement</Button>}</>}</div>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3"><Fact label="Employee number">{x.employeeNo}</Fact><Fact label="Joined">{fmtDate(x.joinedOn)}</Fact><Fact label="Last working day">{x.leftOn ? fmtDate(x.leftOn) : 'Works here'}</Fact><Fact label="Paid by">{PAY_MODE[x.payMode]}{x.payMode === 'BANK' ? (x.accountLast4 ? `, ${x.bankName ?? 'account'} ending in ${x.accountLast4}` : ', no account entered') : ''}</Fact><Fact label="Provident fund">{x.pfMember ? `Member${x.uan ? `, UAN ${x.uan}` : ', no UAN entered'}` : 'Not a member'}</Fact><Fact label="ESI">{x.esiMember ? `Covered${x.esiNo ? `, ${x.esiNo}` : ''}` : 'Not covered'}</Fact><Fact label="Profession tax">{x.ptState ?? 'None'}</Fact><Fact label="Income tax">{x.tdsMode === 'NONE' ? 'Not deducted' : x.tdsMode === 'FIXED' ? `${rupees(x.tdsMonthlyPaise)} a month, set by hand` : 'Worked out, new regime'}</Fact><Fact label="PAN">{x.panLast4 ? `Ends in ${x.panLast4}` : 'Not entered'}</Fact></dl>
            <div><h3 className="mb-2 font-semibold">Salary</h3>{d.salaries.length === 0 ? <p className="text-muted">Not entered yet.</p> : <ul className="space-y-2">{d.salaries.map((s, i) => <li key={s.id} className="rounded-xl p-3 ring-1 ring-line"><p className="flex justify-between gap-3 font-medium"><span>From {fmtDate(s.effectiveFrom)}{i === 0 && s.effectiveFrom > istDate() ? ' (to come)' : ''}</span><span className="tabular-nums">{rupees(s.components.reduce((a, c) => a + c.paise, 0))} a month</span></p><p className="text-muted">{s.components.map((c) => `${labels[c.key] ?? c.key} ${rupees(c.paise)}`).join(', ')}</p><p className="text-xs text-muted">{s.reason}. Entered by {s.setByName}</p></li>)}</ul>}</div>
            {d.slips.length > 0 && <div><h3 className="mb-2 font-semibold">Payslips</h3><ul className="space-y-2">{d.slips.map((s) => <li key={s.id} className="flex flex-wrap items-center gap-3"><span className="mr-auto">{month(s.period)}{s.run.kind === 'FINAL' && ', final settlement'}</span><span className="tabular-nums">{rupees(s.netPaise)}</span><OpenPdf path={`/payroll/slips/${s.id}/pdf`} /></li>)}</ul></div>}
          </>}
        </div>) }}</Load>
    </Modal>
  )
}

function Details({ p, old, onClose }: { p: Person; old: Profile | null; onClose: () => void }) {
  const { me, branchId } = useAuth(), rates = useRates(), states = (rates.data?.rules[0]?.rules.pt ?? []).map((s) => s.state), year = Number(istDate().slice(0, 4)) - (istDate().slice(5, 7) < '04' ? 1 : 0)
  const [f, setF] = useState({ employeeNo: old?.employeeNo ?? '', designation: old?.designation ?? '', gender: old?.gender ?? '', joinedOn: old?.joinedOn ?? '', leftOn: old?.leftOn ?? '', branchId: old?.branchId ?? (branchId === 'all' ? me?.branches[0]?.id ?? '' : branchId), ptState: old?.ptState ?? '', tdsMode: old?.tdsMode ?? 'NONE', uan: old?.uan ?? '', esiNo: old?.esiNo ?? '', payMode: old?.payMode ?? 'BANK', bankName: old?.bankName ?? '', ifsc: old?.ifsc ?? '', account: '', pan: '' })
  const [b, setB] = useState({ pfMember: old?.pfMember ?? false, pfOnFull: old?.pfOnFull ?? false, epsMember: old?.epsMember ?? false, esiMember: old?.esiMember ?? false }), [m, setM] = useState({ tds: old ? String(old.tdsMonthlyPaise / 100) : '', earlierPay: old ? String(old.earlierTaxablePaise / 100) : '', earlierTds: old ? String(old.earlierTdsPaise / 100) : '' }), [again, setAgain] = useState('')
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }), estimate = f.tdsMode === 'ESTIMATE'
  const save = useSave({
    path: `/payroll/people/${p.id}`, method: 'PUT', keys: ['payroll'], said: 'Saved', done: onClose,
    body: () => ({ ...filled(f), ...b, pfOnFull: b.pfMember && b.pfOnFull, epsMember: b.pfMember && b.epsMember, tdsMonthlyPaise: f.tdsMode === 'FIXED' ? toPaise(m.tds) : 0, ...(estimate && (toPaise(m.earlierPay) || toPaise(m.earlierTds)) ? { earlierTaxYear: old?.earlierTaxYear ?? year, earlierTaxablePaise: toPaise(m.earlierPay), earlierTdsPaise: toPaise(m.earlierTds) } : {}) }),
  })
  const mismatch = !!f.account && f.account !== again
  return (
    <FormModal title={`Payroll details of ${p.name}`} size="xl" onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={!!f.employeeNo.trim() && !!f.joinedOn && !mismatch} action="Save the details">
      <div className="grid gap-3 sm:grid-cols-3"><Field label="Employee number" required><input className={inputCls} autoFocus value={f.employeeNo} onChange={up('employeeNo')} maxLength={20} /></Field><Field label="Designation"><input className={inputCls} value={f.designation} onChange={up('designation')} placeholder={p.roles.map(roleText).join(', ')} maxLength={60} /></Field>{(me?.branches.length ?? 0) > 1 && <Field label="Branch"><Select value={f.branchId} onChange={(v) => setF({ ...f, branchId: v })} options={me!.branches.map((x) => ({ value: x.id, label: x.name }))} /></Field>}<Field label="First working day" required><input type="date" className={inputCls} value={f.joinedOn} onChange={up('joinedOn')} /></Field><Field label="Last working day" hint="Only when the person leaves."><input type="date" className={inputCls} value={f.leftOn} onChange={up('leftOn')} /></Field></div>
      <h3 className="border-t border-line pt-4 font-semibold">How the salary is paid</h3>
      <Field label="Paid by" group><Choose label="Paid by" value={f.payMode} onChange={(payMode) => setF({ ...f, payMode })} options={opts(PAY_MODE)} /></Field>
      {f.payMode === 'BANK' && <><div className="grid gap-3 sm:grid-cols-2"><Field label="Account number" hint={old?.accountLast4 ? `On record: ends in ${old.accountLast4}. Type here only to change it.` : undefined}><input className={inputCls} inputMode="numeric" autoComplete="off" value={f.account} onChange={(e) => setF({ ...f, account: e.target.value.replace(/\D/g, '').slice(0, 18) })} /></Field><Field label="Account number again" error={mismatch && again.length >= f.account.length ? 'The two numbers are not the same' : null}><input className={inputCls} inputMode="numeric" autoComplete="off" disabled={!f.account} value={again} onChange={(e) => setAgain(e.target.value.replace(/\D/g, '').slice(0, 18))} onPaste={(e) => e.preventDefault()} /></Field><Field label="IFSC"><input className={inputCls} value={f.ifsc} onChange={(e) => setF({ ...f, ifsc: e.target.value.toUpperCase().slice(0, 11) })} placeholder="ABCD0123456" /></Field><Field label="Bank"><input className={inputCls} value={f.bankName} onChange={up('bankName')} maxLength={80} /></Field></div><p className="text-muted">The number is kept sealed. It comes out only in the bank transfer sheet.</p></>}
      <h3 className="border-t border-line pt-4 font-semibold">Provident fund and ESI</h3>
      <div className="grid gap-2 sm:grid-cols-2"><Check checked={b.pfMember} onChange={(pfMember) => setB({ ...b, pfMember })}>Provident fund member</Check><Check checked={b.esiMember} onChange={(esiMember) => setB({ ...b, esiMember })}>Covered by ESI</Check>{b.pfMember && <><Check checked={b.epsMember} onChange={(epsMember) => setB({ ...b, epsMember })}>In the pension scheme</Check><Check checked={b.pfOnFull} onChange={(pfOnFull) => setB({ ...b, pfOnFull })}>Pays on the full wages, above the ceiling</Check></>}</div>
      <div className="grid gap-3 sm:grid-cols-2">{b.pfMember && <Field label="UAN" hint="12 digits"><input className={inputCls} inputMode="numeric" value={f.uan} onChange={(e) => setF({ ...f, uan: e.target.value.replace(/\D/g, '').slice(0, 12) })} /></Field>}{b.esiMember && <Field label="ESI number"><input className={inputCls} inputMode="numeric" value={f.esiNo} onChange={(e) => setF({ ...f, esiNo: e.target.value.replace(/\D/g, '').slice(0, 17) })} /></Field>}</div>
      <h3 className="border-t border-line pt-4 font-semibold">Tax</h3>
      <div className="grid gap-3 sm:grid-cols-3"><Field label="Profession tax of"><Select value={f.ptState} onChange={(ptState) => setF({ ...f, ptState })} options={[{ value: '', label: 'No State' }, ...[...new Set([...states, ...(f.ptState ? [f.ptState] : [])])].map((s) => ({ value: s, label: s }))]} /></Field><Field label="Sex" hint="Some States have other rates for women."><Select value={f.gender} onChange={(gender) => setF({ ...f, gender })} options={[{ value: '', label: 'Not entered' }, { value: 'FEMALE', label: 'Female' }, { value: 'MALE', label: 'Male' }]} /></Field><Field label="PAN" hint={old?.panLast4 ? `On record: ends in ${old.panLast4}` : undefined}><input className={inputCls} autoComplete="off" value={f.pan} onChange={(e) => setF({ ...f, pan: e.target.value.toUpperCase().slice(0, 10) })} /></Field></div>
      <Field label="Income tax" group><Choose label="Income tax" value={f.tdsMode} onChange={(tdsMode) => setF({ ...f, tdsMode })} options={[{ value: 'NONE', label: 'Not deducted' }, { value: 'ESTIMATE', label: 'Work it out' }, { value: 'FIXED', label: 'Fixed by the accountant' }]} /></Field>
      {f.tdsMode === 'FIXED' && <Field label="Each month, ₹" required><MoneyInput label="Income tax each month in rupees" value={m.tds} onChange={(tds) => setM({ ...m, tds })} /></Field>}
      {estimate && <><p className="text-muted">For the new regime. For the old regime, or with other income, choose the accountant’s own figure.</p><div className="grid gap-3 sm:grid-cols-2"><Field label="Paid earlier this tax year, ₹" hint="By another employer, or before payroll began here."><MoneyInput label="Paid earlier this tax year in rupees" value={m.earlierPay} onChange={(earlierPay) => setM({ ...m, earlierPay })} /></Field><Field label="Tax already deducted on it, ₹"><MoneyInput label="Tax already deducted in rupees" value={m.earlierTds} onChange={(earlierTds) => setM({ ...m, earlierTds })} /></Field></div></>}
    </FormModal>
  )
}

function Salary({ p, joinedOn, last, onClose }: { p: Person; joinedOn?: string; last?: Full['salaries'][number]; onClose: () => void }) {
  const rates = useRates(), parts = rates.data?.rules[0]?.rules.components ?? []
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries((last?.components ?? []).map((c) => [c.key, String(c.paise / 100)]))), [from, setFrom] = useState(last ? `${istDate().slice(0, 7)}-01` : joinedOn ?? ''), [reason, setReason] = useState('')
  const list = parts.map((c) => ({ key: c.key, paise: toPaise(v[c.key] ?? '') })).filter((c) => c.paise > 0), total = list.reduce((a, c) => a + c.paise, 0), wages = list.filter((c) => parts.find((x) => x.key === c.key)?.countsAsWages).reduce((a, c) => a + c.paise, 0)
  const save = useSave<void, { monthsAlreadyPaid: number }>({ path: `/payroll/people/${p.id}/salary`, body: () => ({ effectiveFrom: from, components: list, reason: reason.trim() }), keys: ['payroll'], said: (r) => (r.monthsAlreadyPaid ? `Saved. The difference for ${r.monthsAlreadyPaid} paid ${r.monthsAlreadyPaid === 1 ? 'month' : 'months'} comes with the next payroll` : 'Salary saved'), done: onClose })
  return (
    <FormModal title={`${last ? 'New salary' : 'Salary'} of ${p.name}`} size="lg" onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={!!from && total > 0 && reason.trim().length > 2} action="Save the salary">
      {!parts.length && <Notice>Confirm the pay parts under Pay parts and rates first.</Notice>}
      <div className="grid gap-3 sm:grid-cols-2">{parts.map((c) => <Field key={c.key} label={`${c.label}, ₹ a month`}><MoneyInput label={`${c.label}, rupees a month`} value={v[c.key] ?? ''} onChange={(x) => setV({ ...v, [c.key]: x })} /></Field>)}</div>
      <p className="flex flex-wrap justify-between gap-3 rounded-xl bg-surface px-4 py-3"><span className="font-semibold">Together {rupees(total)} a month</span><span className="text-muted">{total > 0 && `${Math.round((wages / total) * 100)}% of it counts as wages`}</span></p>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="From" required hint="A day in a month already paid brings arrears."><input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="Reason" required><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={last ? 'Yearly increase' : 'Appointment letter'} maxLength={200} /></Field></div>
    </FormModal>
  )
}
