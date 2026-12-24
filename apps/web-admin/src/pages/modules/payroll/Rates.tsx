import { useQuery } from '@tanstack/react-query'
import { istDate } from '@hms/contracts'
import type { PayrollRules } from '@hms/billing-core/payroll'
import { Plus, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useAuth } from '../../../auth'
import Select from '../../../components/Select'
import { Load, Notice, Problem } from '../../../components/States'
import { Button, Fact, Field, inputCls } from '../../../components/ui'
import { api } from '../../../lib/api'
import { rupees } from '../../../lib/format'
import { Check, fmtDate, fmtWhen, useSave } from '../kit'
import { Hundredths } from './shared'

interface Rule { id: string; effectiveFrom: string; rules: PayrollRules; note: string; confirmedByName: string | null; confirmedAt: string }
interface Answer { rules: Rule[]; suggested: { effectiveFrom: string; rules: PayrollRules; sources: { about: string; source: string }[] }; extras: Record<string, { label: string; kind: 'EARNING' | 'DEDUCTION'; wages: boolean; taxable: boolean }> }
export const useRates = () => useQuery({ queryKey: ['payroll', 'rules'], queryFn: () => api<Answer>('/payroll/rules'), staleTime: 60_000 })
const LEAVE: Record<string, string> = { CASUAL: 'Casual leave', SICK: 'Sick leave', EARNED: 'Earned leave', OTHER: 'Other leave' }

export default function Rates() {
  const { can } = useAuth(), q = useRates(), [editing, setEditing] = useState(false)
  return (
    <Load q={q} what="The rates">{(d) => {
      const now = d.rules.find((r) => r.effectiveFrom <= istDate()) ?? d.rules[0]
      if (editing || (!now && can('payroll:write'))) return <RatesForm d={d} from={now} onDone={() => setEditing(false)} />
      if (!now) return <Notice>Nobody has confirmed the rates yet.</Notice>
      const r = now.rules, pct = (bp: number) => `${bp / 100}%`
      return (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center gap-3"><p className="mr-auto">In force from <span className="font-semibold">{fmtDate(now.effectiveFrom)}</span>. Confirmed by {now.confirmedByName}, {fmtWhen(now.confirmedAt)}. <span className="text-muted">{now.note}</span></p>{can('payroll:write') && <Button onClick={() => setEditing(true)}>Enter new rates</Button>}</div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Box title="Pay parts"><ul className="space-y-1.5">{r.components.map((c) => <li key={c.key} className="flex justify-between gap-3"><span>{c.label}</span><span className="text-right text-muted">{c.countsAsWages ? 'counts as wages' : 'not wages'}{c.taxable ? '' : ', no income tax'}</span></li>)}</ul><p className="mt-3 text-muted">Pay that is not wages counts only up to {pct(r.excludedShareBp)} of the total. Leave without pay: {r.unpaidLeave.map((l) => LEAVE[l]!.toLowerCase()).join(', ') || 'none'}.</p></Box>
            <Box title="Provident fund and ESI"><dl className="grid grid-cols-2 gap-4"><Fact label="Provident fund">{pct(r.pf.employeeBp)} each, up to {rupees(r.pf.ceilingPaise)}</Fact><Fact label="Pension part">{pct(r.pf.epsBp)}, up to {rupees(r.pf.epsCeilingPaise)}</Fact><Fact label="Insurance, administration">{pct(r.pf.edliBp)} and {pct(r.pf.adminBp)}, at least {rupees(r.pf.adminMinPaise)}</Fact><Fact label="ESI">{pct(r.esi.employeeBp)} and {pct(r.esi.employerBp)}, up to {rupees(r.esi.ceilingPaise)}</Fact></dl></Box>
            <Box title="Income tax">{r.tds.taxYear && <p className="mb-2 text-muted">Year from 1 April {r.tds.taxYear}</p>}<ul className="space-y-1">{r.tds.slabs.map((s) => <li key={s.abovePaise} className="flex justify-between"><span>Above {rupees(s.abovePaise)}</span><span className="tabular-nums">{pct(s.bp)}</span></li>)}</ul><p className="mt-3 text-muted">Standard deduction {rupees(r.tds.standardDeductionPaise)}. No tax up to {rupees(r.tds.rebateLimitPaise)}. Cess {pct(r.tds.cessBp)}.</p></Box>
            <Box title="Profession tax">{r.pt.length === 0 ? <p className="text-muted">No State is entered.</p> : r.pt.map((p) => <div key={p.state} className="mb-3 last:mb-0"><p className="font-medium">{p.state}</p>{p.slabs.map((s, i) => <p key={i} className="flex justify-between gap-3 text-muted"><span>{s.fromPaise % 100 === 1 ? `Above ${rupees(s.fromPaise - 1)}` : `From ${rupees(s.fromPaise)}`}{s.gender !== 'ANY' && `, ${s.gender === 'MALE' ? 'men' : 'women'}`}</span><span className="tabular-nums">{rupees(s.monthlyPaise)}{s.februaryPaise !== s.monthlyPaise && `, February ${rupees(s.februaryPaise)}`}</span></p>)}</div>)}</Box>
          </div>
          {d.rules.length > 1 && <Box title="All rates on record"><ul className="space-y-1.5">{d.rules.map((x) => <li key={x.id}>From {fmtDate(x.effectiveFrom)}, confirmed by {x.confirmedByName} on {fmtDate(x.confirmedAt)}<span className="block text-xs text-muted">{x.note}</span></li>)}</ul></Box>}
        </div>
      )
    }}</Load>
  )
}
const Box = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => <section className="rounded-2xl p-5 ring-1 ring-line"><div className="mb-3 flex items-center gap-3"><h2 className="mr-auto font-semibold">{title}</h2>{action}</div>{children}</section>
const Bin = ({ label, onClick }: { label: string; onClick: () => void }) => <button type="button" aria-label={label} title={label} onClick={onClick} className="rounded-lg p-2.5 text-muted hover:bg-surface hover:text-ink"><Trash2 size={16} /></button>
const Source = ({ list }: { list: { about: string; source: string }[] }) => <details className="mt-3 text-xs text-muted"><summary className="cursor-pointer font-medium text-brand-700">Where these figures come from</summary><ul className="mt-2 list-disc space-y-1 pl-4">{list.map((s) => <li key={s.about}><span className="font-medium text-ink">{s.about}.</span> {s.source}</li>)}</ul></details>

