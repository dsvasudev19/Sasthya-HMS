import type { GstStatus, MedicineTaxIssue, TaxCategory } from '@hms/billing-core/gst'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Search } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { ConfirmModal, Load, Notice } from '../../components/Load'
import Select from '../../components/Select'
import { HSN_HINT, HsnInput, hsnReady } from '../../components/TaxFields'
import { Button, Field } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { ISSUE, RATE_ISSUES, SCHEDULE_OPTIONS, taxText, treatmentInput, treatmentOptions, type ScheduleClass, type Treatment } from '../../lib/tax'
import { medName, Table } from './shared'

export interface GoodsTax { gstStatus: GstStatus; goodsRates: number[]; nilMedicines: string[]; rules: { ratePercent: number; effectiveFrom: string; effectiveTo: string | null; source: string; sourceUrl: string | null }[] }
export const useGoodsTax = () => useQuery({ queryKey: ['tax-options'], queryFn: () => api<GoodsTax>('/tax/options'), staleTime: 60_000 })
interface Row { id: string; name: string; strength: string | null; genericName: string | null; manufacturer: string | null; pricePaise: number; gstPercent: number; taxCategory: TaxCategory; hsnCode: string | null; scheduleClass: ScheduleClass; issues: MedicineTaxIssue[]; nilEntry: string | null }
interface Check { gstStatus: GstStatus; total: number; rows: Row[] }
type Group = 'all' | 'rate' | 'nil' | 'hsn' | 'schedule'
const GROUP: Record<Exclude<Group, 'all'>, MedicineTaxIssue[]> = { rate: RATE_ISSUES, nil: ['MAY_BE_NIL'], hsn: ['HSN_MISSING', 'HSN_INVALID', 'HSN_TOO_SHORT'], schedule: ['SCHEDULE_NOT_CHOSEN'] }
const PAGE = 100

export default function TaxCheck() {
  const q = useQuery({ queryKey: ['tax-check'], queryFn: () => api<Check>('/pharmacy/tax-check') })
  const options = useGoodsTax()
  return <Load q={q} what="the tax check">{(c) => <Load q={options} what="the GST rates">{(o) => <Worklist check={c} goods={o} />}</Load>}</Load>
}

