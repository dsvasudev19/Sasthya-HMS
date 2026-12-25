import { FIELDS, GROUPS, whyNot, type FieldDef, type Group } from '@hms/clinical-safety/icu'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Problem } from '../../components/States'
import { Button, inputCls, toast, useLeaveWarning } from '../../components/ui'
import { ApiError } from '../../lib/api'
import { CellModal, type Opened } from './CellModal'
import { FLUID, hourName, numeric, post, refreshStay, signed, when, type Cell, type FluidRow, type Sheet } from './shared'

const HOUR = 3_600_000
type RowKey = string
interface Row { key: RowKey; label: string; unit: string; field?: FieldDef; fluid?: { direction: 'IN' | 'OUT'; kind: string } }
type Shown = Group | 'IN' | 'OUT'
const SHORT: Record<string, string> = { BRISK: 'brisk', SLUGGISH: 'slow', NONE: 'none', NT: 'NT', OTHER: 'other' }
const face = (f: FieldDef, c: Cell) => (c.choice ? SHORT[c.choice] ?? c.choice : f.decimals && c.value !== null ? c.value.toFixed(f.decimals) : String(c.value))

/**
 * One day of the chart. One column at a time is open for typing: Enter or the down arrow goes to the next line, the up arrow back, Ctrl+Enter saves the column.
 * Everything else is read-only; pressing a value shows who wrote it and when, and corrects it.
 */
