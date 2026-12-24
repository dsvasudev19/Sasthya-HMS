import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Search, Star } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { api } from '../lib/api'
import type { CodeHit } from '../lib/records'
import Floating from './Floating'

/** Finds a diagnosis by code, by official words or by everyday words. Before anything is typed it offers favourites and what this person used lately. */
export default function CodeSearch({ onPick, onFreeText, placeholder = 'Search a diagnosis or a code', autoFocus }: { onPick: (c: CodeHit) => void; onFreeText?: (text: string) => void; placeholder?: string; autoFocus?: boolean }) {
  const qc = useQueryClient()
  const [q, setQ] = useState(''), [asked, setAsked] = useState(''), [open, setOpen] = useState(false), [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { const t = setTimeout(() => setAsked(q.trim()), 180); return () => clearTimeout(t) }, [q])
  const mine = useQuery({ queryKey: ['codes-mine'], queryFn: () => api<{ favourites: (CodeHit & { id: string })[]; recent: CodeHit[] }>('/codes/mine'), enabled: open, staleTime: 60_000 })
  const found = useQuery({ queryKey: ['codes', asked], queryFn: () => api<CodeHit[]>(`/codes/search?q=${encodeURIComponent(asked)}`), enabled: open && asked.length > 1, staleTime: 60_000 })
  const favs = mine.data?.favourites ?? [], searching = asked.length > 1
  const list: CodeHit[] = searching ? (found.data ?? []) : [...favs, ...(mine.data?.recent ?? []).filter((r) => !favs.some((f) => f.code === r.code && f.system === r.system))]
  const star = useMutation({ mutationFn: (c: CodeHit) => { const f = favs.find((x) => x.code === c.code && x.system === c.system); return f ? api(`/codes/favourites/${f.id}`, { method: 'DELETE' }) : api('/codes/favourites', { method: 'POST', body: JSON.stringify({ system: c.system, version: c.version, code: c.code, title: c.title }) }) }, onSuccess: () => qc.invalidateQueries({ queryKey: ['codes-mine'] }) })
  const close = useCallback(() => setOpen(false), [])
  const pick = (c: CodeHit) => { if (c.billable === false) return; onPick(c); setQ(''); setAsked(''); setOpen(false) }
  const free = () => { if (onFreeText && q.trim().length > 1) { onFreeText(q.trim()); setQ(''); setAsked(''); setOpen(false) } }
  const total = list.length + (onFreeText && q.trim().length > 1 ? 1 : 0)
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(total - 1, i + 1)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)) }
    else if (e.key === 'Enter' && open) { e.preventDefault(); if (asked === q.trim() && list[active]) pick(list[active]!); else if (asked === q.trim()) free() } else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false) }
  }
  return (
    <>
      <div ref={box} className="flex items-center gap-3 rounded-xl border border-line bg-white px-4 py-2.5 transition focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100"><Search size={16} className="shrink-0 text-muted" /><input value={q} autoFocus={autoFocus} onChange={(e) => { setQ(e.target.value); setActive(0); setOpen(true) }} onFocus={() => setOpen(true)} onKeyDown={onKey} placeholder={placeholder} aria-label={placeholder} role="combobox" aria-expanded={open} className="w-full bg-transparent text-sm outline-none" /></div>
      <Floating anchor={box} open={open} onClose={close} minWidth={380} maxHeight={320}>
        {!searching && list.length > 0 && <p className="px-3 pb-1 pt-2 text-xs font-semibold text-muted">Your favourites and what you used lately</p>}
        <ul role="listbox" aria-label="Diagnoses">{list.map((c, i) => { const fav = favs.some((f) => f.code === c.code && f.system === c.system); return (
          <li key={`${c.system}${c.code}`} role="option" aria-selected={i === active} aria-disabled={c.billable === false} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(c) }} className={clsx('flex items-center gap-3 rounded-xl px-3 py-2 text-sm', c.billable === false ? 'text-muted' : 'cursor-pointer', i === active && 'bg-brand-50')}>
            <span className="w-16 shrink-0 font-mono text-xs font-bold text-brand-700">{c.code}</span><span className="min-w-0 flex-1">{c.title}{c.billable === false && <span className="ml-1 text-xs">(heading: choose one under it)</span>}</span>
            {c.billable !== false && <button type="button" tabIndex={-1} aria-label={fav ? `Take ${c.code} out of favourites` : `Add ${c.code} to favourites`} className="rounded-full p-1 text-muted hover:text-amber-600" onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); star.mutate(c) }}><Star size={15} fill={fav ? 'currentColor' : 'none'} className={fav ? 'text-amber-500' : undefined} /></button>}
          </li>) })}</ul>
        {list.length === 0 && <p role="status" className="px-3 py-4 text-center text-sm text-muted">{searching ? found.error ? 'The search did not work. Try again.' : found.isFetching ? 'Searching…' : 'No code matches.' : 'Type a few letters, like sugar, fever or E11.'}</p>}
        {onFreeText && q.trim().length > 1 && <button type="button" onMouseDown={(e) => { e.preventDefault(); free() }} onMouseEnter={() => setActive(list.length)} className={clsx('mt-1 w-full rounded-xl border-t border-line px-3 py-3 text-left text-sm font-semibold text-brand-700', active === list.length && 'bg-brand-50')}>Write “{q.trim()}” without a code</button>}
      </Floating>
    </>
  )
}
