import { useMutation, useQuery } from '@tanstack/react-query'
import { istDate } from '@hms/contracts'
import { Download } from 'lucide-react'
import { useState } from 'react'
import { Kpi } from '../../components/charts'
import { LoadError, Loading, Problem } from '../../components/States'
import { Button, Field, inputCls, numCls, Table } from '../../components/ui'
import { api, downloadFile } from '../../lib/api'

interface Month { month: string; atStart: number; admissions: number; discharges: number; deaths: number; deathsWithin48h: number; atEnd: number; patientDays: number; occupancyPct: number | null; averageStay: number | null; turnover: number | null; births: number; stillBirths: number }
interface Stats { beds: number; months: Month[]; morbidity: { system: string; version: string; code: string; title: string; stays: number; deaths: number; visits: number; er: number }[]; uncodedStays: number; total: { admissions: number; discharges: number; deaths: number; patientDays: number; births: number; stillBirths: number; averageStay: number | null; turnover: number | null; deathRatePct: number | null } }
const name = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' })
export default function Statistics() {
  const now = istDate().slice(0, 7), [from, setFrom] = useState(`${now.slice(0, 4)}-01`), [to, setTo] = useState(now), q = `from=${from}&to=${to}`
  const { data: s, error, refetch } = useQuery({ queryKey: ['records', 'stats', from, to], queryFn: () => api<Stats>(`/records/statistics?${q}`), enabled: !!from && !!to })
  const csv = useMutation({ mutationFn: (table: 'census' | 'morbidity') => downloadFile(`/records/statistics.csv?table=${table}&${q}`, `${table}-${from}-to-${to}.csv`) })
  const v = (n: number | null, unit = '') => (n === null ? '-' : `${n}${unit}`)
  return (
    <div className="space-y-5"><div className="flex flex-wrap items-end gap-3"><Field label="From"><input type="month" className={inputCls} value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="To"><input type="month" className={inputCls} value={to} min={from} max={now} onChange={(e) => setTo(e.target.value)} /></Field><Button variant="ghost" disabled={!s || csv.isPending} onClick={() => csv.mutate('census')}><Download size={15} /> Months (CSV)</Button><Button variant="ghost" disabled={!s || csv.isPending} onClick={() => csv.mutate('morbidity')}><Download size={15} /> Diagnoses (CSV)</Button></div><Problem error={csv.error} />
      {error ? <LoadError error={error} retry={() => void refetch()} what="The statistics" /> : !s ? <Loading /> : <>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">{([['Admissions', v(s.total.admissions)], ['Discharges and deaths', v(s.total.discharges)], ['Average stay', v(s.total.averageStay, s.total.averageStay === 1 ? ' day' : ' days')], ['Bed turnover', v(s.total.turnover)], ['Deaths', `${s.total.deaths}${s.total.deathRatePct === null ? '' : ` (${s.total.deathRatePct}%)`}`], ['Births', `${s.total.births}${s.total.stillBirths ? `, ${s.total.stillBirths} still` : ''}`]] as const).map(([k, x]) => <Kpi key={k} label={k} value={x} />)}</div>
        <section><h2 className="mb-2 text-sm font-semibold">Month by month</h2><Table dense label="Month by month" minWidth={860} head={['Month', ...['At the start', 'Admitted', 'Left', 'Died', 'Died within 48 h', 'At the end', 'Patient days', 'Beds filled', 'Average stay', 'Turnover'].map((label) => ({ label, right: true }))]}>{s.months.map((m) => <tr key={m.month}><td className="whitespace-nowrap font-semibold">{name(m.month)}</td>{[m.atStart, m.admissions, m.discharges, m.deaths, m.deathsWithin48h, m.atEnd, m.patientDays, v(m.occupancyPct, '%'), v(m.averageStay), v(m.turnover)].map((x, i) => <td key={i} className={numCls}>{x}</td>)}</tr>)}</Table>
          <p className="mt-2 text-xs text-muted">Patient days: patients in the hospital at midnight, added up; a stay of one day counts as one. Average stay: days stayed by those who left, or died, in the month. Turnover: discharges and deaths for each of the {s.beds} beds in use today; earlier bed numbers are not kept.</p></section>
        <section><h2 className="mb-2 text-sm font-semibold">What patients were treated for</h2>{s.uncodedStays > 0 && <p className="mb-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">{s.uncodedStays} finished stay{s.uncodedStays > 1 ? 's are' : ' is'} not coded, so this list is not complete.</p>}{s.morbidity.length === 0 ? <p className="rounded-2xl bg-surface py-8 text-center text-sm text-muted">No coded diagnoses in these months.</p> : <Table label="Diagnoses" minWidth={640} head={['Code', 'Diagnosis', { label: 'Inpatients', right: true }, { label: 'Died', right: true }, { label: 'Visits', right: true }, { label: 'Emergency', right: true }]}>{s.morbidity.map((m) => <tr key={`${m.system}${m.code}`}><td className="px-4 py-2.5 font-mono text-xs font-bold text-brand-700">{m.code}</td><td className="px-4 py-2.5">{m.title}</td>{[m.stays, m.deaths, m.visits, m.er].map((x, i) => <td key={i} className="px-4 py-2.5 tabular-nums">{x}</td>)}</tr>)}</Table>}</section>
      </>}
    </div>
  )
}
