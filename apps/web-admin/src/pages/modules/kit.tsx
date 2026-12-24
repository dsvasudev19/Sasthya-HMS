import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Problem } from '../../components/States'
import { Button, Modal, toast } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'

// What the blood bank, diet, ambulance and payroll screens share.

export const fmtAt = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
/** "24 Dec, 2:30 pm", with the year only when it is another one. */
export const fmtWhen = (iso: string | null | undefined) => { if (!iso) return '-'; const d = new Date(iso); return `${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })}, ${fmtAt(iso)}` }
export { fmtDate }
/** For a date and time field: now, in the person's own clock. */
export const localNow = (plusMinutes = 0) => { const d = new Date(Date.now() + plusMinutes * 60_000); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) }
export const toIso = (local: string) => new Date(local).toISOString()
export const opts = (o: Record<string, string>) => Object.entries(o).map(([value, label]) => ({ value, label }))
/** Leaves out what was not filled in. */
export const filled = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined && v !== null)) as Partial<T>

/** The open tab is part of the address, so that a link or a reload comes back to it. */
export function useTab<T extends string>(keys: readonly T[]): [T, (k: T) => void] {
  const [sp, set] = useSearchParams(), t = sp.get('tab') as T
  return [keys.includes(t) ? t : keys[0]!, (k) => set({ tab: k }, { replace: true })]
}

/** Saves something, refreshes the lists it touches and says so. */
export function useSave<V = void, R = unknown>(o: { path: string | ((v: V) => string); method?: string; body?: (v: V) => unknown; keys: string[]; said?: string | ((r: R) => string | null); done?: (r: R) => void }) {
  const qc = useQueryClient()
  return useMutation<R, Error, V>({
    mutationFn: (v) => api<R>(typeof o.path === 'function' ? o.path(v) : o.path, { method: o.method ?? 'POST', ...(o.body ? { body: JSON.stringify(o.body(v)) } : {}) }),
    onSuccess: (r) => { for (const k of o.keys) void qc.invalidateQueries({ queryKey: [k] }); const s = typeof o.said === 'function' ? o.said(r) : o.said; if (s) toast(s); o.done?.(r) },
  })
}

/** A form in a window: its fields, what went wrong, and one button that says what it does. */
export function FormModal({ title, size, dirty = true, onClose, onSubmit, save, action, ready = true, danger, children, aside }: { title: string; size?: 'md' | 'lg' | 'xl'; dirty?: boolean; onClose: () => void; onSubmit: () => void; save: { isPending: boolean; error: Error | null }; action: string; ready?: boolean; danger?: boolean; children: ReactNode; aside?: ReactNode }) {
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready && !save.isPending) onSubmit() }
  return (
    <Modal title={title} onClose={onClose} size={size} dirty={dirty}>
      <form onSubmit={submit} className="space-y-4 text-sm">
        {children}
        <Problem error={save.error} />
        <div className="flex flex-wrap items-center justify-end gap-2">{aside && <div className="mr-auto">{aside}</div>}<Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant={danger ? 'danger' : 'primary'} disabled={!ready || save.isPending}>{save.isPending ? 'Please wait…' : action}</Button></div>
      </form>
    </Modal>
  )
}

export function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl px-3 py-2.5 ring-1 ring-line has-[:checked]:bg-brand-50 has-[:checked]:ring-brand-300"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-brand-700" /><span>{children}</span></label>
}

/** Two or three choices side by side, big enough for a gloved finger. */
export function Choose<T extends string>({ value, onChange, options, label }: { value: T | ''; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)} className={`min-h-11 flex-1 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200 ${value === o.value ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-ink ring-line hover:bg-surface'}`}>{o.label}</button>)}
    </div>
  )
}
