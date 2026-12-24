import clsx from 'clsx'
import { AlertTriangle, Lock, RefreshCw } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { Button, inputCls } from './ui'

// What a page, a list or a form shows when it has nothing to show yet, nothing at all, or went wrong. One set, for both web apps.

export const Loading = ({ children = 'Loading…' }: { children?: ReactNode }) => <p role="status" className="py-10 text-center text-sm text-muted">{children}</p>
export const Empty = ({ children, action }: { children: ReactNode; action?: ReactNode }) => <div className="py-10 text-center text-sm text-muted">{children}{action && <div className="mt-4">{action}</div>}</div>

/** Something could not be loaded: what the server said, and a way to try again. Being refused is not a fault, so it reads differently and offers no retry. */
export function LoadError({ error, retry, what = 'This page' }: { error: unknown; retry?: () => void; what?: string }) {
  const status = (error as { status?: number } | null)?.status, refused = status === 403
  const message = status !== undefined && status < 500 ? (error as Error).message : `${what} could not be loaded. Check the connection and try again.`
  return (
    <div role="alert" className="rounded-2xl bg-surface px-6 py-10 text-center text-sm ring-1 ring-line">
      {refused ? <Lock className="mx-auto mb-2 text-muted" size={22} /> : <AlertTriangle className="mx-auto mb-2 text-amber-600" size={22} />}
      <p className="mx-auto max-w-lg text-ink">{message}</p>
      {!refused && retry && <Button type="button" variant="ghost" className="mt-4" onClick={retry}><RefreshCw size={14} /> Try again</Button>}
    </div>
  )
}

interface Query<T> { data: T | undefined; error: Error | null; refetch: () => unknown }
/** A query and what to draw once it has an answer. What was loaded before stays on screen when a refresh fails. */
export function Load<T>({ q, what, children }: { q: Query<T>; /** As it stands at the start of a sentence: "The price list". */ what: string; children?: (data: T) => ReactNode }) {
  if (q.data !== undefined) return <>{children?.(q.data)}</>
  return q.error ? <LoadError error={q.error} retry={() => void q.refetch()} what={what} /> : <Loading />
}

/** The server's words about a form or a button that did not work. */
export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null
  return <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600">{(error as Error).message}{retry && <button type="button" onClick={retry} className="font-semibold underline underline-offset-2">Try again</button>}</p>
}

/** Things to know about, which do not stop the work. */
export function Notice({ title, items, children, tone = 'amber' }: { title?: string; items?: string[]; children?: ReactNode; tone?: 'amber' | 'red' }) {
  if (!children && !items?.length) return null
  return (
    <div role="status" className={clsx('flex gap-2.5 rounded-xl px-4 py-3 text-sm ring-1', tone === 'red' ? 'bg-red-50 text-red-800 ring-red-200' : 'bg-amber-50 text-amber-900 ring-amber-200')}>
      <AlertTriangle size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 space-y-1">{title && <p className="font-semibold">{title}</p>}{items && (items.length === 1 ? <p>{items[0]}</p> : <ul className="list-disc space-y-0.5 pl-4">{items.map((x) => <li key={x}>{x}</li>)}</ul>)}{children}</div>
    </div>
  )
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { key: T; label: string; count?: number; alert?: boolean }[] }) {
  const bar = useRef<HTMLDivElement>(null)
  // On a narrow screen the open tab can be past the edge.
  // Only the strip moves, sideways. The page stays where it is, also when the tabs are further down.
  useEffect(() => {
    const box = bar.current, tab = box?.querySelector('[aria-selected=true]')
    if (!box || !tab) return
    const b = box.getBoundingClientRect(), t = tab.getBoundingClientRect()
    if (t.left < b.left) box.scrollLeft -= b.left - t.left
    else if (t.right > b.right) box.scrollLeft += t.right - b.right
  }, [value])
  return (
    <div ref={bar} role="tablist" className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={value === t.key} onClick={() => onChange(t.key)}
          className={clsx('-mb-px whitespace-nowrap border-b-2 px-3.5 py-2.5 text-sm font-medium outline-none focus-visible:rounded-lg focus-visible:ring-4 focus-visible:ring-brand-100', value === t.key ? 'border-brand-600 text-brand-700' : 'border-transparent text-muted hover:text-ink')}>
          {t.label}{t.count !== undefined && t.count > 0 && <span className={clsx('ml-1.5 rounded-full px-2 py-0.5 text-xs font-semibold', t.alert ? 'bg-amber-100 text-amber-800' : 'bg-surface text-muted ring-1 ring-line')}>{t.count}</span>}
        </button>
      ))}
    </div>
  )
}

export function Pill({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={clsx('inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold', className)}>{children}</span>
}

export const toPaise = (rupees: string) => Math.round(Number(rupees || 0) * 100)
/** Rupees typed as text, so a half-typed "12." is never rewritten under the cursor. */
export function MoneyInput({ value, onChange, placeholder, autoFocus, disabled, className, label }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; disabled?: boolean; className?: string; label?: string }) {
  return <input className={clsx(inputCls, className)} inputMode="decimal" aria-label={label} value={value} placeholder={placeholder} autoFocus={autoFocus} disabled={disabled} onChange={(e) => { const v = e.target.value.replace(/[^\d.]/g, ''); if (/^\d*\.?\d{0,2}$/.test(v)) onChange(v) }} />
}