export default function Grid({ id, s, mayWrite, onUnsaved }: { id: string; s: Sheet; mayWrite: boolean; onUnsaved: (n: number) => void }) {
  const qc = useQueryClient(), box = useRef<HTMLDivElement>(null)
  const from = Date.parse(s.from), nowHour = Math.floor((Date.now() - from) / HOUR), live = s.day === s.today && nowHour >= 0 && nowHour < 24, lastHour = live ? nowHour : 23
  const [col, setCol] = useState<number | null>(live && mayWrite ? nowHour : null), [draft, setDraft] = useState<Record<RowKey, string>>({}), [clock, setClock] = useState<string | null>(null), [wrong, setWrong] = useState<Record<RowKey, string>>({}), [hidden, setHidden] = useState<Shown[]>([]), [open, setOpen] = useState<Opened | null>(null), [key, setKey] = useState(() => crypto.randomUUID())
  const typed = Object.values(draft).filter((v) => v !== '').length
  useLeaveWarning(typed > 0)
  useEffect(() => { onUnsaved(typed) }, [typed, onUnsaved])
  const start = (h: number) => new Date(from + h * HOUR), isNow = live && col === nowHour
  // The hour being written is always in view, also on a narrow screen.
  useEffect(() => { const b = box.current, th = b?.querySelector<HTMLElement>(`[data-col="${col ?? lastHour}"]`); if (b && th) b.scrollLeft = Math.max(0, th.offsetLeft + th.offsetWidth - b.clientWidth + 12) }, [col, lastHour, s.day])

  const rows = useMemo(() => {
    const out: { title: string; key: Shown; rows: Row[] }[] = GROUPS.map((g) => ({ title: g.label, key: g.key, rows: FIELDS.filter((f) => f.group === g.key && (f.key !== 'sedation' || s.settings.sedation)).map((f) => ({ key: f.key, label: f.key === 'sedation' ? s.settings.sedation!.name : f.label, unit: f.unit, field: f })) }))
    for (const d of ['OUT', 'IN'] as const) out.push({ title: d === 'OUT' ? 'Out, ml' : 'In, ml', key: d, rows: FLUID[d].map(([kind, label]) => ({ key: `${d}:${kind}`, label, unit: 'ml', fluid: { direction: d, kind } })) })
    return out
  }, [s.settings.sedation])
  const byHour = useMemo(() => {
    const m = new Map<string, Cell[]>(), f = new Map<string, FluidRow[]>(), hour = (at: string) => Math.floor((Date.parse(at) - from) / HOUR)
    for (const c of s.cells) { const k = `${c.field}|${hour(c.at)}`; m.set(k, [...(m.get(k) ?? []), c]) }
    for (const x of s.fluids) { const k = `${x.direction}:${x.kind}|${hour(x.at)}`; f.set(k, [...(f.get(k) ?? []), x]) }
    return { m, f }
  }, [s.cells, s.fluids, from])

  const pick = (h: number) => { if (!mayWrite || h > lastHour) return; if (typed && h !== col) { toast(`Save or clear what you typed for ${hourName(start(col!))} first`, 'bad'); return } setCol(h); setClock(null); setWrong({}); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[data-entry]')?.focus()) }
  const at = (): string | undefined => { if (col === null) return undefined; if (clock !== null) { const [hh, mm] = clock.split(':').map(Number), d = start(col); d.setHours(hh!, mm!, 0, 0); return d.toISOString() } return isNow ? undefined : start(col).toISOString() }
  const clockWrong = clock !== null && col !== null && !(Date.parse(at()!) >= from + col * HOUR && Date.parse(at()!) < from + (col + 1) * HOUR)
  const check = (r: Row, v: string): string | null => (v === '' ? null : r.fluid ? (/^\d{1,5}$/.test(v) && Number(v) <= 10_000 && (r.fluid.direction === 'OUT' || Number(v) > 0) ? null : `${r.label}: whole ml, up to 10,000`) : whyNot(r.key, r.field!.choices ? v : Number(v)))
  const save = useMutation({
    mutationFn: () => {
      const bad: Record<string, string> = {}, values: Record<string, number | string> = {}, fluids: object[] = []
      for (const g of rows) for (const r of g.rows) { const v = draft[r.key] ?? ''; if (v === '') continue; const no = check(r, v); if (no) bad[r.key] = no; else if (r.fluid) fluids.push({ ...r.fluid, ml: Number(v) }); else values[r.key] = r.field!.choices ? v : Number(v) }
      setWrong(bad)
      if (Object.keys(bad).length) throw new Error(Object.values(bad)[0])
      const t = at()
      return post(`/icu/admissions/${id}/readings`, { values, fluids, ...(t ? { at: t } : {}) }, key)
    },
    onSuccess: () => { refreshStay(qc); toast(`${typed} ${typed === 1 ? 'entry' : 'entries'} saved for ${isNow && clock === null ? 'now' : clock ? new Date(at()!).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : hourName(start(col!))}`); setDraft({}); setWrong({}); setClock(null); setKey(crypto.randomUUID()) },
    onError: (e) => { if (e instanceof ApiError) { const f = e.body?.fields as { field: string; message: string }[] | undefined; if (f) setWrong(Object.fromEntries(f.map((x) => [x.field, x.message]))); if (e.code === 'ALREADY_THERE') refreshStay(qc) } },
  })
  const step = (el: HTMLElement, n: number) => { const all = Array.from(box.current?.querySelectorAll<HTMLElement>('[data-entry]') ?? []), to = all[all.indexOf(el) + n]; to?.focus(); if (to instanceof HTMLInputElement) to.select() }
  const keys = (e: React.KeyboardEvent<HTMLElement>, choice: boolean) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (typed && !save.isPending && !clockWrong) save.mutate() }
    else if (e.key === 'Enter') { e.preventDefault(); step(e.currentTarget, e.shiftKey ? -1 : 1) }
    else if (!choice && e.key === 'ArrowDown') { e.preventDefault(); step(e.currentTarget, 1) }
    else if (!choice && e.key === 'ArrowUp') { e.preventDefault(); step(e.currentTarget, -1) }
  }
  const entry = (r: Row) => {
    const v = draft[r.key] ?? '', bad = wrong[r.key], label = `${r.label}${r.unit ? `, ${r.unit}` : ''}, ${hourName(start(col!))}`, set = (x: string) => { setDraft((d) => ({ ...d, [r.key]: x })); if (bad) setWrong(({ [r.key]: _gone, ...w }) => w) }
    const cls = clsx('h-7 w-20 rounded-md border bg-white px-1.5 text-sm tabular-nums outline-none focus:ring-2 focus:ring-brand-400 pointer-coarse:h-11', bad ? 'border-red-600 bg-red-50' : v ? 'border-brand-600 font-semibold' : 'border-line')
    return r.field?.choices
      ? <select data-entry aria-label={label} aria-invalid={!!bad} title={bad} className={cls} value={v} onChange={(e) => set(e.target.value)} onKeyDown={(e) => keys(e, true)}><option value="">-</option>{r.field.choices.map((c) => <option key={c.value} value={c.value}>{/^\d$|^NT$|^[ACVPU]$/.test(c.value) ? `${c.value}  ${c.label}` : c.label}</option>)}</select>
      : <input data-entry aria-label={label} aria-invalid={!!bad} title={bad} className={cls} inputMode="decimal" autoComplete="off" value={v} onChange={(e) => set(numeric(e.target.value))} onBlur={() => { const no = check(r, v); if (no) setWrong((w) => ({ ...w, [r.key]: no })) }} onKeyDown={(e) => keys(e, false)} />
  }
  const said = (r: Row, h: number) => {
    const tab = h === (col ?? lastHour) ? 0 : -1, btn = 'inline-flex h-6 max-w-full items-center justify-center gap-0.5 rounded px-1 text-[13px] tabular-nums outline-none hover:bg-brand-50 hover:underline focus-visible:ring-2 focus-visible:ring-brand-400'
    if (r.fluid) {
      const list = byHour.f.get(`${r.key}|${h}`)
      return list && <button type="button" tabIndex={tab} className={btn} aria-label={`${r.label} ${list.reduce((n, x) => n + x.ml, 0)} ml, ${hourName(start(h))}. Show`} onClick={() => setOpen({ label: r.label, fluids: list })}>{list.reduce((n, x) => n + x.ml, 0)}{list.some((x) => x.writtenAt || x.corrected) && <Star />}</button>
    }
    const list = byHour.m.get(`${r.key}|${h}`), c = list?.at(-1)
    if (!c) { const m = r.key === 'map' && s.cuff.filter((x) => Math.floor((Date.parse(x.at) - from) / HOUR) === h).at(-1); return m ? <span className="text-[13px] tabular-nums text-muted" title={`Worked out from the cuff pressure at ${when(m.at)}`}>({m.map})</span> : null }
    const t = face(r.field!, c)
    return <button type="button" tabIndex={tab} className={clsx(btn, c.limit && 'bg-red-100 font-bold text-red-800')} aria-label={`${r.label} ${t} at ${when(c.at)}${c.limit ? `, ${c.limit === 'LOW' ? 'below' : 'above'} the limit` : ''}${list!.length > 1 ? `, one of ${list!.length} in this hour` : ''}. Show`} onClick={() => setOpen({ label: r.label, field: r.field, cells: list! })}><span className="truncate">{t}</span>{(c.writtenAt || c.corrected) && <Star />}{list!.length > 1 && <sup className="text-xs leading-none text-muted">{list!.length}</sup>}</button>
  }
  const cellCls = (h: number) => clsx('border-l border-line p-0 text-center', h === col ? 'bg-brand-50/60' : h > lastHour ? 'bg-surface' : h % 2 ? 'bg-surface/50' : '')
  const label = 'sticky left-0 z-10 w-42 min-w-42 max-w-42 truncate bg-white px-2 text-left text-xs font-medium'
  const head = (title: string, k?: Shown) => <tr key={`h-${title}`}><th scope="rowgroup" colSpan={25} className="border-t border-line bg-surface p-0 text-left"><button type="button" aria-expanded={!k || !hidden.includes(k)} className="sticky left-0 px-2 py-1 text-xs font-semibold text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-brand-400" onClick={() => k && setHidden((x) => (x.includes(k) ? x.filter((y) => y !== k) : [...x, k]))}>{k && <span aria-hidden className="mr-1 inline-block w-3">{hidden.includes(k) ? '+' : '−'}</span>}{title}</button></th></tr>
  const sum = (title: string, get: (h: number) => string | null, strong = false) => <tr key={title} className="border-t border-line"><th scope="row" className={clsx(label, strong && '!font-bold')}>{title}</th>{s.perHour.map((_, h) => <td key={h} className={clsx(cellCls(h), 'h-6 text-xs tabular-nums', strong && 'font-semibold')}>{h <= lastHour && from + h * HOUR <= Date.now() ? get(h) : null}</td>)}</tr>
  return (
    <div className="space-y-3">
      {mayWrite && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl bg-surface px-4 py-2.5 text-sm">
          {col === null ? <p className="py-1.5 text-muted">Press an hour at the top of the chart to write in it. Entries can be made for the last 24 hours.</p> : <>
            <p className="font-semibold">Writing: {hourName(start(col))}{isNow ? ', this hour' : ''}</p>
            <label className="flex items-center gap-2 text-xs text-muted">Measured at {clock === null ? <button type="button" className="min-h-9 font-semibold text-brand-700 hover:underline" onClick={() => setClock(new Date(isNow ? Date.now() : from + col * HOUR).toTimeString().slice(0, 5))}>{isNow ? 'now' : hourName(start(col))}, change</button> : <input type="time" aria-label="Measured at" className={`${inputCls} !w-28 !px-2 !py-1.5`} value={clock} onChange={(e) => setClock(e.target.value)} />}</label>
            {clockWrong && <span role="alert" className="text-xs text-red-700">Choose a time within this hour</span>}
            <span className="ml-auto flex items-center gap-2"><span className="hidden text-xs text-muted xl:inline">Enter: next line. Ctrl+Enter: save.</span>{typed > 0 && <Button type="button" size="sm" variant="ghost" onClick={() => { setDraft({}); setWrong({}) }}>Clear</Button>}<Button type="button" disabled={!typed || save.isPending || clockWrong} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : typed ? `Save ${typed}` : 'Save'}</Button></span>
          </>}
          {save.error && <div className="w-full"><Problem error={save.error} /></div>}
        </div>
      )}
      <div ref={box} className="relative max-h-[calc(100vh-13rem)] min-h-72 scroll-pt-12 scroll-pb-4 overflow-auto rounded-2xl ring-1 ring-line" role="region" aria-label="Hourly chart, 24 hours" tabIndex={0}>
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead className="sticky top-0 z-20 bg-white"><tr><th scope="col" className={clsx(label, 'z-30 border-b border-line text-muted')}>{hourName(new Date(from))} to {hourName(new Date(from))}</th>{Array.from({ length: 24 }, (_, h) => <th key={h} scope="col" data-col={h} aria-current={live && h === nowHour ? 'time' : undefined} className={clsx('border-b border-l border-line p-0 text-xs font-semibold', h === col ? 'min-w-24 bg-brand-700 text-white' : live && h === nowHour ? 'min-w-9 bg-brand-100 text-brand-800' : 'min-w-9 bg-white text-muted')}>{mayWrite && h <= lastHour && Date.now() - (from + h * HOUR) < 23.9 * HOUR ? <button type="button" aria-pressed={h === col} className="block w-full py-1 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-400 pointer-coarse:h-11" onClick={() => pick(h)}><span className="sr-only">Write in </span><Hour at={start(h)} /></button> : <span className="block py-1"><Hour at={start(h)} /></span>}</th>)}</tr></thead>
          <tbody>
            {rows.flatMap((g) => [
              ...(g.key === 'IN' && s.infusions.length ? [head('Infusions, ml/h'), ...s.infusions.map((i) => <tr key={i.id}><th scope="row" className={clsx(label, 'border-t border-line')} title={i.name}>{i.name}</th>{i.perHour.map((_, h) => { const end = from + (h + 1) * HOUR, last = i.rates.filter((r) => Date.parse(r.at) < end).at(-1), on = last && h <= lastHour && !(last.ended && Date.parse(last.at) < end - HOUR), changed = on && Date.parse(last.at) >= end - HOUR; return <td key={h} className={clsx(cellCls(h), 'h-7 border-t border-line text-xs tabular-nums', changed && 'font-bold')} title={on && last.dose ? `${last.dose}` : undefined}>{on ? (last.ended ? 'end' : last.rateMlH) : null}</td> })}</tr>)] : []),
              head(g.title, g.key),
              ...(hidden.includes(g.key) ? [] : g.rows.map((r) => <tr key={r.key}><th scope="row" className={clsx(label, 'border-t border-line')} title={`${r.label}${r.unit ? `, ${r.unit}` : ''}`}>{r.label}{r.unit && !r.fluid && <span className="font-normal text-muted"> {r.unit}</span>}</th>{Array.from({ length: 24 }, (_, h) => <td key={h} className={clsx(cellCls(h), 'h-7 border-t border-line')}>{h === col ? <span className="flex items-center justify-center gap-1 px-1">{said(r, h)}{entry(r)}</span> : said(r, h)}</td>)}</tr>)),
            ])}
            {head('Balance, ml')}
            {s.perHour.some((h) => h.pumpMl > 0) && sum('Infusions, from the rates', (h) => String(s.perHour[h]!.pumpMl || ''))}
            {sum('All in', (h) => String(s.perHour[h]!.inMl))}{sum('All out', (h) => String(s.perHour[h]!.outMl))}{sum('Balance of the day', (h) => signed(s.perHour[h]!.balanceMl), true)}{sum('Since intensive care began', (h) => signed(s.perHour[h]!.stayMl))}
          </tbody>
        </table>
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted"><span><b className="rounded bg-red-100 px-1 text-red-800">58</b> outside a limit set for the patient</span><span><Star /> written late or corrected: press it for both times</span><span>A small number: more than one entry in that hour, the last is shown</span><span>(93) mean worked out from the cuff</span><span>{s.credit}</span></p>
      {open && <CellModal id={id} opened={open} mayWrite={mayWrite || s.may.chart} onClose={() => setOpen(null)} />}
    </div>
  )
}
const Star = () => <span aria-hidden className="font-bold text-amber-700">*</span>
/** "8" over "am": the whole day fits a desk screen. */
const Hour = ({ at }: { at: Date }) => { const [n, half] = hourName(at).split(' '); return <span className="block leading-tight">{n} <span className="block font-normal">{half}</span></span> }
