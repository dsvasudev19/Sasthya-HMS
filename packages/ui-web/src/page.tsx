import clsx from 'clsx'
import { CheckCircle2, MoreHorizontal, Search, X, XCircle } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import Floating from './Floating'

// The parts every page is made of, so that all screens line up and read the same way.

/** The top of a page: what it is, one line on what it is for, and its actions on the right. One primary action at most. */
export function PageHeader({ title, sub, children, back }: { title: ReactNode; sub?: ReactNode; children?: ReactNode; /** A link back to the list this page came from. */ back?: ReactNode }) {
  return (
    <div className="mb-5">
      {back && <div className="mb-1.5 text-sm text-muted">{back}</div>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
        <div className="mr-auto min-w-0"><h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">{title}</h1>{sub && <p className="mt-0.5 text-sm text-muted">{sub}</p>}</div>
        {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
      </div>
    </div>
  )
}

/** Filters and search above a list. */
export const Toolbar = ({ children }: { children: ReactNode }) => <div className="mb-4 flex flex-wrap items-center gap-2">{children}</div>

export function SearchBox({ value, onChange, placeholder, label, className, autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; /** Read out by a screen reader. */ label: string; className?: string; autoFocus?: boolean }) {
  return (
    <div className={clsx('flex min-w-56 items-center gap-2 rounded-xl border border-line bg-white px-3.5 focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100', className)}>
      <Search size={16} className="shrink-0 text-muted" aria-hidden />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={label} autoFocus={autoFocus} className="w-full bg-transparent py-2.5 text-sm outline-none placeholder:text-slate-500" />
      {value && <button type="button" onClick={() => onChange('')} aria-label="Clear the search" className="rounded-md p-1 text-muted hover:text-ink"><X size={14} /></button>}
    </div>
  )
}

export interface Column { label: ReactNode; /** Numbers and money line up on the right. */ right?: boolean; className?: string; /** For a column with no words, such as actions. */ sr?: string }
/** A list. Head and rows share one look; it scrolls sideways inside itself rather than pushing the page. `empty` is drawn when there are no rows. */
export function Table({ head, children, minWidth = 640, empty, label, dense }: { head: (string | Column)[]; children?: ReactNode; minWidth?: number; empty?: ReactNode; label: string; dense?: boolean }) {
  // A wide list without a link or a button in it can only be moved sideways with the keyboard when it takes the focus itself.
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { const b = box.current; if (b) b.tabIndex = b.scrollWidth > b.clientWidth && !b.querySelector('a, button, input') ? 0 : -1 })
  return (
    <div ref={box} className="relative overflow-x-auto rounded-2xl ring-1 ring-line outline-none focus-visible:ring-4 focus-visible:ring-brand-200" tabIndex={-1}>
      <table aria-label={label} className={clsx('w-full text-left text-sm [&_td]:align-middle', dense ? '[&_td]:px-3 [&_td]:py-2 [&_th]:px-3 [&_th]:py-2.5' : '[&_td]:px-4 [&_td]:py-3 [&_th]:px-4 [&_th]:py-3')} style={{ minWidth }}>
        <thead className="bg-surface text-xs font-semibold text-muted"><tr>{head.map((h, i) => { const c = typeof h === 'string' ? { label: h } : h; return <th key={i} scope="col" className={clsx('whitespace-nowrap', c.right && 'text-right', c.className)}>{c.label}{c.sr && <span className="sr-only">{c.sr}</span>}</th> })}</tr></thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
      {empty}
    </div>
  )
}
/** Under a list that comes a page at a time. Draws nothing when everything fits on one page. */
export function Pager({ page, size, total, onPage, busy }: { page: number; size: number; total: number; onPage: (page: number) => void; busy?: boolean }) {
  const pages = Math.max(1, Math.ceil(total / size))
  if (total <= size) return null
  const btn = 'rounded-lg px-3 py-1.5 text-sm font-medium ring-1 ring-line outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200 disabled:opacity-40 disabled:hover:bg-transparent pointer-coarse:min-h-11'
  return (
    <nav aria-label="Pages" aria-busy={busy} className="mt-3 flex flex-wrap items-center justify-end gap-2">
      <p className="mr-auto text-sm text-muted tabular-nums" role="status">{(page - 1) * size + 1} to {Math.min(page * size, total)} of {total}</p>
      <button type="button" className={btn} disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <span className="text-sm text-muted tabular-nums">Page {page} of {pages}</span>
      <button type="button" className={btn} disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </nav>
  )
}
/** Money and counts in a table: right aligned, digits of equal width. */
export const numCls = 'text-right tabular-nums whitespace-nowrap'
/** A row that opens something. Give the row's name a real link or button inside, so the keyboard reaches it too. */
export const rowCls = 'cursor-pointer hover:bg-surface/60 focus-within:bg-surface/60'

export interface MenuItem { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean; hint?: string }
/** The less common actions on a row, in words, behind one button. Arrow keys move, Escape closes. */
export function RowMenu({ items, label }: { items: (MenuItem | false | null | undefined)[]; /** Whose actions: "Actions for Asha". */ label: string }) {
  const list = items.filter(Boolean) as MenuItem[]
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useEffect(() => { if (open) requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus()) }, [open])
  if (!list.length) return null
  const move = (d: number) => { const all = Array.from(box.current?.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)') ?? []); all[(all.indexOf(document.activeElement as HTMLElement) + d + all.length) % all.length]?.focus() }
  return (
    <>
      <button ref={btn} type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={(e) => { e.stopPropagation(); setOpen(!open) }} className="inline-grid place-items-center rounded-lg p-2 text-muted outline-none hover:bg-surface pointer-coarse:min-h-11 pointer-coarse:min-w-11 hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200"><MoreHorizontal size={18} /></button>
      <Floating anchor={btn} open={open} onClose={close} minWidth={220}>
        <div ref={box} role="menu" aria-label={label} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); move(1) } else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) } else if (e.key === 'Tab') { close(); btn.current?.focus() } }}>
          {list.map((i) => (
            <button key={i.label} role="menuitem" type="button" disabled={i.disabled} onClick={() => { close(); btn.current?.focus(); i.onSelect() }} className={clsx('flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm outline-none hover:bg-surface focus:bg-surface disabled:opacity-50', i.danger && 'text-red-600')}>
              {i.icon}<span className="min-w-0"><span className="block">{i.label}</span>{i.hint && <span className="block text-xs text-muted">{i.hint}</span>}</span>
            </button>
          ))}
        </div>
      </Floating>
    </>
  )
}

