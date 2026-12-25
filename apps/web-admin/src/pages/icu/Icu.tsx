import { DOSE_UNITS, FIELD, type DoseUnit } from '@hms/clinical-safety/icu'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, BedDouble, Droplets, MonitorCheck, Target, Wind } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Kpi } from '../../components/charts'
import { Empty, Load, LoadError, Tabs } from '../../components/States'
import { PageHeader } from '../../components/ui'
import { api } from '../../lib/api'
import { dr, inWords, minutesFrom, unansweredFor, type AlertInfo } from '../ipd/care'
import { crossedText } from '../ipd/Observations'
import { signed, when, type Person } from './shared'
import Setup from './Setup'

interface Value { value: number | null; choice: string | null; at: string; fromCuff?: boolean; out: boolean }
interface OnBoard {
  id: string; admissionNo: string; patient: Person; doctorName: string | null; bed: string | null; icuDay: number | null; values: Record<string, Value>; lastAt: string | null; late: boolean
  vent: { kind: string; label: string; day: number } | null; infusions: { id: string; name: string; dose: number | null; doseUnit: DoseUnit; rateMlH: number; orderStopped: boolean }[]; lines: { kind: string; label: string; day: number }[]
  balanceMl: number; outMl: number; alerts: AlertInfo[]; goalsOpen: number; waiting: number; score: { total: number | null; atLeast: number; toAt: string } | null
}
interface Board { now: string; beds: { id: string; code: string; ward: string; status: string; admissionId: string | null }[]; patients: OnBoard[]; stillRunning: OnBoard[]; may: { manage: boolean } }
const EMPTY: Record<string, string> = { AVAILABLE: 'Free', CLEANING: 'To be cleaned', MAINTENANCE: 'Out of service', OCCUPIED: 'Taken' }

