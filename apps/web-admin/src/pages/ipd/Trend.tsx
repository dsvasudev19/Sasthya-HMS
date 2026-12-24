import type { Parameter } from '@hms/clinical-safety/news2'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { vitalsLine, when, type Score, type Vitals } from './care'

interface Point { id: string; at: string; vitals: Vitals; score: Score | null }
/** One lane per measurement over one shared clock, never two scales on one axis. `calm` is the range that scores nothing. */
const LANES: { key: 'score' | Parameter; label: string; unit?: string; min: number; max: number; calm?: [number, number]; calm2?: [number, number]; get: (p: Point) => number | undefined; low?: (p: Point) => number | undefined; h: number }[] = [
  { key: 'score', label: 'Score', min: 0, max: 12, get: (p) => (p.score && !['UNDER_16', 'PREGNANT'].includes(p.score.why ?? '') ? p.score.total ?? p.score.atLeast : undefined), h: 58 },
  { key: 'systolic', label: 'BP', unit: 'mmHg', min: 40, max: 200, calm: [111, 219], get: (p) => p.vitals.systolic, low: (p) => p.vitals.diastolic, h: 68 },
  { key: 'pulse', label: 'Pulse', unit: '/min', min: 40, max: 150, calm: [51, 90], get: (p) => p.vitals.pulse, h: 54 },
  { key: 'respRate', label: 'Breathing', unit: '/min', min: 5, max: 35, calm: [12, 20], get: (p) => p.vitals.respRate, h: 48 },
  { key: 'spo2', label: 'SpO₂', unit: '%', min: 80, max: 100, calm: [96, 100], calm2: [88, 92], get: (p) => p.vitals.spo2, h: 48 },
  { key: 'temperatureC', label: 'Temp', unit: '°C', min: 35, max: 41, calm: [36.1, 38], get: (p) => p.vitals.temperatureC, h: 48 },
]
const GAP = 10, L = 92, R = 46, FOOT = 24
const MARK = ['', 'fill-amber-500 stroke-amber-500', 'fill-orange-500 stroke-orange-500', 'fill-red-600 stroke-red-600'] as const

