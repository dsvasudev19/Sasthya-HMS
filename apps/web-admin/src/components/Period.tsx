import { istDate } from '@hms/contracts'
import { useSearchParams } from 'react-router-dom'
import { PRESETS, rangeOf, type Preset } from '../lib/period'
import Select from './Select'
import { inputCls } from './ui'

const YMD = /^\d{4}-\d{2}-\d{2}$/
/** The dates a report is for. They live in the page's address, so going back, reloading or sending the link shows the same report. */
export function usePeriod(standard: Preset = 'month') {
  const [params, setParams] = useSearchParams()
  const asked = params.get('period') as Preset | null, preset: Preset = asked && (asked === 'custom' || PRESETS.some((p) => p.value === asked)) ? asked : params.has('from') && params.has('to') ? 'custom' : standard
  const [f, t] = rangeOf(standard), a = params.get('from') ?? '', b = params.get('to') ?? ''
  const [from, to] = preset === 'custom' ? [YMD.test(a) ? a : f, YMD.test(b) ? b : t] : rangeOf(preset)
  const set = (v: Record<string, string>) => setParams((old) => { const n = new URLSearchParams(old); for (const k of ['period', 'from', 'to']) n.delete(k); for (const [k, x] of Object.entries(v)) n.set(k, x); return n }, { replace: true })
  return { preset, from, to, choose: (p: Preset) => set(p === standard ? {} : p === 'custom' ? { period: p, from, to } : { period: p }), between: (from: string, to: string) => set({ period: 'custom', from, to }) }
}

export default function Period({ p }: { p: ReturnType<typeof usePeriod> }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="w-52"><Select value={p.preset} onChange={p.choose} ariaLabel="Dates" options={[...PRESETS.map((x) => ({ value: x.value, label: x.label })), { value: 'custom' as const, label: 'Choose the dates' }]} /></div>
      {p.preset === 'custom' && <div className="flex items-center gap-2 text-sm"><input type="date" aria-label="From" className={`${inputCls} !w-40`} value={p.from} max={p.to} onChange={(e) => e.target.value && p.between(e.target.value, p.to)} /><span className="text-muted">to</span><input type="date" aria-label="To" className={`${inputCls} !w-40`} value={p.to} min={p.from} max={istDate()} onChange={(e) => e.target.value && p.between(p.from, e.target.value)} /></div>}
    </div>
  )
}
