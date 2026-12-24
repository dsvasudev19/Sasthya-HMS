import { AlertTriangle, RefreshCw } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button, Modal } from './ui'

interface Query<T> { data: T | undefined; error: Error | null; isPending: boolean; refetch: () => unknown }

/** The three states every screen has before it has data: waiting, failed with a way to try again, and ready. */
export function Load<T>({ q, what, children }: { q: Query<T>; what: string; children: (data: T) => ReactNode }) {
  if (q.data !== undefined) return <>{children(q.data)}</>
  if (q.error) return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-red-50 p-4 text-sm text-red-800 ring-1 ring-red-200">
      <span className="mr-auto">Could not load {what}. {q.error.message}</span>
      <Button type="button" variant="ghost" className="!py-2" onClick={() => void q.refetch()}><RefreshCw size={14} /> Try again</Button>
    </div>
  )
  return <p role="status" className="py-8 text-center text-sm text-muted">Loading {what}…</p>
}

/** Things to know about, which do not stop the work. */
export function Notice({ title, items, children, tone = 'amber' }: { title?: string; items?: string[]; children?: ReactNode; tone?: 'amber' | 'red' }) {
  if (!children && !items?.length) return null
  return (
    <div role="status" className={`flex gap-2.5 rounded-xl px-4 py-3 text-sm ring-1 ${tone === 'red' ? 'bg-red-50 text-red-800 ring-red-200' : 'bg-amber-50 text-amber-900 ring-amber-200'}`}>
      <AlertTriangle size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 space-y-1">{title && <p className="font-semibold">{title}</p>}{items && (items.length === 1 ? <p>{items[0]}</p> : <ul className="list-disc space-y-0.5 pl-4">{items.map((x) => <li key={x}>{x}</li>)}</ul>)}{children}</div>
    </div>
  )
}

/** Asked before anything that cannot be undone. */
export function ConfirmModal({ title, children, action, busy, error, onConfirm, onClose }: { title: string; children: ReactNode; action: string; busy?: boolean; error?: Error | null; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4 text-sm">
        {children}
        {error && <p role="alert" className="text-red-600">{error.message}</p>}
        <div className="flex gap-2"><Button type="button" variant="ghost" className="flex-1" onClick={onClose}>Go back</Button><Button type="button" className="flex-1" disabled={busy} onClick={onConfirm}>{busy ? 'Working…' : action}</Button></div>
      </div>
    </Modal>
  )
}
