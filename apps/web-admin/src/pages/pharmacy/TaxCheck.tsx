import { Empty, numCls, Pill, SearchBox, Table, toast } from '@hms/ui-web'
import type { GstStatus, MedicineTaxIssue, TaxCategory } from '@hms/billing-core/gst'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2 } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { ConfirmModal, Load, Notice } from '../../components/States'
import Select from '../../components/Select'
import { HSN_HINT, HsnInput, hsnReady } from '../../components/TaxFields'
import { Button, Field } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { useDebounced, usePaged } from '../../lib/paged'
import { ISSUE, RATE_ISSUES, SCHEDULE_OPTIONS, taxText, treatmentInput, treatmentOptions, type ScheduleClass, type Treatment } from '../../lib/tax'
import { medName } from './shared'

export interface GoodsTax { gstStatus: GstStatus; goodsRates: number[]; nilMedicines: string[]; rules: { ratePercent: number; effectiveFrom: string; effectiveTo: string | null; source: string; sourceUrl: string | null }[] }
export const useGoodsTax = () => useQuery({ queryKey: ['tax-options'], queryFn: () => api<GoodsTax>('/tax/options'), staleTime: 60_000 })
interface Row { id: string; name: string; strength: string | null; genericName: string | null; manufacturer: string | null; pricePaise: number; gstPercent: number; taxCategory: TaxCategory; hsnCode: string | null; scheduleClass: ScheduleClass; issues: MedicineTaxIssue[]; nilEntry: string | null }
interface Check { gstStatus: GstStatus; medicines: number; counts: Record<Group, number> }
type Group = 'all' | 'rate' | 'nil' | 'hsn' | 'schedule'

export default function TaxCheck() {
  const options = useGoodsTax()
  return <Load q={options} what="The GST rates">{(o) => <Worklist goods={o} />}</Load>
}

