import clsx from 'clsx'
import { X } from 'lucide-react'
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'

export const initials = (name: string | null | undefined) =>
  (name ?? '?').replace(/^Dr\.?\s+/i, '').split(' ').filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('')

type Look = { /** primary: the one thing this page or form is for. danger: cannot be taken back. quiet: a small action inside a row or card. */ variant?: 'primary' | 'ghost' | 'danger' | 'quiet'; size?: 'sm' | 'md' }
/** The look of a button, for a link that is shown as one. */
export const buttonCls = ({ variant = 'primary', size = 'md' }: Look = {}, className?: string) => clsx(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl font-semibold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-200 disabled:cursor-not-allowed disabled:opacity-50',
  size === 'sm' ? 'px-3 py-1.5 text-xs' : 'px-4 py-2.5 text-sm', 'pointer-coarse:min-h-11', // a finger needs more room than a mouse
  { primary: 'bg-brand-700 text-white shadow-sm hover:bg-brand-800', ghost: 'bg-white text-ink ring-1 ring-line hover:bg-surface', danger: 'bg-red-600 text-white shadow-sm hover:bg-red-700', quiet: 'text-brand-700 hover:bg-brand-50' }[variant],
  className,
)
export function Button({ variant, size, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & Look & { ref?: Ref<HTMLButtonElement> }) {
  return <button {...p} className={buttonCls({ variant, size }, className)} />
}

const STATUS: Record<string, { label: string; cls: string }> = {
  COMPLETED: { label: 'Completed', cls: 'bg-brand-100 text-brand-700' },
  IN_PROGRESS: { label: 'In consultation', cls: 'bg-brand-800 text-white' },
  CHECKED_IN: { label: 'Waiting', cls: 'bg-amber-100 text-amber-700' },
  SCHEDULED: { label: 'Scheduled', cls: 'bg-sky-100 text-sky-700' },
  CANCELLED: { label: 'Cancelled', cls: 'bg-red-100 text-red-600' },
  NO_SHOW: { label: 'No show', cls: 'bg-stone-200 text-stone-600' },
}

export function StatusBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, cls: 'bg-stone-100 text-stone-600' }
  return <span className={clsx('inline-block rounded-full px-3 py-1 text-xs font-semibold', s.cls)}>{s.label}</span>
}

export function Avatar({ name, className }: { name: string | null | undefined; className?: string }) {
  return (
    <span aria-hidden className={clsx('grid size-10 place-items-center rounded-xl bg-brand-100 text-sm font-bold text-brand-800', className)}>
      {initials(name)}
    </span>
  )
}

/** One box and its label. For a set of buttons or chips use `group`: a label around several controls would press the first one when its words are clicked. */
export function Field({ label, children, hint, error, required, group, className }: { label: string; children: ReactNode; hint?: ReactNode; error?: string | null; required?: boolean; group?: boolean; className?: string }) {
  const Tag = group ? 'div' : 'label'
  return (
    <Tag {...(group ? { role: 'group', 'aria-label': label } : {})} className={clsx('block text-sm font-medium text-ink', className)}>
      {label}{required && <span className="text-red-600" aria-hidden> *</span>}
      <div className="mt-1.5">{children}</div>
      {hint && !error && <p className="mt-1 text-xs font-normal text-muted">{hint}</p>}
      {error && <p role="alert" className="mt-1 text-xs font-normal text-red-600">{error}</p>}
    </Tag>
  )
}

export const inputCls =
  'w-full rounded-xl border border-line bg-white px-3.5 py-2.5 text-sm outline-none transition placeholder:text-slate-500 focus:border-brand-500 focus:ring-4 focus:ring-brand-100'

/** Open dialogs, oldest first: only the newest answers Escape and Tab. */
const openDialogs: symbol[] = []
const TYPED = Symbol('typed')
type Marked = Event & { [TYPED]?: boolean }

/**
 * A dialog. Once something was typed or chosen in it, Escape, a press outside and the cross ask before throwing it away; a form's own Cancel button closes at once.
 * `dirty` settles it from outside: true when there is unsaved work the dialog cannot see, false when what was typed does not matter (a search box).
 */
