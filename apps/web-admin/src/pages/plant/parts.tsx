import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Camera, Download } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useScan, useScanner } from '../../lib/scan'
import { api, downloadFile } from '../../lib/api'
import { fmtDate, fmtTime } from '../../lib/format'
import { Button, Field, inputCls, toast } from '../../components/ui'

/** Shared by the equipment, sterile supply and waste screens. */

export const post = <T,>(path: string, body: unknown = {}, method = 'POST') => api<T>(path, { method, body: JSON.stringify(body) })

/** Sends one change, then refreshes the lists of that module. `said` is shown when it worked. */
export function useSend<T = unknown>(module: string, o: { said?: string | ((r: T) => string); done?: (r: T) => void } = {}) {
  const qc = useQueryClient()
  return useMutation<T, Error, { path: string; body?: unknown; method?: string }>({
    mutationFn: (v) => post<T>(v.path, v.body, v.method),
    onSuccess: (r) => { for (const k of [module, 'tasks', 'inbox']) void qc.invalidateQueries({ queryKey: [k] }); if (o.said) toast(typeof o.said === 'string' ? o.said : o.said(r)); o.done?.(r) },
  })
}

/** NOT_SENT → Not sent */
export const plain = (s: string | null | undefined) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : '-')
export const when = (iso: string | null | undefined) => (iso ? `${fmtDate(iso)}, ${fmtTime(iso)}` : '-')
/** The value a "date and time" box takes, in the clock on the wall. */
export const localNow = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
export const kg = (grams: number) => `${(grams / 1000).toLocaleString('en-IN', { maximumFractionDigits: 3 })} kg`
/** "3 days 4 h", "2 h 10 min" */
export function span(ms: number) {
  const min = Math.max(0, Math.round(ms / 60_000)), d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60
  return d ? `${d} day${d === 1 ? '' : 's'}${h ? ` ${h} h` : ''}` : h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`
}

/** A number typed as text, so that a half-typed "12." is left alone. */
export function NumberInput({ value, onChange, decimals = 0, label, className, placeholder, autoFocus }: { value: string; onChange: (v: string) => void; decimals?: number; label?: string; className?: string; placeholder?: string; autoFocus?: boolean }) {
  return <input className={clsx(inputCls, className)} inputMode={decimals ? 'decimal' : 'numeric'} aria-label={label} value={value} placeholder={placeholder} autoFocus={autoFocus} onChange={(e) => { if (new RegExp(decimals ? `^\\d*\\.?\\d{0,${decimals}}$` : '^\\d*$').test(e.target.value)) onChange(e.target.value) }} />
}

/** The number on a label: typed, read by a handheld scanner, or with the camera. Scans go here while it is on screen. */
export function CodeField({ label, value, onChange, onCode, hint, error, autoFocus, required }: { label: string; value: string; onChange: (v: string) => void; onCode?: (code: string) => void; hint?: ReactNode; error?: string | null; autoFocus?: boolean; required?: boolean }) {
  const { openCamera } = useScan()
  useScanner((code) => { onChange(code); onCode?.(code); return true })
  return (
    <Field label={label} hint={hint} error={error} required={required}>
      <span className="flex gap-2">
        <input className={inputCls} value={value} autoFocus={autoFocus} autoComplete="off" onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && onCode && value.trim()) { e.preventDefault(); onCode(value.trim()) } }} />
        <Button type="button" variant="ghost" className="shrink-0" onClick={() => openCamera(false)}><Camera size={16} /> <span className="hidden sm:inline">Camera</span></Button>
      </span>
    </Field>
  )
}

export function DownloadButton({ path, name, children }: { path: string; name: string; children: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const go = async () => { setBusy(true); try { await downloadFile(path, name) } catch (e) { toast((e as Error).message, 'bad') } finally { setBusy(false) } }
  return <Button type="button" variant="ghost" disabled={busy} onClick={() => void go()}><Download size={15} /> {busy ? 'Preparing…' : children}</Button>
}

export const Section = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => (
  <section className="rounded-2xl p-4 ring-1 ring-line"><div className="mb-3 flex flex-wrap items-center gap-2"><h2 className="mr-auto font-semibold">{title}</h2>{action}</div>{children}</section>
)
export const PILL = { good: 'bg-emerald-100 text-emerald-800', warn: 'bg-amber-100 text-amber-800', bad: 'bg-red-100 text-red-700', plain: 'bg-surface text-muted ring-1 ring-line', info: 'bg-sky-100 text-sky-800' } as const
