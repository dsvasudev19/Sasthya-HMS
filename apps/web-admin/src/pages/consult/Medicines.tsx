import { courseQuantity, FREQUENCIES, FREQUENCY_SHORTHAND, tidyFrequency } from '@hms/contracts'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowUp, History, Layers, Pill, Star, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import Combo from '../../components/Combo'
import Floating from '../../components/Floating'
import { AlertNote, continues } from '../../components/Safety'
import { Button, inputCls, RowMenu } from '../../components/ui'
import { api } from '../../lib/api'
import { DOSES, INSTRUCTIONS } from '../../lib/clinicalTemplates'
import { rupees } from '../../lib/format'
import type { SafetyAlert } from '../../lib/safety'
import type { Medicine, RxItem } from '../../lib/types'
import type { RxLine } from '../../lib/visitDraft'
import type { Shortcuts } from './shortcuts'

export type NewLine = RxItem & { form?: string | null }
/** Dose, how often and how long, in one breath. */
export const howText = (i: RxItem) => [i.dose, i.frequency, i.durationDays ? `${i.durationDays} days` : null, i.instructions].filter(Boolean).join(' · ')

const OFTEN = FREQUENCIES.map((f) => ({ value: f.code, hint: f.words, also: Object.entries(FREQUENCY_SHORTHAND).filter(([, v]) => v === f.code).map(([k]) => k) }))
const grid = '@[42rem]:grid-cols-[minmax(8rem,1.5fr)_5rem_minmax(7rem,0.6fr)_3.75rem_minmax(8rem,0.9fr)_4rem_2.25rem]'

function Row({ line: l, n, alerts, set, done, menu, disabled, doseRef }: { line: RxLine; n: number; alerts: SafetyAlert[]; set: (p: Partial<RxLine>) => void; done: () => void; menu: React.ComponentProps<typeof RowMenu>['items']; disabled?: boolean; doseRef: (el: HTMLInputElement | null) => void }) {
  const change = (p: Partial<RxLine>) => {
    const next = { ...l, ...p }, q = next.byHand ? null : courseQuantity(next, next.form)
    set(q === null ? p : { ...p, quantity: q })
  }
  const course = courseQuantity(l, l.form)
  const enter = (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); done() } }
  const cell = (label: string, box: React.ReactNode, cls?: string) => <div className={cls}><span className="mb-0.5 block text-xs text-muted @[42rem]:hidden">{label}</span>{box}</div>
  return (
    <li className="space-y-1.5 py-2.5">
      <div className={clsx('grid grid-cols-[1fr_1fr_1fr] items-start gap-2', grid)}>
        <div className="col-span-3 flex items-start gap-2 @[42rem]:col-span-1 @[42rem]:pt-1.5">
          <span className="w-4 shrink-0 text-right text-sm text-muted">{n + 1}.</span>
          <span className="min-w-0 flex-1 text-sm font-semibold leading-snug">{l.name}{!l.medicineId && <span className="block text-xs font-normal text-muted">Typed in, not in the pharmacy list</span>}</span>
          <span className="@[42rem]:hidden">{!disabled && <RowMenu label={`More for ${l.name}`} items={menu} />}</span>
        </div>
        {cell('Dose', <Combo inputRef={doseRef} label={`Dose of ${l.name}`} value={l.dose ?? ''} onChange={(dose) => change({ dose })} options={DOSES} placeholder="1 tab" onDone={done} disabled={disabled} minWidth={140} />)}
        {cell('How often', <Combo label={`How often: ${l.name}`} value={l.frequency ?? ''} onChange={(frequency) => change({ frequency })} options={OFTEN} placeholder="1-0-1, bd" tidy={tidyFrequency} onDone={done} disabled={disabled} minWidth={260} />)}
        {cell('Days', <input className={clsx(inputCls, '!px-2.5 !py-2')} aria-label={`Days of ${l.name}`} inputMode="numeric" maxLength={3} placeholder="5" disabled={disabled} value={l.durationDays ?? ''} onKeyDown={enter} onFocus={(e) => e.target.select()} onChange={(e) => { const d = Number(e.target.value.replace(/\D/g, '')); change({ durationDays: d ? Math.min(365, d) : null }) }} />)}
        {cell('Instructions', <Combo label={`Instructions for ${l.name}`} value={l.instructions ?? ''} onChange={(instructions) => set({ instructions })} options={INSTRUCTIONS} placeholder="After food" onDone={done} disabled={disabled} maxLength={160} />, 'col-span-2 @[42rem]:col-span-1')}
        {cell('Quantity', <input className={clsx(inputCls, '!px-2.5 !py-2 text-right tabular-nums')} aria-label={`Quantity of ${l.name}`} inputMode="numeric" maxLength={4} disabled={disabled} value={l.quantity || ''} onKeyDown={enter} onFocus={(e) => e.target.select()} onChange={(e) => set({ quantity: Math.min(1000, Number(e.target.value.replace(/\D/g, ''))), byHand: true })} onBlur={() => { if (!l.quantity) set({ quantity: course ?? 1, byHand: course === null }) }} />)}
        <span className="hidden @[42rem]:block">{!disabled && <RowMenu label={`More for ${l.name}`} items={menu} />}</span>
      </div>
      {course !== null && course !== l.quantity && !disabled && l.quantity > 0 && <p className="pl-6 text-xs text-muted">The course comes to {course}. <button type="button" className="rounded font-semibold text-brand-700 hover:underline" onClick={() => set({ quantity: course, byHand: false })}>Use {course}</button></p>}
      {alerts.length > 0 && <div className="space-y-1.5 pl-6">{alerts.filter((a) => !continues(a)).map((a) => <AlertNote key={a.key} alert={a} />)}{alerts.some(continues) && <p className="text-xs text-muted">{alerts.find(continues)!.detail}</p>}</div>}
    </li>
  )
}