/** Medicines whose rate, HSN code or schedule still needs a person. Nothing here is ever changed by the system. */
function Worklist({ check, goods }: { check: Check; goods: GoodsTax }) {
  const { can } = useAuth()
  const qc = useQueryClient()
  const write = can('pharmacy:write')
  const [group, setGroup] = useState<Group>('all')
  const [find, setFind] = useState('')
  const [shown, setShown] = useState(PAGE)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [tax, setTax] = useState<Treatment>('')
  const [hsn, setHsn] = useState('')
  const [schedule, setSchedule] = useState<ScheduleClass | ''>('')
  const [asking, setAsking] = useState(false)
  const [done, setDone] = useState(0)

  const inGroup = (r: Row, g: Group) => g === 'all' || r.issues.some((i) => GROUP[g].includes(i))
  const text = find.trim().toLowerCase()
  const rows = check.rows.filter((r) => inGroup(r, group) && (!text || `${r.name} ${r.genericName ?? ''}`.toLowerCase().includes(text)))
  const page = rows.slice(0, shown)
  const chosen = check.rows.filter((r) => picked.has(r.id))
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n })
  const allOnPage = page.length > 0 && page.every((r) => picked.has(r.id))

  const save = useMutation({
    mutationFn: async () => {
      const ids = chosen.map((r) => r.id), t = treatmentInput(tax)
      for (let i = 0; i < ids.length; i += 200) await api('/pharmacy/tax-check', { method: 'POST', body: JSON.stringify({ ids: ids.slice(i, i + 200), ...t, hsnCode: hsn || undefined, scheduleClass: schedule || undefined }) })
      return ids.length
    },
    onSuccess: (n) => { setDone(n); setAsking(false); setPicked(new Set()); setTax(''); setHsn(''); setSchedule('') },
    onSettled: () => { for (const k of ['tax-check', 'medicines']) void qc.invalidateQueries({ queryKey: [k] }) },
  })
  const tab = (g: Group, label: string) => {
    const n = check.rows.filter((r) => inGroup(r, g)).length
    return <button key={g} aria-pressed={group === g} onClick={() => { setGroup(g); setShown(PAGE) }} className={`rounded-full px-3.5 py-2 text-sm font-medium ring-1 focus-visible:ring-4 focus-visible:ring-brand-200 ${group === g ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white text-muted ring-line hover:text-ink'}`}>{label} {n}</button>
  }
  if (check.rows.length === 0) return (
    <div className="rounded-2xl bg-brand-50 p-8 text-center ring-1 ring-brand-100"><CheckCircle2 className="mx-auto mb-2 text-brand-700" /><p className="font-semibold">{check.total ? 'Every medicine has its GST, HSN code and schedule' : 'No medicines yet'}</p><p className="text-sm text-muted">{check.total ? `${check.total} medicines checked against today's rates.` : 'Add or import medicines and they are checked here.'}</p></div>
  )
  return (
    <div className="space-y-4">
      {check.gstStatus === 'NOT_SET' && <Notice tone="red" title="No GSTIN is set">Medicine bills are going out as plain receipts with no GST. The owner or an admin sets this under Settings, Hospital profile.</Notice>}
      {check.gstStatus === 'UNREGISTERED' && <Notice>This hospital is marked as not registered for GST, so no GST is charged. The rates are still worth keeping right for the day it registers.</Notice>}
      <details className="rounded-xl bg-surface px-4 py-3 text-sm ring-1 ring-line">
        <summary className="cursor-pointer font-medium">GST rates in force today: {goods.goodsRates.map((r) => `${r}%`).join(', ')}, and nil for {goods.nilMedicines.length} named medicines</summary>
        <ul className="mt-2 space-y-1.5 text-xs text-muted">{goods.rules.map((r) => <li key={`${r.ratePercent}${r.effectiveFrom}`}><b className="text-ink">{r.ratePercent}%</b> from {fmtDate(r.effectiveFrom)}{r.effectiveTo ? ` to ${fmtDate(r.effectiveTo)}` : ''}. {r.sourceUrl ? <a className="underline" href={r.sourceUrl} target="_blank" rel="noopener noreferrer">{r.source}</a> : r.source}</li>)}</ul>
        <p className="mt-2 text-xs text-muted">Most medicines (HSN 3003 and 3004) are 5%. Nil: {goods.nilMedicines.join(', ')}.</p>
      </details>
      {done > 0 && <p role="status" className="rounded-xl bg-brand-50 px-4 py-3 text-sm font-medium text-brand-800">{done} {done === 1 ? 'medicine' : 'medicines'} updated. New sales use the change; old bills stay as they were.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {tab('all', 'All')}{tab('rate', 'GST rate')}{tab('nil', 'May be nil')}{tab('hsn', 'HSN code')}{tab('schedule', 'Schedule')}
        <label className="ml-auto flex min-w-56 items-center gap-2 rounded-full border border-line bg-white px-4 py-2 focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100"><Search size={15} className="text-muted" /><input className="w-full bg-transparent text-sm outline-none" placeholder="Find a medicine" aria-label="Find a medicine" value={find} onChange={(e) => { setFind(e.target.value); setShown(PAGE) }} /></label>
      </div>
      {write && (
        <div className="sticky top-0 z-10 grid items-end gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-line md:grid-cols-[1fr_1fr_1fr_auto]">
          <Field label="GST"><Select value={tax} onChange={setTax} placeholder="Leave as it is" options={treatmentOptions(goods.goodsRates, { goods: true })} /></Field>
          <Field label="HSN code"><HsnInput value={hsn} onChange={setHsn} placeholder="Leave as it is" /></Field>
          <Field label="Schedule, from the label"><Select value={schedule} onChange={(v) => setSchedule(v)} placeholder="Leave as it is" options={SCHEDULE_OPTIONS} /></Field>
          <Button disabled={!chosen.length || (!tax && !hsn && !schedule) || !hsnReady(hsn)} onClick={() => { save.reset(); setAsking(true) }}>Apply to {chosen.length || 'ticked'}</Button>
          <p className="text-xs text-muted md:col-span-4">{!hsnReady(hsn) ? HSN_HINT : 'Tick the medicines, choose what is right for all of them, then apply. The selling price never changes: it includes the GST.'}</p>
        </div>
      )}
      <Table head={[write ? '' : ' ', 'Medicine', 'Price', 'GST now', 'HSN', 'To settle']} empty={rows.length ? undefined : 'Nothing left in this list.'}>
        {write && page.length > 0 && <tr className="bg-surface/50"><td className="px-4 py-2"><input type="checkbox" aria-label="Tick all shown" checked={allOnPage} onChange={() => setPicked((s) => { const n = new Set(s); for (const r of page) if (allOnPage) n.delete(r.id); else n.add(r.id); return n })} /></td><td colSpan={5} className="px-4 py-2 text-xs text-muted">Tick all {page.length} shown{picked.size ? ` · ${picked.size} ticked` : ''}</td></tr>}
        {page.map((r) => (
          <tr key={r.id} className={picked.has(r.id) ? 'bg-brand-50' : 'hover:bg-surface/60'}>
            <td className="w-10 px-4 py-3">{write && <input type="checkbox" aria-label={`Tick ${medName(r)}`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} />}</td>
            <td className="px-4 py-3"><span className="font-semibold">{medName(r)}</span><span className="block text-xs text-muted">{[r.genericName, r.manufacturer].filter(Boolean).join(' · ') || 'No generic name'}</span></td>
            <td className="px-4 py-3">{rupees(r.pricePaise)}</td><td className="px-4 py-3 text-muted">{taxText(r)}</td><td className="px-4 py-3 text-muted">{r.hsnCode ?? '-'}</td>
            <td className="px-4 py-3"><span className="flex flex-wrap gap-1">{r.issues.map((i) => <span key={i} className={`rounded-full px-2.5 py-1 text-xs font-semibold ${RATE_ISSUES.includes(i) ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'}`}>{ISSUE[i]}{i === 'MAY_BE_NIL' && r.nilEntry ? `: ${r.nilEntry}` : ''}</span>)}</span></td>
          </tr>
        ))}
      </Table>
      {rows.length > shown && <Button variant="ghost" className="w-full" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, rows.length - shown)} more of {rows.length}</Button>}
      {asking && (
        <ConfirmModal title={`Change ${chosen.length} ${chosen.length === 1 ? 'medicine' : 'medicines'}?`} action="Yes, change" busy={save.isPending} error={save.error} onConfirm={() => save.mutate()} onClose={() => setAsking(false)}>
          <ul className="space-y-1">{tax && <li>GST: <b>{taxText(treatmentInput(tax)!)}</b></li>}{hsn && <li>HSN code: <b>{hsn}</b></li>}{schedule && <li>Schedule: <b>{SCHEDULE_OPTIONS.find((s) => s.value === schedule)!.label}</b></li>}</ul>
          <p className="max-h-32 overflow-y-auto rounded-xl bg-surface p-3 text-xs text-muted">{chosen.map(medName).join(', ')}</p>
          <p className="text-muted">Prices stay the same. Your name is recorded with this choice.</p>
        </ConfirmModal>
      )}
    </div>
  )
}