function RatesForm({ d, from, onDone }: { d: Answer; from?: Rule; onDone: () => void }) {
  const first = !from
  const [r, setR] = useState<PayrollRules>(() => structuredClone(from?.rules ?? d.suggested.rules)), [eff, setEff] = useState(from ? `${istDate().slice(0, 7)}-01` : d.suggested.effectiveFrom), [note, setNote] = useState(''), [sure, setSure] = useState(false)
  const save = useSave({ path: '/payroll/rules', body: () => ({ effectiveFrom: eff, rules: r, note: note.trim(), confirmed: sure }), keys: ['payroll'], said: 'Rates confirmed', done: onDone })
  const up = (f: (x: PayrollRules) => void) => { const n = structuredClone(r); f(n); setR(n) }, src = (...w: string[]) => d.suggested.sources.filter((s) => w.some((k) => s.about.includes(k)))
  const H = ({ label, get, set, unit, hint }: { label: string; get: number; set: (x: PayrollRules, v: number) => void; unit?: string; hint?: string }) => <Field label={label} hint={hint}><Hundredths value={get} onChange={(v) => up((x) => set(x, v))} suffix={unit} /></Field>
  return (
    <form className="space-y-5 text-sm" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <Notice title="For your accountant to check">{first ? 'These figures are a starting point, taken from the sources named under each part. They are not used until somebody confirms them here.' : 'Change what is new. The rates before this day stay as they are, for the months they belong to.'}</Notice>
      <Box title="Pay parts" action={<Button type="button" size="sm" variant="ghost" onClick={() => up((x) => { x.components.push({ key: '', label: '', countsAsWages: true, taxable: true }) })}><Plus size={14} /> Add a part</Button>}>
        <div className="space-y-3">{r.components.map((c, i) => <div key={i} className="grid items-center gap-2 border-b border-line pb-3 last:border-0 last:pb-0 md:grid-cols-[1fr_auto_auto_auto]"><input className={inputCls} aria-label={`Pay part ${i + 1}`} value={c.label} maxLength={60} onChange={(e) => up((x) => { const y = x.components[i]!; y.label = e.target.value; if (!from?.rules.components.some((o) => o.key === c.key) && !d.suggested.rules.components.some((o) => o.key === c.key)) y.key = e.target.value.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^[^A-Z]+/, '').slice(0, 24) })} />
          <Tick label="Counts as wages" on={c.countsAsWages} set={(v) => up((x) => { x.components[i]!.countsAsWages = v })} /><Tick label="Income tax applies" on={c.taxable} set={(v) => up((x) => { x.components[i]!.taxable = v })} />{r.components.length > 1 ? <Bin label={`Remove ${c.label || 'this part'}`} onClick={() => up((x) => { x.components.splice(i, 1) })} /> : <span />}</div>)}</div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">{H({ label: 'Pay that is not wages counts up to', get: r.excludedShareBp, set: (x, v) => { x.excludedShareBp = v }, unit: '%', hint: 'What is above this share is added back to wages.' })}{H({ label: 'Point out deductions above', get: r.deductionCapBp, set: (x, v) => { x.deductionCapBp = v }, unit: '%', hint: 'As a share of the wages.' })}</div>
        <Field label="Leave without pay" group className="mt-4"><div className="flex flex-wrap gap-2">{Object.entries(LEAVE).map(([k, l]) => <Tick key={k} label={l} on={r.unpaidLeave.includes(k)} set={(v) => up((x) => { x.unpaidLeave = v ? [...x.unpaidLeave, k] : x.unpaidLeave.filter((y) => y !== k) })} />)}</div></Field>
        <Source list={src('What counts as wages')} />
      </Box>
      <Box title="Provident fund">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {H({ label: 'Employee', get: r.pf.employeeBp, set: (x, v) => { x.pf.employeeBp = v }, unit: '%' })}{H({ label: 'Hospital', get: r.pf.employerBp, set: (x, v) => { x.pf.employerBp = v }, unit: '%' })}{H({ label: 'Wage ceiling, ₹', get: r.pf.ceilingPaise, set: (x, v) => { x.pf.ceilingPaise = v } })}{H({ label: 'Pension part', get: r.pf.epsBp, set: (x, v) => { x.pf.epsBp = v }, unit: '%' })}
          {H({ label: 'Pension ceiling, ₹', get: r.pf.epsCeilingPaise, set: (x, v) => { x.pf.epsCeilingPaise = v } })}{H({ label: 'Insurance', get: r.pf.edliBp, set: (x, v) => { x.pf.edliBp = v }, unit: '%' })}{H({ label: 'Administration', get: r.pf.adminBp, set: (x, v) => { x.pf.adminBp = v }, unit: '%' })}{H({ label: 'At least, ₹ a month', get: r.pf.adminMinPaise, set: (x, v) => { x.pf.adminMinPaise = v } })}
        </div><Source list={src('Provident fund', 'Pension')} />
      </Box>
      <Box title="ESI"><div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{H({ label: 'Employee', get: r.esi.employeeBp, set: (x, v) => { x.esi.employeeBp = v }, unit: '%' })}{H({ label: 'Hospital', get: r.esi.employerBp, set: (x, v) => { x.esi.employerBp = v }, unit: '%' })}{H({ label: 'Wage ceiling, ₹', get: r.esi.ceilingPaise, set: (x, v) => { x.esi.ceilingPaise = v } })}</div><Source list={src('ESI')} /></Box>
      <Box title="Profession tax" action={<Button type="button" size="sm" variant="ghost" onClick={() => up((x) => { x.pt.push({ state: '', slabs: [] }) })}><Plus size={14} /> Add a State</Button>}>
        {r.pt.length === 0 && <p className="text-muted">Add the State if it charges profession tax.</p>}
        <div className="space-y-5">{r.pt.map((p, i) => <div key={i} className="space-y-2"><div className="flex items-center gap-2"><input className={`${inputCls} max-w-xs font-medium`} aria-label={`State ${i + 1}`} placeholder="State" value={p.state} maxLength={40} onChange={(e) => up((x) => { x.pt[i]!.state = e.target.value })} /><Bin label={`Remove ${p.state || 'this State'}`} onClick={() => up((x) => { x.pt.splice(i, 1) })} /></div>
          {p.slabs.map((s, j) => <div key={j} className="grid grid-cols-2 items-end gap-2 md:grid-cols-[8rem_1fr_1fr_1fr_auto]"><Field label="For"><Select value={s.gender} onChange={(g) => up((x) => { x.pt[i]!.slabs[j]!.gender = g })} options={[{ value: 'ANY', label: 'Everybody' }, { value: 'MALE', label: 'Men' }, { value: 'FEMALE', label: 'Women' }]} /></Field>{H({ label: 'Salary from, ₹', get: s.fromPaise, set: (x, v) => { x.pt[i]!.slabs[j]!.fromPaise = v } })}{H({ label: 'A month, ₹', get: s.monthlyPaise, set: (x, v) => { x.pt[i]!.slabs[j]!.monthlyPaise = v } })}{H({ label: 'In February, ₹', get: s.februaryPaise, set: (x, v) => { x.pt[i]!.slabs[j]!.februaryPaise = v } })}<Bin label="Remove this step" onClick={() => up((x) => { x.pt[i]!.slabs.splice(j, 1) })} /></div>)}
          <Button type="button" size="sm" variant="quiet" onClick={() => up((x) => { x.pt[i]!.slabs.push({ gender: 'ANY', fromPaise: 0, monthlyPaise: 0, februaryPaise: 0 }) })}>Add a step</Button></div>)}</div>
        <Source list={src('Profession tax', 'Every other State')} />
      </Box>
      <Box title="Income tax">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4"><Field label="Year from 1 April"><input className={inputCls} inputMode="numeric" value={r.tds.taxYear || ''} onChange={(e) => up((x) => { x.tds.taxYear = Number(e.target.value.replace(/\D/g, '').slice(0, 4)) })} /></Field>{H({ label: 'Standard deduction, ₹', get: r.tds.standardDeductionPaise, set: (x, v) => { x.tds.standardDeductionPaise = v } })}{H({ label: 'No tax up to, ₹', get: r.tds.rebateLimitPaise, set: (x, v) => { x.tds.rebateLimitPaise = v } })}{H({ label: 'Largest rebate, ₹', get: r.tds.rebateMaxPaise, set: (x, v) => { x.tds.rebateMaxPaise = v } })}{H({ label: 'Cess', get: r.tds.cessBp, set: (x, v) => { x.tds.cessBp = v }, unit: '%' })}{H({ label: 'Surcharge starts at, ₹', get: r.tds.surchargeFromPaise, set: (x, v) => { x.tds.surchargeFromPaise = v }, hint: 'Above this, enter the tax by hand.' })}{H({ label: 'Without a PAN', get: r.tds.noPanBp, set: (x, v) => { x.tds.noPanBp = v }, unit: '%' })}</div>
        <div className="mt-4 space-y-2">{r.tds.slabs.map((s, i) => <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 sm:max-w-lg">{H({ label: 'Income above, ₹', get: s.abovePaise, set: (x, v) => { x.tds.slabs[i]!.abovePaise = v } })}{H({ label: 'Rate', get: s.bp, set: (x, v) => { x.tds.slabs[i]!.bp = v }, unit: '%' })}{r.tds.slabs.length > 1 ? <Bin label="Remove this step" onClick={() => up((x) => { x.tds.slabs.splice(i, 1) })} /> : <span />}</div>)}<Button type="button" size="sm" variant="quiet" onClick={() => up((x) => { x.tds.slabs.push({ abovePaise: 0, bp: 0 }) })}>Add a step</Button></div>
        <Source list={src('Income tax')} />
      </Box>
      <Box title="Confirm">
        <div className="grid gap-3 sm:grid-cols-[12rem_1fr]"><Field label="In force from" required hint="The first of a month."><input type="date" className={inputCls} value={eff} onChange={(e) => setEff(e.target.value)} /></Field><Field label="What was checked, and against what" required><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Checked with the notifications of September and November 2026" maxLength={500} /></Field></div>
        <div className="mt-3"><Check checked={sure} onChange={setSure}>I have checked every figure on this page for our hospital and State.</Check></div>
        <div className="mt-3 space-y-3"><Problem error={save.error} /><div className="flex flex-wrap gap-2"><Button type="submit" disabled={!sure || note.trim().length < 5 || save.isPending}>{save.isPending ? 'Please wait…' : 'Confirm these rates'}</Button>{!first && <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>}</div></div>
      </Box>
    </form>
  )
}
const Tick = ({ label, on, set }: { label: string; on: boolean; set: (v: boolean) => void }) => <label className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2"><input type="checkbox" className="size-4 accent-brand-700" checked={on} onChange={(e) => set(e.target.checked)} />{label}</label>