function Reading({ p, k, label }: { p: OnBoard; k: string; label?: string }) {
  const v = p.values[k], f = FIELD.get(k)!, old = v && minutesFrom(v.at) > 180
  return <div className="min-w-0"><dt className="truncate text-xs text-muted">{label ?? f.short}</dt><dd title={v ? `${when(v.at)}${v.fromCuff ? ', worked out from the cuff' : ''}` : 'Nothing in the last 24 hours'} className={clsx('text-lg font-semibold tabular-nums', !v ? 'text-muted' : v.out ? 'text-red-700' : old && 'text-muted')}>{v ? `${f.decimals ? v.value?.toFixed(f.decimals) : v.value ?? v.choice}` : '-'}{v?.fromCuff && <span aria-hidden className="text-xs font-normal">c</span>}{v?.out && <span className="sr-only"> outside the limit</span>}</dd></div>
}
function Card({ p }: { p: OnBoard }) {
  const hot = p.alerts.some((a) => a.level === 4 || a.overdue), g = ['gcsE', 'gcsV', 'gcsM'].map((k) => p.values[k]?.choice), all = g.every((x) => x && x !== 'NT'), oldest = p.lines[0]
  return (
    <Link to={`/icu/${p.id}`} className={clsx('flex h-full flex-col gap-3 rounded-2xl bg-white p-4 text-sm outline-none transition hover:shadow-md focus-visible:ring-4 focus-visible:ring-brand-200', p.alerts.length ? (hot ? 'ring-2 ring-red-600' : 'ring-2 ring-amber-500') : 'ring-1 ring-line')}>
      <span><span className="flex items-baseline gap-2"><span className="truncate text-base font-semibold">{p.patient.fullName}</span><span className="ml-auto shrink-0 text-xs text-muted">{p.icuDay ? `ICU day ${p.icuDay}` : ''}</span></span><span className="block truncate text-xs text-muted">{p.bed} · {dr(p.doctorName)}</span></span>
      {p.alerts.map((a) => <span key={a.id} className={clsx('flex items-start gap-1.5 rounded-lg px-2.5 py-2 font-medium', hot ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900')}><AlertTriangle size={15} className="mt-0.5 shrink-0" /><span>{a.kind === 'LIMIT' ? (a.crossed ?? []).map(crossedText).join('. ') : `Early-warning score ${a.complete ? '' : 'at least '}${a.score}`}<span className="block text-xs font-normal">{unansweredFor(a.since)}</span></span></span>)}
      <dl className="grid grid-cols-4 gap-x-2 gap-y-1.5"><Reading p={p} k="pulse" /><Reading p={p} k="map" /><Reading p={p} k="spo2" /><Reading p={p} k="respRate" label="Resp" /><Reading p={p} k="temperatureC" /><Reading p={p} k="fio2" /><Reading p={p} k="lactate" /><div className="min-w-0"><dt className="text-xs text-muted">GCS</dt><dd className={clsx('text-lg font-semibold tabular-nums', !g.some(Boolean) && 'text-muted')} title={g.some(Boolean) ? `Eyes ${g[0] ?? '-'}, voice ${g[1] ?? '-'}, movement ${g[2] ?? '-'}` : undefined}>{all ? g.reduce((n, x) => n + Number(x), 0) : g.some(Boolean) ? <span className="text-sm">{g.map((x) => x ?? '-').join(' ')}</span> : '-'}</dd></div></dl>
      <span className="space-y-1 text-xs">
        {p.vent && <span className="flex items-center gap-1.5"><Wind size={13} className="shrink-0 text-muted" /><span className="truncate">{p.vent.label}, day {p.vent.day}</span></span>}
        {p.infusions.map((i) => <span key={i.id} className={clsx('flex items-center gap-1.5', i.orderStopped && 'font-semibold text-red-700')}><Droplets size={13} className="shrink-0 text-muted" /><span className="truncate">{i.name}: {i.rateMlH === 0 ? 'paused' : i.dose !== null ? `${i.dose} ${DOSE_UNITS[i.doseUnit].label}` : `${i.rateMlH} ml/h`}{i.orderStopped && ', order stopped'}</span></span>)}
        <span className="block text-muted">Balance today {signed(p.balanceMl)} ml{oldest ? ` · ${p.lines.length} ${p.lines.length === 1 ? 'line or tube' : 'lines and tubes'}, oldest day ${oldest.day}` : ''}{p.score ? ` · SOFA ${p.score.total ?? `${p.score.atLeast} or more`}` : ''}</span>
        {p.waiting > 0 && <span className="flex items-center gap-1.5 font-medium text-amber-800"><MonitorCheck size={13} className="shrink-0" />Device readings to check</span>}
        {p.goalsOpen > 0 && <span className="flex items-center gap-1.5 text-muted"><Target size={13} className="shrink-0" />{p.goalsOpen} {p.goalsOpen === 1 ? 'goal' : 'goals'} open</span>}
        <span className={clsx('block', p.late ? 'font-semibold text-red-700' : 'text-muted')}>{p.lastAt ? `Last entry ${when(p.lastAt)}${p.late ? `, ${inWords(minutesFrom(p.lastAt))} ago` : ''}` : 'Nothing written down yet'}</span>
      </span>
    </Link>
  )
}

export default function Icu() {
  const { branchId, can, hasFeature, isReadOnly } = useAuth(), [params, setParams] = useSearchParams(), on = hasFeature('icu') || isReadOnly('icu')
  const q = useQuery({ queryKey: ['ipd', 'icu-board', branchId], queryFn: () => api<Board>('/icu/board'), refetchInterval: 20_000, enabled: on && can('clinical:read') })
  const manage = can('icu:manage') && hasFeature('icu'), view = params.get('view') === 'setup' && manage ? 'setup' : 'board'
  if (!on) return <div className="mx-auto max-w-md py-16 text-center"><h1 className="text-lg font-semibold">Intensive care is not switched on</h1><p className="mt-2 text-sm text-muted">It is an extra module. Ask Swasthya support to switch it on for your hospital.</p></div>
  const b = q.data, waiting = b?.patients.filter((p) => p.alerts.length).length ?? 0, late = b?.patients.filter((p) => p.late).length ?? 0
  const wards = [...new Set(b?.beds.map((x) => x.ward) ?? [])]
  return (
    <div className="pb-6">
      <PageHeader title="Intensive care" sub="Every intensive care bed at a glance. Open a patient to write in the chart." />
      {manage && <div className="mb-4"><Tabs value={view} onChange={(v) => setParams(v === 'setup' ? { view: v } : {})} tabs={[{ key: 'board', label: 'Beds' }, { key: 'setup', label: 'Set-up' }]} /></div>}
      {view === 'setup' ? <Setup /> : !b ? <Load q={q} what="The board" /> : (
        <div className="space-y-6">
          {q.error && <LoadError error={q.error} retry={() => void q.refetch()} what="The newest state of the beds" />}
          {b.beds.length > 0 && <div className="grid grid-cols-2 gap-3 md:grid-cols-5"><Kpi label="Beds taken" value={`${b.patients.length} of ${b.beds.filter((x) => x.status !== 'MAINTENANCE').length}`} /><Kpi label="On a ventilator" value={b.patients.filter((p) => p.vent?.kind === 'INVASIVE').length} /><Kpi label="Alerts not answered" value={waiting} tone={waiting ? 'alert' : 'plain'} /><Kpi label="Charts late" value={late} tone={late ? 'alert' : 'plain'} /><Kpi label="Free beds" value={b.beds.filter((x) => x.status === 'AVAILABLE').length} /></div>}
          {b.stillRunning.length > 0 && <section className="rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-300"><h2 className="font-semibold">Left intensive care with something still running on the chart</h2><ul className="mt-1.5 space-y-1">{b.stillRunning.map((p) => <li key={p.id}><Link to={`/icu/${p.id}`} className="font-semibold underline">{p.patient.fullName}</Link>, {p.bed}: {[p.vent?.label, ...p.infusions.map((i) => i.name)].filter(Boolean).join(', ')}. End it on the chart if it was stopped.</li>)}</ul></section>}
          {!b.beds.length ? <div className="rounded-2xl bg-surface p-4"><Empty action={manage ? <button className="font-semibold text-brand-700 hover:underline" onClick={() => setParams({ view: 'setup' })}>Open the set-up</button> : undefined}><BedDouble className="mx-auto mb-2" />No bed is marked as intensive care yet. {manage ? 'Mark beds in the set-up, or add a ward of the type ICU under Inpatients.' : 'Your administrator can mark them.'}</Empty></div>
            : wards.map((w) => <section key={w} aria-label={w}><h2 className="mb-2 font-semibold">{w}</h2><ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{b.beds.filter((x) => x.ward === w).map((x) => { const p = b.patients.find((y) => y.id === x.admissionId); return <li key={x.id}>{p ? <Card p={p} /> : <div className="flex h-full min-h-20 items-center gap-3 rounded-2xl border border-dashed border-line p-4 text-sm text-muted"><BedDouble size={16} /><span><b className="text-ink">{x.code}</b><span className="block">{EMPTY[x.status] ?? x.status}</span></span></div>}</li> })}</ul></section>)}
        </div>
      )}
    </div>
  )
}
