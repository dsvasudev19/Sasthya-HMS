import clsx from 'clsx'
import { useId, useLayoutEffect, useRef, useState } from 'react'

/** Small, dependency-free charts. Each one is an accessible SVG with a hover read-out, drawn in the colours of the theme in use. */

const PALETTE = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)', 'var(--chart-7)']
export const chartColor = (i: number) => PALETTE[i % PALETTE.length]!
const GRID = 'var(--color-line)', TEXT = 'var(--color-muted)', INK = 'var(--color-ink)', CARD = 'var(--chart-card)'

export interface Series { name: string; color?: string; values: number[]; dashed?: boolean }

/** Round steps from zero to just above the largest value. Counts of people or bills get whole steps: there is no half an appointment. */
function scale(top: number, whole: boolean) {
  const raw = Math.max(top, whole ? 1 : 0.0001) / 4, p = 10 ** Math.floor(Math.log10(raw)), n = raw / p
  let step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 && !whole ? 2.5 : n <= 5 ? 5 : 10) * p
  if (whole) step = Math.max(1, Math.round(step))
  const count = Math.max(1, Math.ceil(top / step - 1e-9))
  return { max: step * count, ticks: Array.from({ length: count + 1 }, (_, i) => i * step) }
}
/** The width the chart really has, so its text is never shrunk with the picture. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(640)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const see = () => setW(Math.max(220, Math.round(el.clientWidth)))
    see()
    if (typeof ResizeObserver === 'undefined') return
    const o = new ResizeObserver(see)
    o.observe(el)
    return () => o.disconnect()
  }, [])
  return [ref, w] as const
}

/** Area/line chart over a shared x axis (labels). Hover shows every series at that point. */
export function LineChart({ labels, series, height = 200, format = (n) => String(n), axis = format, area = true, onPick }: { labels: string[]; series: Series[]; height?: number; format?: (n: number) => string; /** A shorter way to write the numbers beside the lines. */ axis?: (n: number) => string; area?: boolean; /** A press on a point, to open what is behind it. */ onPick?: (i: number) => void }) {
  const id = useId()
  const [hover, setHover] = useState<number | null>(null)
  const [box, W] = useWidth()
  const all = series.flatMap((s) => s.values), { max, ticks } = scale(Math.max(0, ...all), all.every(Number.isInteger) && Math.max(0, ...all) < 1000)
  const H = height, padL = Math.max(24, Math.max(...ticks.map((t) => axis(t).length)) * 7 + 12), padR = 14, padT = 12, padB = 26
  const n = labels.length
  const x = (i: number) => padL + (n <= 1 ? (W - padL - padR) / 2 : (i / (n - 1)) * (W - padL - padR))
  const y = (v: number) => padT + (1 - v / max) * (H - padT - padB)
  const path = (vals: number[]) => vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')
  const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - padL) / 72))))
  const at = (clientX: number, el: Element) => { const r = el.getBoundingClientRect(); return Math.max(0, Math.min(n - 1, Math.round(((clientX - r.left - padL) / (W - padL - padR)) * (n - 1)))) }
  return (
    <div className="relative" ref={box}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className={clsx('block max-w-full', onPick && 'cursor-pointer')} role="img" aria-label={series.map((s) => s.name).join(', ')} onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => setHover(at(e.clientX, e.currentTarget))} onClick={onPick && ((e) => onPick(at(e.clientX, e.currentTarget)))}>
        <defs>{series.map((s, i) => <linearGradient key={i} id={`${id}-${i}`} x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor={s.color ?? chartColor(i)} stopOpacity="0.2" /><stop offset="100%" stopColor={s.color ?? chartColor(i)} stopOpacity="0" /></linearGradient>)}</defs>
        {ticks.map((t, i) => <g key={i}><line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke={GRID} /><text x={padL - 8} y={y(t) + 4} textAnchor="end" fontSize="12" fill={TEXT}>{axis(t)}</text></g>)}
        {labels.map((l, i) => (i % step === 0 && (n - 1 - i >= step * 0.6 || i === n - 1)) && <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'} fontSize="12" fill={TEXT}>{l}</text>)}
        {area && n > 1 && series.slice(0, 1).map((s, i) => <path key={i} d={`${path(s.values)} L${x(n - 1)},${y(0)} L${x(0)},${y(0)} Z`} fill={`url(#${id}-${i})`} />)}
        {series.map((s, i) => n === 1 ? <circle key={i} cx={x(0)} cy={y(s.values[0] ?? 0)} r="4" fill={s.color ?? chartColor(i)} /> : <path key={i} d={path(s.values)} fill="none" stroke={s.color ?? chartColor(i)} strokeWidth="2" strokeDasharray={s.dashed ? '5 4' : undefined} strokeLinejoin="round" strokeLinecap="round" />)}
        {hover !== null && <><line x1={x(hover)} x2={x(hover)} y1={padT} y2={H - padB} stroke={TEXT} strokeDasharray="3 3" />{series.map((s, i) => <circle key={i} cx={x(hover)} cy={y(s.values[hover] ?? 0)} r="4" fill={CARD} stroke={s.color ?? chartColor(i)} strokeWidth="2" />)}</>}
      </svg>
      {hover !== null && (
        <div className="pointer-events-none absolute top-1 z-10 whitespace-nowrap rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-lg ring-1 ring-white/10" style={x(hover) > W / 2 ? { right: W - x(hover) + 12 } : { left: x(hover) + 12 }}>
          <p className="mb-1 font-semibold">{labels[hover]}</p>
          {series.map((s, i) => <p key={i} className="flex items-center gap-2"><span className="size-2 rounded-full" style={{ background: s.color ?? chartColor(i) }} />{s.name}: <b>{format(s.values[hover] ?? 0)}</b></p>)}
        </div>
      )}
      {series.length > 1 && <div className="mt-2 flex flex-wrap gap-4 text-xs text-muted">{series.map((s, i) => <span key={i} className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: s.color ?? chartColor(i) }} />{s.name}</span>)}</div>}
      <table className="sr-only"><thead><tr><th>Point</th>{series.map((s) => <th key={s.name}>{s.name}</th>)}</tr></thead><tbody>{labels.map((l, i) => <tr key={i}><td>{l}</td>{series.map((s) => <td key={s.name}>{format(s.values[i] ?? 0)}</td>)}</tr>)}</tbody></table>
    </div>
  )
}

