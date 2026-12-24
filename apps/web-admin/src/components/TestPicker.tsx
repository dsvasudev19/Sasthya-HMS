import clsx from 'clsx'
import { FlaskConical, X } from 'lucide-react'
import { useCallback, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { rupees } from '../lib/format'
import type { LabTest } from '../lib/types'
import Floating from './Floating'

/** Chooses lab tests by typing two letters and Enter. With nothing typed, Enter means "done". */
export default function TestPicker({ tests, picked, onChange, onDone, waiting, inputRef, hint, autoFocus }: {
  tests: LabTest[]; picked: LabTest[]; onChange: (t: LabTest[]) => void; onDone?: () => void; /** Names already ordered and not finished. */ waiting?: Set<string>; inputRef?: RefObject<HTMLInputElement | null>; hint?: ReactNode; autoFocus?: boolean
}) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const own = useRef<HTMLInputElement>(null), input = inputRef ?? own, box = useRef<HTMLDivElement>(null), id = useId()
  const close = useCallback(() => setOpen(false), [])
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const list = tests.filter((t) => !picked.some((p) => p.id === t.id) && words.every((w) => `${t.name} ${t.code} ${t.department ?? ''}`.toLowerCase().includes(w))).slice(0, 30)
  const take = (t: LabTest) => { onChange([...picked, t]); setQ(''); setActive(0); close() }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(list.length - 1, i + 1)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)) }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (q.trim() && list[active]) take(list[active]); else if (!q.trim()) onDone?.() }
    else if (e.key === 'Backspace' && !q && picked.length) onChange(picked.slice(0, -1))
    else if (e.key === 'Tab') close()
  }
  return (
    <>
      <div ref={box} onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); input.current?.focus() } }} className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-white px-2 py-1.5 transition focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100">
        <FlaskConical size={16} className="mx-1.5 shrink-0 text-muted" aria-hidden />
        {picked.map((t) => <span key={t.id} className="flex items-center gap-1 rounded-lg bg-surface py-1 pl-2.5 pr-1 text-sm font-medium ring-1 ring-line">{t.name}<button type="button" onClick={() => onChange(picked.filter((x) => x.id !== t.id))} aria-label={`Remove ${t.name}`} className="rounded p-1 text-muted outline-none hover:text-red-600 focus-visible:ring-2 focus-visible:ring-brand-300"><X size={13} /></button></span>)}
        <input ref={input} role="combobox" aria-label="Order a lab test" aria-expanded={open && list.length > 0} aria-controls={id} aria-activedescendant={open && list[active] ? `${id}-${active}` : undefined} autoComplete="off" autoFocus={autoFocus} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); setOpen(true) }} onFocus={() => { if (!picked.length) setOpen(true) }} onClick={() => setOpen(true)} onBlur={close} onKeyDown={onKey} placeholder={picked.length ? (onDone ? 'Another test, or Enter to order' : 'Another test') : 'Order a test: type its name'} className="min-w-48 flex-1 bg-transparent py-1 text-sm outline-none placeholder:text-slate-500" />
        {hint}
      </div>
      {open && !!words.length && !list.length && <p role="status" className="text-xs text-muted">No test here has “{q.trim()}” in its name.</p>}
      <Floating anchor={box} open={open && list.length > 0} onClose={close}>
        <ul id={id} role="listbox" aria-label="Lab tests">{list.map((t, i) => <li key={t.id} id={`${id}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); take(t) }} className={clsx('flex cursor-pointer items-baseline justify-between gap-3 rounded-lg px-2.5 py-2 text-sm', i === active && 'bg-brand-50')}><span>{t.name}{waiting?.has(t.name) && <span className="ml-2 text-xs text-amber-700">already ordered in this visit</span>}</span><span className="shrink-0 text-xs text-muted">{rupees(t.pricePaise)}</span></li>)}</ul>
      </Floating>
    </>
  )
}