type Pick = { id: string; group: string; icon: React.ReactNode; title: string; sub?: string; right?: React.ReactNode; lines: NewLine[] }

/** One box for every way to add a medicine: favourites, sets, what this doctor often writes, the pharmacy list, or any name typed in. */
export function AddMedicine({ onAdd, shortcuts, last, inputRef, taken }: { onAdd: (lines: NewLine[], from?: string) => void; shortcuts?: Shortcuts; last?: { label: string; items: NewLine[] } | null; inputRef: Ref<HTMLInputElement>; taken: string[] }) {
  const [q, setQ] = useState('')
  const [asked, setAsked] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const id = useId()
  useEffect(() => { const t = setTimeout(() => setAsked(q.trim()), 150); return () => clearTimeout(t) }, [q])
  const stock = useQuery({ queryKey: ['medicines', asked], queryFn: () => api<Medicine[]>(`/medicines?q=${encodeURIComponent(asked)}`), enabled: open && asked.length > 0, staleTime: 5000, placeholderData: (p) => p })
  const close = useCallback(() => setOpen(false), [])
  const t = q.trim().toLowerCase(), hit = (s: string) => !t || t.split(/\s+/).every((w) => s.toLowerCase().includes(w))
  const has = (name: string) => taken.includes(name.trim().toLowerCase())
  const mine = shortcuts?.shortcuts ?? []
  const favourites = mine.filter((s) => s.kind === 'MEDICINE'), sets = mine.filter((s) => s.kind === 'SET')
  const often = (shortcuts?.often ?? []).filter((o) => !favourites.some((f) => (f.body as NewLine).name.toLowerCase() === o.item.name.toLowerCase()))
  const picks: Pick[] = [
    ...(last && !t && last.items.length && !taken.length ? [{ id: 'last', group: 'Last visit', icon: <History size={15} />, title: `Repeat ${last.items.length === 1 ? 'the medicine' : `all ${last.items.length} medicines`} of ${last.label}`, sub: last.items.map((i) => i.name).join(', '), lines: last.items }] : []),
    ...sets.filter((s) => hit(s.name)).slice(0, t ? 5 : 4).map((s) => { const items = (s.body as { items: NewLine[] }).items; return { id: s.id, group: 'Your sets', icon: <Layers size={15} />, title: s.name, sub: items.map((i) => i.name).join(', '), lines: items } }),
    ...favourites.filter((s) => hit(`${s.name} ${(s.body as NewLine).name}`)).slice(0, t ? 5 : 6).map((s) => { const i = s.body as NewLine; return { id: s.id, group: 'Your favourites', icon: <Star size={15} />, title: s.name === i.name ? i.name : `${s.name}: ${i.name}`, sub: howText(i), lines: [i] } }),
    ...often.filter((o) => hit(o.item.name)).slice(0, t ? 3 : 5).map((o) => ({ id: `o-${o.item.name}`, group: 'As you last wrote it', icon: <History size={15} />, title: o.item.name, sub: howText(o.item) || 'No dose written', lines: [o.item] })),
    ...(t ? (stock.data ?? []).slice(0, 8).map((m) => ({ id: m.id, group: 'Pharmacy list', icon: <Pill size={15} />, title: `${m.name}${m.strength ? ` ${m.strength}` : ''}`, sub: [m.genericName && m.genericName.toLowerCase() !== m.name.toLowerCase() ? m.genericName : null, `${rupees(m.pricePaise)} per ${m.unitLabel}`].filter(Boolean).join(' · '), right: <span className={clsx('shrink-0 text-xs font-medium', m.onHand === 0 ? 'text-red-700' : 'text-muted')}>{m.onHand === 0 ? 'Out of stock' : `${m.onHand} in stock`}</span>, lines: [{ medicineId: m.id, name: `${m.name}${m.strength ? ` ${m.strength}` : ''}`, form: m.form, quantity: 1 }] })) : []),
    ...(t ? [{ id: 'free', group: 'Not in the list', icon: <Pill size={15} />, title: `Write “${q.trim()}”`, sub: 'The patient buys it outside', lines: [{ name: q.trim().slice(0, 120), quantity: 1 }] }] : []),
  ]
  const take = (p: Pick) => { onAdd(p.lines, p.lines.length > 1 || p.id === 'last' ? p.title : undefined); setQ(''); setAsked(''); setActive(0) }
  // Enter before the list has caught up with the typing would add the wrong medicine.
  const behind = t !== asked.toLowerCase() || stock.isPlaceholderData || (!!t && stock.isLoading)
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(picks.length - 1, i + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)) }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (!open) setOpen(true); else if (!behind && picks[active]) take(picks[active]) }
    else if (e.key === 'Tab') setOpen(false)
  }
  return (
    <>
      <div ref={box} className="flex items-center gap-2.5 rounded-xl border border-line bg-white px-3.5 transition focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100">
        <Pill size={16} className="shrink-0 text-muted" aria-hidden />
        <input ref={inputRef} role="combobox" aria-label="Add a medicine" aria-expanded={open} aria-controls={id} aria-activedescendant={open && picks[active] ? `${id}-${active}` : undefined} autoComplete="off" value={q} maxLength={120}
          onChange={(e) => { setQ(e.target.value); setActive(0); setOpen(true) }} onFocus={() => { setActive(0); if (!taken.length) setOpen(true) }} onClick={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKey} placeholder="Add a medicine: type its name, or choose a favourite" className="w-full bg-transparent py-2.5 text-sm outline-none placeholder:text-slate-500" />
        <kbd className="hidden shrink-0 rounded-md bg-surface px-1.5 py-0.5 text-xs text-muted ring-1 ring-line sm:block">Alt M</kbd>
      </div>
      <Floating anchor={box} open={open} onClose={close} minWidth={340} maxHeight={380}>
        <ul id={id} role="listbox" aria-label="Medicines">
          {picks.map((p, i) => (
            <li key={p.id} role="presentation">
              {p.group !== picks[i - 1]?.group && <p className="px-2.5 pb-1 pt-2 text-xs font-semibold text-muted">{p.group}</p>}
              <div id={`${id}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); take(p) }} className={clsx('flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2', i === active && 'bg-brand-50')}>
                <span className="shrink-0 text-muted">{p.icon}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{p.title}{p.lines.length === 1 && has(p.lines[0]!.name) && <span className="ml-2 text-xs font-normal text-amber-700">already added</span>}</span>{p.sub && <span className="block truncate text-xs text-muted">{p.sub}</span>}</span>
                {p.right}
              </div>
            </li>
          ))}
        </ul>
        {!t && picks.length === 0 && <p className="px-3 py-4 text-sm text-muted">Type a medicine name. What you prescribe often will be offered here.</p>}
        {!!t && stock.isLoading && <p role="status" className="px-3 py-2 text-xs text-muted">Searching the pharmacy list…</p>}
        {stock.error && <p role="alert" className="px-3 py-2 text-xs text-red-600">The pharmacy list could not be searched. You can still write the name.</p>}
      </Floating>
    </>
  )
}

export function MedicineRows({ lines, alerts, onChange, onDone, onFavourite, disabled, focusDose }: { lines: RxLine[]; alerts: SafetyAlert[]; onChange: (lines: RxLine[]) => void; onDone: () => void; onFavourite?: (l: RxLine) => void; disabled?: boolean; /** The line whose dose box takes the cursor next. */ focusDose: React.RefObject<string | null> }) {
  const boxes = useRef(new Map<string, HTMLInputElement>())
  useEffect(() => { const k = focusDose.current; if (k && boxes.current.has(k)) { focusDose.current = null; boxes.current.get(k)!.focus() } })
  if (!lines.length) return null
  const patch = (key: string, p: Partial<RxLine>) => onChange(lines.map((x) => (x.key === key ? { ...x, ...p } : x)))
  return (
    <div>
      <div aria-hidden className={clsx('hidden gap-2 border-b border-line pb-1.5 text-xs text-muted @[42rem]:grid', grid)}><span className="pl-6">Medicine</span><span>Dose</span><span>How often</span><span>Days</span><span>Instructions</span><span className="text-right">Quantity</span><span /></div>
      <ol className="divide-y divide-line">
        {lines.map((l, i) => (
          <Row key={l.key} line={l} n={i} disabled={disabled} alerts={alerts.filter((a) => a.lines.includes(i))} set={(p) => patch(l.key, p)} done={onDone} doseRef={(el) => { if (el) boxes.current.set(l.key, el); else boxes.current.delete(l.key) }}
            menu={[
              { label: 'Remove', icon: <Trash2 size={15} />, danger: true, onSelect: () => { onChange(lines.filter((x) => x.key !== l.key)); onDone() } },
              i > 0 && { label: 'Move up', icon: <ArrowUp size={15} />, onSelect: () => { const next = [...lines]; next.splice(i - 1, 0, ...next.splice(i, 1)); onChange(next) } },
              !!onFavourite && { label: 'Save as a favourite', hint: 'With this dose, for your next patients', icon: <Star size={15} />, onSelect: () => onFavourite(l) },
            ]} />
        ))}
      </ol>
    </div>
  )
}

/** A prescription to read, not to change. */
export function MedicineList({ items }: { items: RxItem[] }) {
  if (!items.length) return <p className="text-sm text-muted">No medicines.</p>
  return (
    <ol className="space-y-1.5 text-sm">
      {items.map((i, n) => <li key={n} className="flex gap-2"><span className="w-4 shrink-0 text-right text-muted">{n + 1}.</span><span className="min-w-0"><b className="font-semibold">{i.name}</b>{howText(i) && <span className="text-muted"> · {howText(i)}</span>}<span className="text-muted"> · quantity {i.quantity}</span></span></li>)}
    </ol>
  )
}
export const RepeatButton = ({ label, onClick }: { label: string; onClick: () => void }) => <Button type="button" variant="ghost" size="sm" onClick={onClick}><History size={14} /> {label} <kbd className="ml-1 hidden rounded bg-surface px-1 text-xs font-normal text-muted ring-1 ring-line sm:inline">Alt R</kbd></Button>
