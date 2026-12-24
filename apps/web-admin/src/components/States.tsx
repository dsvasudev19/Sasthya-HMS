import clsx from 'clsx'
import { RotateCw } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Button, Field, inputCls, Modal } from './ui'

/** The three things a list can be before it is a list. */
export function Loading({ rows = 3 }: { rows?: number }) {
  return <div role="status" aria-label="Loading" className="space-y-2">{Array.from({ length: rows }, (_, i) => <div key={i} className="h-14 animate-pulse rounded-2xl bg-surface ring-1 ring-line" />)}</div>
}
export function LoadError({ error, onRetry, what }: { error: Error; onRetry: () => void; what: string }) {
  return <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-red-50 p-4 text-sm text-red-700 ring-1 ring-red-200"><span className="mr-auto">{what} could not be loaded. {error.message}</span><Button variant="ghost" onClick={onRetry}><RotateCw size={15} /> Try again</Button></div>
}
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="rounded-2xl bg-surface px-6 py-10 text-center text-sm text-muted">{children}{action && <div className="mt-4">{action}</div>}</div>
}
export function FormError({ error }: { error: Error | null | undefined }) {
  return error ? <p role="alert" className="text-sm text-red-600">{error.message}</p> : null
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { key: T; label: string; count?: number; alert?: boolean }[] }) {
  return (
    <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={value === t.key} onClick={() => onChange(t.key)}
          className={clsx('-mb-px whitespace-nowrap border-b-2 px-3.5 py-2.5 text-sm font-medium outline-none focus-visible:rounded-lg focus-visible:ring-4 focus-visible:ring-brand-100', value === t.key ? 'border-brand-600 text-brand-700' : 'border-transparent text-muted hover:text-ink')}>
          {t.label}{t.count !== undefined && t.count > 0 && <span className={clsx('ml-1.5 rounded-full px-2 py-0.5 text-xs font-semibold', t.alert ? 'bg-amber-100 text-amber-800' : 'bg-surface text-muted ring-1 ring-line')}>{t.count}</span>}
        </button>
      ))}
    </div>
  )
}

export const toPaise = (rupees: string) => Math.round(Number(rupees || 0) * 100)
/** Rupees typed as text, so a half-typed "12." is never rewritten under the cursor. */
export function MoneyInput({ value, onChange, placeholder, autoFocus, disabled, className, label }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; disabled?: boolean; className?: string; label?: string }) {
  return <input className={clsx(inputCls, className)} inputMode="decimal" aria-label={label} value={value} placeholder={placeholder} autoFocus={autoFocus} disabled={disabled} onChange={(e) => { const v = e.target.value.replace(/[^\d.]/g, ''); if (/^\d*\.?\d{0,2}$/.test(v)) onChange(v) }} />
}

export function Pill({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={clsx('inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold', className)}>{children}</span>
}

/** Asks before something that cannot be undone, with a reason when the record needs one. */
export function ReasonModal({ title, body, action, pending, error, onSubmit, onClose, needReason = true, label = 'Reason (kept on the record)', children }: { title: string; body?: ReactNode; action: string; pending: boolean; error?: Error | null; onSubmit: (reason: string) => void; onClose: () => void; needReason?: boolean; label?: string; children?: ReactNode }) {
  const [reason, setReason] = useState('')
  return (
    <Modal title={title} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSubmit(reason.trim()) }}>
        {body && <div className="text-sm text-muted">{body}</div>}
        {children}
        {needReason && <Field label={label}><textarea className={inputCls} rows={2} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
        <FormError error={error} />
        <div className="flex gap-2"><Button type="submit" className="flex-1" disabled={pending || (needReason && reason.trim().length < 3)}>{pending ? 'Saving…' : action}</Button><Button type="button" variant="ghost" onClick={onClose}>Back</Button></div>
      </form>
    </Modal>
  )
}