/** A question and its answer, for the facts at the top of a record. */
export const Fact = ({ label, children }: { label: string; children: ReactNode }) => <div className="min-w-0"><dt className="text-xs text-muted">{label}</dt><dd className="mt-0.5 text-sm font-medium text-ink">{children ?? '-'}</dd></div>

// ── short messages after an action ──

interface Said { id: number; text: string; tone: 'good' | 'bad' }
let said: Said[] = [], next = 1
const heard = new Set<() => void>()
const tell = () => heard.forEach((f) => f())
const drop = (id: number) => { said = said.filter((s) => s.id !== id); tell() }
/** Says that something worked, for a few seconds: `toast('Appointment moved')`. A failure stays until it is closed; show it next to the form or button when there is one. */
export function toast(text: string, tone: Said['tone'] = 'good') {
  const id = next++
  said = [...said.filter((s) => s.text !== text), { id, text, tone }].slice(-3)
  tell()
  if (tone === 'good') setTimeout(() => drop(id), 5000)
}
/** Drawn once per app. */
export function Toaster() {
  const list = useSyncExternalStore((f) => { heard.add(f); return () => heard.delete(f) }, () => said)
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[80] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2" aria-live="polite">
      {list.map((s) => (
        <div key={s.id} role={s.tone === 'bad' ? 'alert' : 'status'} className="pointer-events-auto flex items-start gap-2.5 rounded-xl bg-white px-4 py-3 text-sm text-ink shadow-xl ring-1 ring-line">
          {s.tone === 'bad' ? <XCircle size={18} className="mt-px shrink-0 text-red-600" /> : <CheckCircle2 size={18} className="mt-px shrink-0 text-emerald-600" />}
          <span className="min-w-0 flex-1">{s.text}</span>
          <button type="button" onClick={() => drop(s.id)} aria-label="Close this message" className="rounded p-0.5 text-muted hover:text-ink"><X size={14} /></button>
        </div>
      ))}
    </div>
  )
}

/** Asks the browser to warn before the tab is closed or reloaded with unsaved work. */
export function useLeaveWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const f = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', f)
    return () => window.removeEventListener('beforeunload', f)
  }, [dirty])
}