export function Modal({ title, onClose, children, size = 'md', dirty }: { title: string; onClose: () => void; children: ReactNode; size?: 'md' | 'lg' | 'xl'; dirty?: boolean }) {
  const box = useRef<HTMLDivElement>(null), stay = useRef<HTMLButtonElement>(null)
  const typed = useRef(false)
  const [asking, setAsking] = useState(false)
  const unsaved = () => dirty ?? typed.current
  const leave = () => { if (unsaved()) setAsking(true); else onClose() }
  const close = useRef(leave)
  close.current = leave
  const askingNow = useRef(false)
  askingNow.current = asking
  useEffect(() => { if (asking) stay.current?.focus() }, [asking])
  // A real dialog: focus moves in, Tab stays inside, Escape closes, and focus returns to what opened it.
  useEffect(() => {
    const me = Symbol(), before = document.activeElement as HTMLElement | null
    openDialogs.push(me)
    const root = box.current
    const focusable = () => Array.from(root?.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])') ?? []).filter((el) => el.offsetParent !== null)
    if (root && !root.contains(document.activeElement)) (focusable().find((el) => el.tagName !== 'BUTTON' || el.getAttribute('aria-label') !== 'Close') ?? root).focus()
    const onKey = (e: KeyboardEvent) => {
      if (openDialogs[openDialogs.length - 1] !== me) return
      if (e.key === 'Escape' && !document.querySelector('[role="listbox"], [role="menu"]')) { e.stopImmediatePropagation(); if (askingNow.current) setAsking(false); else close.current(); return }
      if (e.key !== 'Tab') return
      const f = focusable(); if (f.length === 0) return
      const first = f[0]!, last = f[f.length - 1]!
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => { openDialogs.splice(openDialogs.indexOf(me), 1); document.removeEventListener('keydown', onKey); before?.focus?.() }
  }, [])
  // React passes events up through dialogs opened from this one; typing in those is theirs, not ours.
  const note = (e: { nativeEvent: Event; target: EventTarget }) => {
    const ev = e.nativeEvent as Marked
    if (ev[TYPED]) return
    ev[TYPED] = true
    if (ev.isTrusted !== false && !(e.target as HTMLElement).closest?.('[data-not-saved]')) typed.current = true
  }
  const choose = (e: { nativeEvent: Event; target: EventTarget }) => { const t = (e.target as HTMLElement).closest?.('[role="option"], [aria-pressed], [role="radio"], [role="checkbox"], [role="switch"]'); if (t) note(e); else (e.nativeEvent as Marked)[TYPED] = true }
  // Rendered on the page body so no scrolling, sticky or transformed ancestor can trap it behind other layers.
  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) leave() }} onInput={note} onClick={choose}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className={clsx('max-h-[92vh] w-full overflow-y-auto rounded-card bg-white p-6 shadow-xl outline-none', size === 'md' ? 'max-w-md' : size === 'lg' ? 'max-w-2xl' : 'max-w-4xl')}>
        {asking && (
          <div role="alertdialog" aria-label="Close without saving?" className="sticky -top-6 z-10 -mx-6 -mt-6 mb-5 flex flex-wrap items-center gap-2 rounded-t-card border-b border-amber-200 bg-amber-50 px-6 py-3 text-sm text-amber-900">
            <p className="mr-auto font-medium">Close without saving? What you entered here will be lost.</p>
            <Button ref={stay} size="sm" type="button" variant="ghost" onClick={() => setAsking(false)}>Keep editing</Button>
            <Button size="sm" type="button" variant="danger" onClick={onClose}>Close without saving</Button>
          </div>
        )}
        <div className="mb-5 flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button type="button" onClick={leave} className="rounded-lg p-1.5 text-muted outline-none hover:bg-surface hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200" aria-label="Close"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  )
}

// ── navigation chrome shared by every app's sidebar ──

/** The sidebar's logo block. */
export function SidebarBrand({ sub, icon }: { sub?: string; icon: ReactNode }) {
  return (
    <div className="mb-7 px-3">
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 place-items-center rounded-xl bg-brand-500 text-white shadow-lg shadow-brand-500/30">{icon}</span>
        <span className="text-xl font-bold tracking-tight text-white">Swasthya</span>
      </div>
      {sub && <p className="mt-2 truncate text-xs font-medium text-[#6edad3]" title={sub}>{sub}</p>}
    </div>
  )
}

export const sidebarCls = 'hidden h-full w-64 shrink-0 flex-col bg-sidebar px-3 py-5 lg:flex'
export const navGroupCls = 'mb-1.5 px-3 text-xs font-semibold text-slate-400'
/** One sidebar link: a quiet row that lights up with a teal edge when it is the current page. */
export const navLinkCls = (active: boolean) =>
  clsx(
    'group relative flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-brand-400',
    active ? 'bg-white/10 text-white' : 'text-sidebar-text hover:bg-white/5 hover:text-white',
    active && "before:absolute before:-left-3 before:top-2 before:bottom-2 before:w-1 before:rounded-r-full before:bg-brand-400 before:content-['']",
  )