export default function Trend({ sets, noScore, days, onDays }: { sets: Point[]; noScore: boolean; days: number; onDays: (n: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(800), [on, setOn] = useState<number | null>(null)
  useEffect(() => { const el = box.current; if (!el) return; const o = new ResizeObserver(() => setW(Math.max(320, el.clientWidth))); o.observe(el); return () => o.disconnect() }, [])
  const pts = [...sets].sort((a, b) => a.at.localeCompare(b.at)), scale2 = pts.at(-1)?.score?.scale === 2
  const lanes = LANES.filter((l) => !(noScore && l.key === 'score') && pts.some((p) => l.get(p) !== undefined))
  if (!lanes.length) return null
  const t0 = new Date(pts[0]!.at).getTime(), t1 = Math.max(new Date(pts.at(-1)!.at).getTime(), t0 + 3 * 3_600_000)
  const x = (iso: string) => L + ((new Date(iso).getTime() - t0) / (t1 - t0)) * (W - L - R)
  const H = lanes.reduce((n, l) => n + l.h + GAP, 6) + FOOT
  // A tick on a round hour, few enough to read.
  const step = [1, 2, 3, 6, 12, 24, 48, 96, 168].find((h) => (t1 - t0) / 3_600_000 / h <= Math.max(3, W / 130))! * 3_600_000, first = Math.ceil((t0 + 19_800_000) / step) * step - 19_800_000
  const ticks: number[] = []; for (let t = first; t <= t1; t += step) ticks.push(t)
  const label = (t: number) => { const d = new Date(t); return d.getHours() === 0 || step >= 86_400_000 ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : d.toLocaleTimeString('en-IN', { hour: 'numeric' }) }
  const hover = (clientX: number) => { const r = box.current!.getBoundingClientRect(), px = clientX - r.left; let best = 0; pts.forEach((p, i) => { if (Math.abs(x(p.at) - px) < Math.abs(x(pts[best]!.at) - px)) best = i }); setOn(best) }
  const p = on !== null ? pts[on] : undefined
  const tops = lanes.map((_, i) => lanes.slice(0, i).reduce((n, l) => n + l.h + GAP, 10))
  return (
    <section className="rounded-2xl p-4 ring-1 ring-line">
      <div className="mb-2 flex flex-wrap items-center gap-2"><h2 className="mr-auto text-sm font-semibold">Trend</h2>
        <div className="flex gap-1" role="group" aria-label="Days to show">{[1, 3, 7, 14].map((d) => <button key={d} aria-pressed={days === d} onClick={() => onDays(d)} className={clsx('min-h-9 rounded-lg px-3 text-xs font-semibold', days === d ? 'bg-brand-700 text-white' : 'text-muted hover:bg-surface')}>{d === 1 ? '24 hours' : `${d} days`}</button>)}</div></div>
      <div ref={box} className="relative contain-inline-size" onMouseMove={(e) => hover(e.clientX)} onMouseLeave={() => setOn(null)}>
        <svg width={W} height={H} role="img" aria-label="Trend of the observations. The table below holds the same numbers." className="block max-w-full">
          {ticks.map((t) => { const X = L + ((t - t0) / (t1 - t0)) * (W - L - R); return <g key={t}><line x1={X} x2={X} y1={0} y2={H - FOOT} className="stroke-line" strokeDasharray="2 4" /><text x={X} y={H - 6} textAnchor="middle" className="fill-muted text-xs">{label(t)}</text></g> })}
          {lanes.map((l, i) => {
            const top = tops[i]!, shown = pts.filter((q) => l.get(q) !== undefined), max = Math.max(l.max, ...shown.map((q) => l.get(q)!)), min = Math.min(l.min, ...shown.map((q) => l.low?.(q) ?? l.get(q)!)), y = (n: number) => top + (1 - (n - min) / (max - min)) * l.h
            const calm = !noScore && (l.key === 'spo2' && scale2 ? l.calm2 : l.calm), last = shown.at(-1)!
            return (
              <g key={l.key}>
                <text x={0} y={top + l.h / 2 - 2} className="fill-ink text-xs font-semibold">{l.label}</text>{l.unit && <text x={0} y={top + l.h / 2 + 13} className="fill-muted text-xs">{l.unit}</text>}
                {calm && <rect x={L} width={W - L - R} y={y(Math.min(calm[1], max))} height={Math.max(2, y(Math.max(calm[0], min)) - y(Math.min(calm[1], max)))} className="fill-brand-50" />}
                <line x1={L} x2={W - R} y1={top + l.h} y2={top + l.h} className="stroke-line" />
                <text x={L - 6} y={top + 9} textAnchor="end" className="fill-muted text-[12px]">{max}</text><text x={L - 6} y={top + l.h} textAnchor="end" className="fill-muted text-[12px]">{min}</text>
                {!l.low && <path d={shown.map((q, n) => `${n ? 'L' : 'M'}${x(q.at)},${y(l.get(q)!)}`).join('')} fill="none" className="stroke-brand-600" strokeWidth={2} strokeLinejoin="round" />}
                {shown.map((q) => {
                  const v = l.get(q)!, lo = l.low?.(q), pt = l.key === 'score' ? (q.score!.level >= 4 ? 3 : q.score!.level >= 2 ? 2 : 0) : q.score?.points[l.key] ?? 0, cls = pt ? MARK[pt] : 'fill-brand-600 stroke-brand-600'
                  return <g key={q.id} className={cls}>{lo !== undefined && <line x1={x(q.at)} x2={x(q.at)} y1={y(v)} y2={y(lo)} strokeWidth={3} strokeLinecap="round" opacity={0.55} />}<circle cx={x(q.at)} cy={y(v)} r={p?.id === q.id ? 5.5 : 4} className="stroke-white dark:stroke-[var(--color-card)]" strokeWidth={1.5} /></g>
                })}
                <text x={W - R + 8} y={y(l.get(last)!) + 4} className="fill-ink text-xs font-semibold tabular-nums">{l.get(last)}{l.key === 'score' && last.score!.total === null ? '+' : ''}</text>
              </g>
            )
          })}
          {p && <line x1={x(p.at)} x2={x(p.at)} y1={0} y2={H - FOOT} className="stroke-slate-400" />}
        </svg>
        {p && <div className="pointer-events-none absolute top-0 z-10 w-60 rounded-xl bg-white p-3 text-xs shadow-xl ring-1 ring-line" style={{ left: Math.min(W - 245, x(p.at) + 12) > x(p.at) ? x(p.at) + 12 : x(p.at) - 252 }}><p className="font-semibold">{when(p.at)}{p.score && !noScore ? `: score ${p.score.total ?? `${p.score.atLeast} or more`}` : ''}</p><p className="mt-1 text-muted">{vitalsLine(p.vitals)}</p></div>}
      </div>
      <p className="mt-1 text-xs text-muted">{noScore ? 'Dots show each set of readings.' : 'The shaded band scores 0. Yellow, orange and red dots score 1, 2 and 3.'}</p>
    </section>
  )
}
