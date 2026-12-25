import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { CODE_SYSTEMS } from '@hms/contracts'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { diagnosisText, findDiagnoses } from '../lib/clinicalTemplates'
import type { CodeHit } from '../lib/records'
import Floating from './Floating'

const SYSTEM: Record<string, string> = CODE_SYSTEMS
// eslint-disable-next-line react-refresh/only-export-components
export const listOf = (d: string) => d.split(/;\s*|\n/).map((x) => x.trim()).filter(Boolean)
/**
 * Diagnoses as a list: chosen from the common ones or typed in the doctor's own words. What stands in the box counts even without Enter. A chosen one carries its
 * code in brackets, and from that the server keeps the coded entry (dxText.ts). Where the hospital has the medical records module, its own code lists are searched too.
 */
export default function DiagnosisBox({ value, onChange, last, inputRef: given, invalid, label = 'Diagnosis', max = 1000 }: { value: string; onChange: (v: string) => void; last?: string | null; inputRef?: RefObject<HTMLInputElement | null>; invalid?: boolean; label?: string; /** The most the field may hold in all. */ max?: number }) {
  const { hasFeature, can } = useAuth(), own = useRef<HTMLInputElement>(null), inputRef = given ?? own
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const box = useRef<HTMLDivElement>(null), id = useId()
  const have = listOf(value), earlier = listOf(last ?? '').filter((x) => !have.includes(x))
  const t = q.trim().toLowerCase(), [asked, setAsked] = useState('')
  useEffect(() => { const w = setTimeout(() => setAsked(q.trim()), 180); return () => clearTimeout(w) }, [q])
  const lists = useQuery({ queryKey: ['codes', asked], queryFn: () => api<CodeHit[]>(`/codes/search?q=${encodeURIComponent(asked)}`), enabled: hasFeature('records') && can('clinical:read') && open && asked.length > 1, staleTime: 60_000 })
  const coded = !t ? [] : lists.data && asked.toLowerCase() === t ? lists.data.filter((c) => c.billable !== false).slice(0, 12).map((c) => ({ text: diagnosisText(c), hint: SYSTEM[c.system] ?? c.system })) : findDiagnoses(q).map((d) => ({ text: diagnosisText(d), hint: 'ICD-10-CM' }))
  const options = [...earlier.filter((x) => !t || x.toLowerCase().includes(t)).map((x) => ({ text: x, hint: 'Last visit' })), ...coded.filter((d) => !have.includes(d.text) && !earlier.includes(d.text))]
  const close = useCallback(() => { setOpen(false); setActive(-1) }, [])
  const add = (x: string) => { const v = x.trim().replace(/;/g, ','); if (v && !have.includes(v) && [...have, v].join('; ').length <= max) onChange([...have, v].join('; ')); setQ(''); close() }
  const onKey = (e: KeyboardEvent) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length) { e.preventDefault(); setOpen(true); setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : i < 0 ? 0 : -1) + options.length) % options.length) }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (options[active]) add(options[active].text); else if (q.trim()) add(q) }
    else if (e.key === 'Backspace' && !q && have.length) { e.preventDefault(); onChange(have.slice(0, -1).join('; ')); setQ(have[have.length - 1]!) }
    else if (e.key === 'Tab') close()
  }
  return (
    <>
      <div ref={box} onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); inputRef.current?.focus() } }} className={clsx('flex flex-wrap items-center gap-1.5 rounded-xl border bg-white px-2 py-1.5 transition focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100', invalid ? 'border-red-400' : 'border-line')}>
        {have.map((d, i) => <span key={d} className="flex max-w-full items-center gap-1 rounded-lg bg-surface py-1 pl-2.5 pr-1 text-sm font-medium ring-1 ring-line"><span className="min-w-0 break-words">{d}</span><button type="button" onClick={() => onChange(have.filter((_, j) => j !== i).join('; '))} aria-label={`Remove ${d}`} className="rounded p-1 text-muted outline-none hover:text-red-600 focus-visible:ring-2 focus-visible:ring-brand-300"><X size={13} /></button></span>)}
        <input ref={inputRef} role="combobox" aria-label={label} aria-expanded={open && options.length > 0} aria-controls={id} aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined} aria-invalid={invalid} autoComplete="off" value={q} maxLength={200}
          onChange={(e) => { setQ(e.target.value); setActive(-1); setOpen(true) }} onFocus={() => { if (!have.length) setOpen(true) }} onClick={() => setOpen(true)} onBlur={() => { if (q.trim()) add(q); close() }} onKeyDown={onKey} placeholder={have.length ? 'Add another' : 'Type a diagnosis, such as hypertension or sore throat'} className="min-w-48 flex-1 bg-transparent px-1.5 py-1 text-sm outline-none placeholder:text-slate-500" />
      </div>
      <Floating anchor={box} open={open && options.length > 0} onClose={close}>
        <ul id={id} role="listbox" aria-label="Diagnoses">{options.map((o, i) => <li key={`${o.hint}${o.text}`} id={`${id}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); add(o.text) }} className={clsx('flex cursor-pointer items-baseline justify-between gap-3 rounded-lg px-2.5 py-2 text-sm', i === active && 'bg-brand-50')}><span>{o.text}</span><span className="shrink-0 text-xs text-muted">{o.hint}</span></li>)}</ul>
      </Floating>
    </>
  )
}