/** Medicines whose rate, HSN code or schedule still needs a person. Nothing here is ever changed by the system. */
function Worklist({ goods }: { goods: GoodsTax }) {
  const { can } = useAuth()
  const qc = useQueryClient()
  const write = can('pharmacy:write')
  const [group, setGroup] = useState<Group>('all')
  const [find, setFind] = useState('')
  // What is ticked is remembered with its name, so that it stays ticked from one page to the next.
  const [picked, setPicked] = useState<Map<string, Row>>(new Map())
  const [tax, setTax] = useState<Treatment>('')
  const [hsn, setHsn] = useState('')
  const [schedule, setSchedule] = useState<ScheduleClass | ''>('')
  const [asking, setAsking] = useState(false)

  const asked = useDebounced(find.trim())
  const list = usePaged<Row, Check>(['tax-check'], '/pharmacy/tax-check', { group: group === 'all' ? '' : group, q: asked }, { size: 50 })
  const page = list.rows ?? []
  const chosen = [...picked.values()]
  const toggle = (r: Row) => setPicked((s) => { const n = new Map(s); if (!n.delete(r.id)) n.set(r.id, r); return n })
  const allOnPage = page.length > 0 && page.every((r) => picked.has(r.id))

  const save = useMutation({
    mutationFn: async () => {
      const ids = chosen.map((r) => r.id), t = treatmentInput(tax)
      for (let i = 0; i < ids.length; i += 200) await api('/pharmacy/tax-check', { method: 'POST', body: JSON.stringify({ ids: ids.slice(i, i + 200), ...t, hsnCode: hsn || undefined, scheduleClass: schedule || undefined }) })
      return ids.length
    },
    onSuccess: (n) => { toast(`${n} ${n === 1 ? 'medicine' : 'medicines'} updated. New sales use the change; old bills stay as they were`); setAsking(false); setPicked(new Map()); setTax(''); setHsn(''); setSchedule('') },
    onSettled: () => { for (const k of ['tax-check', 'medicines']) void qc.invalidateQueries({ queryKey: [k] }) },
  })
  const check = list.data
  if (!check) return <Load q={list} what="The tax check" />
  const tab = (g: Group, label: string) => <button key={g} aria-pressed={group === g} onClick={() => setGroup(g)} className={`rounded-xl px-3.5 py-2 text-sm font-medium outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200 ${group === g ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-muted ring-line hover:text-ink'}`}>{label} <span className="tabular-nums">{check.counts[g]}</span></button>
  if (check.counts.all === 0) return (
    <div className="rounded-2xl bg-brand-50 p-8 text-center ring-1 ring-brand-100"><CheckCircle2 className="mx-auto mb-2 text-brand-700" /><p className="font-semibold">{check.medicines ? 'Every medicine has its GST, HSN code and schedule' : 'No medicines yet'}</p><p className="text-sm text-muted">{check.medicines ? `${check.medicines} medicines checked against today's rates.` : 'Add or import medicines and they are checked here.'}</p></div>
  )
  return (
    <div className="space-y-4">
      {check.gstStatus === 'NOT_SET' && <Notice tone="red" title="No GSTIN is set">Medicine bills are going out as plain receipts with no GST. The owner or an admin sets this under Settings, GST.</Notice>}
      {check.gstStatus === 'UNREGISTERED' && <Notice>This hospital is marked as not registered for GST, so no GST is charged. The rates are still worth keeping right for the day it registers.</Notice>}
      <details className="rounded-xl bg-surface px-4 py-3 text-sm ring-1 ring-line">
        <summary className="cursor-pointer font-medium">GST rates in force today: {goods.goodsRates.map((r) => `${r}%`).join(', ')}, and nil for {goods.nilMedicines.length} named medicines</summary>
        <ul className="mt-2 space-y-1.5 text-xs text-muted">{goods.rules.map((r) => <li key={`${r.ratePercent}${r.effectiveFrom}`}><b className="text-ink">{r.ratePercent}%</b> from {fmtDate(r.effectiveFrom)}{r.effectiveTo ? ` to ${fmtDate(r.effectiveTo)}` : ''}. {r.sourceUrl ? <a className="underline" href={r.sourceUrl} target="_blank" rel="noopener noreferrer">{r.source}</a> : r.source}</li>)}</ul>
        <p className="mt-2 text-xs text-muted">Most medicines (HSN 3003 and 3004) are 5%. Nil: {goods.nilMedicines.join(', ')}.</p>
      </details>
      <div className="flex flex-wrap items-center gap-2">
        {tab('all', 'All')}{tab('rate', 'GST rate')}{tab('nil', 'May be nil')}{tab('hsn', 'HSN code')}{tab('schedule', 'Schedule')}
        <SearchBox className="ml-auto" label="Find a medicine" placeholder="Find a medicine" value={find} onChange={setFind} />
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
      <Table label="Medicines to settle" minWidth={760} head={[{ label: '', sr: 'Tick', className: 'w-10' }, 'Medicine', { label: 'Price', right: true }, 'GST now', 'HSN', 'To settle']} empty={page.length ? undefined : <Empty>Nothing left in this list.</Empty>}>
        {write && page.length > 0 && <tr className="bg-surface/50"><td><input type="checkbox" aria-label="Tick all shown" checked={allOnPage} onChange={() => setPicked((s) => { const n = new Map(s); for (const r of page) if (allOnPage) n.delete(r.id); else n.set(r.id, r); return n })} /></td><td colSpan={5} className="text-xs text-muted">Tick all {page.length} shown{picked.size ? ` · ${picked.size} ticked` : ''}</td></tr>}
        {page.map((r) => (
          <tr key={r.id} className={picked.has(r.id) ? 'bg-brand-50' : 'hover:bg-surface/60'}>
            <td>{write && <input type="checkbox" aria-label={`Tick ${medName(r)}`} checked={picked.has(r.id)} onChange={() => toggle(r)} />}</td>
            <td><span className="font-medium">{medName(r)}</span><span className="block text-xs text-muted">{[r.genericName, r.manufacturer].filter(Boolean).join(' · ') || 'No generic name'}</span></td>
            <td className={numCls}>{rupees(r.pricePaise)}</td><td className="text-muted">{taxText(r)}</td><td className="text-muted">{r.hsnCode ?? '-'}</td>
            <td><span className="flex flex-wrap gap-1">{r.issues.map((i) => <Pill key={i} className={RATE_ISSUES.includes(i) ? 'bg-amber-50 text-amber-800' : 'bg-surface text-muted ring-1 ring-line'}>{ISSUE[i]}{i === 'MAY_BE_NIL' && r.nilEntry ? `: ${r.nilEntry}` : ''}</Pill>)}</span></td>
          </tr>
        ))}
      </Table>
      {list.pager}
      {asking && (
        <ConfirmModal title={`Change ${chosen.length} ${chosen.length === 1 ? 'medicine' : 'medicines'}?`} action="Yes, change" onConfirm={() => save.mutateAsync()} onClose={() => setAsking(false)}>
          <ul className="space-y-1">{tax && <li>GST: <b>{taxText(treatmentInput(tax)!)}</b></li>}{hsn && <li>HSN code: <b>{hsn}</b></li>}{schedule && <li>Schedule: <b>{SCHEDULE_OPTIONS.find((s) => s.value === schedule)!.label}</b></li>}</ul>
          <p className="max-h-32 overflow-y-auto rounded-xl bg-surface p-3 text-xs text-muted">{chosen.map(medName).join(', ')}</p>
          <p className="text-muted">Prices stay the same. Your name is recorded with this choice.</p>
        </ConfirmModal>
      )}
    </div>
  )
}