/** Vertical bars from zero with the figure above each, for short categorical axes (hours, weekdays). */
export function Bars({ items, height = 150, format = (n) => String(n), short = format, highlight }: { items: { label: string; value: number }[]; height?: number; format?: (n: number) => string; /** For the label over the bar, when the whole figure is too wide. */ short?: (n: number) => string; highlight?: number }) {
  const max = Math.max(1, ...items.map((i) => i.value)), room = height - 40, few = items.length <= 14
  return (
    <div className="flex items-end gap-1.5" style={{ height }}>
      {items.map((it, i) => (
        <div key={i} className="group relative flex h-full min-w-0 flex-1 flex-col justify-end" title={`${it.label}: ${format(it.value)}`}>
          {few && it.value > 0 && <span className="mb-0.5 truncate text-center text-xs tabular-nums text-muted">{short(it.value)}</span>}
          <div className={clsx('w-full rounded-t transition', i === highlight ? 'bg-brand-600' : 'bg-brand-300 group-hover:bg-brand-500')} style={{ height: it.value ? Math.max(2, (it.value / max) * room) : 1 }} />
          <span className="mt-1 truncate text-center text-xs text-muted">{it.label}</span>
        </div>
      ))}
    </div>
  )
}

/** Horizontal ranked bars: top diagnoses, best sellers, doctors by workload. */
export function RankBars({ items, format = (n) => String(n), color = 'bg-brand-500', empty = 'Nothing to show for this period.' }: { items: { label: string; value: number; sub?: string }[]; format?: (n: number) => string; color?: string; empty?: string }) {
  const max = Math.max(1, ...items.map((i) => i.value))
  if (items.length === 0) return <p className="py-8 text-center text-sm text-muted">{empty}</p>
  return (
    <ul className="space-y-2.5">
      {items.map((it, i) => (
        <li key={i}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm"><span className="truncate font-medium">{it.label}</span><span className="shrink-0 text-xs text-muted">{it.sub ? `${it.sub} · ` : ''}<b className="text-ink">{format(it.value)}</b></span></div>
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className={clsx('h-full rounded-full', color)} style={{ width: `${(it.value / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  )
}

/** Ring chart with a legend, for shares (payment methods, revenue sources, visit types). */
export function Donut({ items, format = (n) => String(n), centre }: { items: { label: string; value: number }[]; format?: (n: number) => string; centre?: string }) {
  const total = items.reduce((a, i) => a + i.value, 0)
  const R = 42, C = 2 * Math.PI * R
  let acc = 0
  return (
    <div className="flex flex-wrap items-center gap-5">
      <svg viewBox="0 0 100 100" className="size-32 shrink-0 -rotate-90" role="img" aria-label="Share by category">
        <circle cx="50" cy="50" r={R} fill="none" stroke={GRID} strokeWidth="13" />
        {total > 0 && items.map((it, i) => { const len = (it.value / total) * C; const el = <circle key={i} cx="50" cy="50" r={R} fill="none" stroke={chartColor(i)} strokeWidth="13" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-acc} />; acc += len; return el })}
        {centre && <text x="50" y="50" transform="rotate(90 50 50)" textAnchor="middle" dominantBaseline="central" fontSize="11" fontWeight="700" fill={INK}>{centre}</text>}
      </svg>
      <ul className="min-w-48 flex-1 space-y-1.5 text-sm">
        {items.map((it, i) => <li key={i} className="flex items-center gap-2"><span className="size-2.5 shrink-0 rounded-full" style={{ background: chartColor(i) }} /><span className="truncate">{it.label}</span><span className="ml-auto shrink-0 text-xs text-muted"><b className="text-ink">{format(it.value)}</b> · {total ? Math.round((it.value / total) * 100) : 0}%</span></li>)}
        {items.length === 0 && <li className="text-muted">No data.</li>}
      </ul>
    </div>
  )
}

/** A tiny trend line for KPI cards. */
export function Spark({ values, color = 'var(--chart-1)' }: { values: number[]; color?: string }) {
  if (values.length < 2) return null
  const max = Math.max(...values), min = Math.min(...values), span = max - min || 1
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${28 - ((v - min) / span) * 24}`).join(' ')
  return <svg viewBox="0 0 100 32" className="h-8 w-full" preserveAspectRatio="none" aria-hidden><polyline points={pts} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" /></svg>
}

/** A headline number with a change indicator. */
export function Kpi({ label, value, sub, delta, tone = 'plain', icon, trend, onClick }: { label: string; value: string | number; sub?: string; delta?: { value: number; good?: 'up' | 'down' }; tone?: 'plain' | 'warn' | 'alert' | 'good'; icon?: React.ReactNode; trend?: number[]; onClick?: () => void }) {
  const Tag = onClick ? 'button' : 'div'
  const up = (delta?.value ?? 0) > 0
  const good = delta ? (delta.good === 'down' ? !up : up) : true
  return (
    <Tag onClick={onClick} className={clsx('flex flex-col rounded-2xl border bg-white p-4 text-left shadow-sm transition [&>*]:w-full', onClick && 'outline-none hover:border-brand-300 hover:shadow-md focus-visible:ring-4 focus-visible:ring-brand-200', tone === 'alert' ? 'border-red-300' : tone === 'warn' ? 'border-amber-300' : 'border-line')}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium text-muted">{label}</p>
        {icon && <span className={clsx('grid size-8 place-items-center rounded-lg', tone === 'alert' ? 'bg-red-50 text-red-600' : tone === 'warn' ? 'bg-amber-50 text-amber-600' : 'bg-brand-50 text-brand-700')}>{icon}</span>}
      </div>
      <p className="mt-1 break-words text-2xl font-bold tabular-nums tracking-tight">{value}</p>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs">
        {delta && delta.value !== 0 && <span className={clsx('font-semibold', good ? 'text-emerald-600' : 'text-red-600')}>{up ? '▲' : '▼'} {Math.abs(delta.value)}%</span>}
        {sub && <span className="text-muted">{sub}</span>}
      </div>
      {trend && <div className="mt-2"><Spark values={trend} /></div>}
    </Tag>
  )
}

/** A white panel with a title; the building block of every dashboard page. */
export function Panel({ title, action, children, className }: { title?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={clsx('rounded-2xl border border-line bg-white p-5 shadow-sm', className)}>
      {(title || action) && <div className="mb-4 flex items-center justify-between gap-3">{title && <h2 className="text-sm font-semibold">{title}</h2>}{action}</div>}
      {children}
    </section>
  )
}
