import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Camera, CalendarPlus, FileText, FlaskConical, IndianRupee, Lock, Pill, ReceiptText, ScanLine, Search, Stethoscope, UserPlus, Users } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { StatusBadge } from './ui'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { useScan } from '../lib/scan'
import { ageText, rupees } from '../lib/format'
import { useMenu } from '../lib/nav'
import { LoadError } from './States'

interface Item { id: string; group: string; label: string; sub?: string; words?: string; badge?: ReactNode; icon: ReactNode; run: () => void }
interface Found {
  patients: { id: string; fullName: string; patientNo: string; phone: string | null; gender: string | null; dateOfBirth: string | null; dobEstimated?: boolean }[]
  appointments: { id: string; tokenNo: number | null; status: string; patient: { fullName: string } }[]
  invoices: { id: string; invoiceNo: string; totalPaise: number; status: string; patient: { fullName: string } | null }[]
  lab: { id: string; orderNo: string; status: string; patient: { fullName: string } }[]
  medicines: { id: string; name: string; strength: string | null }[]
  documents: { id: string; title: string; kind: string; patient: { id: string; fullName: string } }[]
}

const BILL: Record<string, string> = { PAID: 'paid', PARTIAL: 'part paid', UNPAID: 'not paid', VOID: 'void', REFUNDED: 'refunded' }
const LAB: Record<string, string> = { ORDERED: 'sample not collected yet', COLLECTED: 'waiting for results', RESULTED: 'waiting to be verified', RELEASED: 'report ready', CANCELLED: 'cancelled' }

/** Looks like something printed on a slip, wristband or label rather than a name. */
const looksLikeCode = (q: string) => !/\s/.test(q) && q.length >= 6 && /\d/.test(q) && /^[A-Za-z0-9:/._-]+$/.test(q)

/**
 * One box for everything. Ctrl or Cmd+K (or "/") opens it from any screen. Type a name, phone, bill or order number to find it, pick a page or something to do, or
 * scan: a code that is typed or scanned here is looked up and acted on exactly like a scan anywhere else. The whole of it works from the keyboard.
 */
export default function CommandPalette({ open, onClose, onNew }: { open: boolean; onClose: () => void; onNew: (what: 'appointment' | 'patient' | 'bill') => void }) {
  const nav = useNavigate()
  const { can, canStart, hasFeature, isReadOnly, lock } = useAuth()
  const menu = useMenu()
  const { scan, openCamera } = useScan()
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [active, setActive] = useState(0)
  const [waiting, setWaiting] = useState(false)
  const box = useRef<HTMLInputElement>(null), list = useRef<HTMLUListElement>(null)
  // Focus goes back to where it was when the box closes without going anywhere.
  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement | null
    setQ(''); setDq(''); setActive(0); setWaiting(false); requestAnimationFrame(() => box.current?.focus())
    return () => { if (before?.isConnected && (document.activeElement === document.body || !document.activeElement)) before.focus() }
  }, [open])
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 120); return () => clearTimeout(t) }, [q])
  const found = useQuery({ queryKey: ['palette', dq], queryFn: () => api<Found>(`/search?q=${encodeURIComponent(dq)}`), enabled: open && dq.length >= 2 && can('patients:read'), staleTime: 5000 })

  const go = (path: string) => () => { onClose(); nav(path) }
  const pages = useMemo<Item[]>(() => menu.flatMap((g) => g.items.map((p) => ({ id: `page:${p.to}`, group: 'Go to', label: p.label, words: `${p.words ?? ''} ${g.title}`, icon: p.icon, sub: p.as === 'upgrade' ? 'Not in your plan' : p.as === 'read-only' ? 'Read only' : undefined, run: go(p.as === 'upgrade' ? '/settings?tab=subscription' : p.to) }))), [menu]) // eslint-disable-line react-hooks/exhaustive-deps
  const actions = useMemo<Item[]>(() => [
    ...(can('appointments:write') && canStart() ? [{ id: 'a:walkin', group: 'Do', label: 'Check in a walk-in patient', words: 'new register arrival token front desk', icon: <UserPlus size={16} />, run: go('/checkin') }, { id: 'a:appt', group: 'Do', label: 'Book an appointment', words: 'new visit', icon: <CalendarPlus size={16} />, run: () => { onClose(); onNew('appointment') } }] : []),
    ...(can('patients:write') && canStart() ? [{ id: 'a:pat', group: 'Do', label: 'Register a patient', words: 'new', icon: <UserPlus size={16} />, run: () => { onClose(); onNew('patient') } }] : []),
    ...(can('billing:write') ? [{ id: 'a:bill', group: 'Do', label: 'New bill', words: 'invoice', icon: <ReceiptText size={16} />, run: () => { onClose(); onNew('bill') } }] : []),
    ...(can('pharmacy:pos') && hasFeature('pharmacy') ? [{ id: 'a:pos', group: 'Do', label: 'Sell at the pharmacy counter', words: 'pos medicine sale', icon: <Pill size={16} />, run: go('/pharmacy/pos') }] : []),
    ...(hasFeature('scan') || isReadOnly('scan') ? [{ id: 'a:scan', group: 'Do', label: 'Scan with the camera', words: 'barcode qr', icon: <Camera size={16} />, run: () => { onClose(); openCamera(false) } }] : []),
    { id: 'a:lock', group: 'Do', label: 'Lock the screen', words: 'switch user leave', icon: <Lock size={16} />, run: () => { onClose(); lock() } },
  ], [can, canStart, hasFeature, isReadOnly, onClose, onNew, openCamera, lock]) // eslint-disable-line react-hooks/exhaustive-deps

  const items = useMemo<Item[]>(() => {
    const query = dq.toLowerCase()
    const out: Item[] = []
    // A phone number may be a patient or a code; opening the patient changes nothing, so that comes first.
    const code: Item[] = query && looksLikeCode(dq) ? [{ id: 'code', group: 'Scan', label: `Look up code ${dq}`, sub: 'Checks in a patient, marks a sample collected, opens a bill…', icon: <ScanLine size={16} />, run: () => { onClose(); void scan(dq) } }] : []
    const f = found.data
    if (f && dq.length >= 2) {
      out.push(...f.patients.map((p) => ({ id: `p:${p.id}`, group: 'Patients', label: p.fullName, sub: [p.patientNo, p.phone, ageText(p), p.gender ? p.gender[0] + p.gender.slice(1).toLowerCase() : null].filter(Boolean).join(' · '), icon: <Users size={16} />, run: go(`/patients/${p.id}`) })))
      out.push(...f.appointments.map((a) => ({ id: `ap:${a.id}`, group: 'Visits today', label: `${a.patient.fullName}, token ${a.tokenNo}`, badge: <StatusBadge status={a.status} />, icon: <Stethoscope size={16} />, run: go(['CHECKED_IN', 'IN_PROGRESS'].includes(a.status) && can('clinical:read') ? `/consult/${a.id}` : '/appointments') })))
      out.push(...f.invoices.map((i) => ({ id: `i:${i.id}`, group: 'Bills', label: i.invoiceNo, sub: `${i.patient?.fullName ?? 'Walk-in customer'} · ${rupees(i.totalPaise)}, ${BILL[i.status] ?? ''}`, icon: <IndianRupee size={16} />, run: go(`/billing?invoice=${i.id}`) })))
      out.push(...f.lab.map((l) => ({ id: `l:${l.id}`, group: 'Lab', label: l.orderNo, sub: `${l.patient.fullName} · ${LAB[l.status] ?? ''}`, icon: <FlaskConical size={16} />, run: go(`/lab?order=${l.id}`) })))
      out.push(...f.medicines.map((m) => ({ id: `m:${m.id}`, group: 'Medicines', label: `${m.name}${m.strength ? ` ${m.strength}` : ''}`, icon: <Pill size={16} />, run: go(`/pharmacy/inventory?q=${encodeURIComponent(m.name)}`) })))
      out.push(...f.documents.map((d) => ({ id: `d:${d.id}`, group: 'Documents', label: d.title, sub: d.patient.fullName, icon: <FileText size={16} />, run: go(`/patients/${d.patient.id}`) })))
    }
    out.push(...code)
    // Every word typed has to begin some word of the label or of the other names it goes by.
    const match = (i: Item) => { const all = `${i.label} ${i.words ?? ''}`.toLowerCase().split(/[\s-]+/); return query.split(/\s+/).every((w) => all.some((x) => x.startsWith(w))) }
    const [does, goes] = [actions.filter((i) => !query || match(i)), pages.filter((i) => !query || match(i))]
    // A page asked for by its own name comes before patients who happen to be called something similar.
    if (query && goes[0] && goes[0].label.toLowerCase().startsWith(query)) out.unshift(...goes, ...does); else out.push(...(query ? [...does, ...goes] : [...goes, ...does]))
    return out
  }, [dq, found.data, pages, actions, scan, can]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setActive(0), [dq, found.data])
  // Enter pressed while the answer is still on its way opens the first result once it is here.
  const settled = q.trim() === dq && !found.isFetching
  useEffect(() => { if (waiting && settled) { setWaiting(false); items[0]?.run() } }, [waiting, settled, items])
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [active])

  if (!open) return null
  const groups = [...new Set(items.map((i) => i.group))]
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); if (settled) items[active]?.run(); else setWaiting(true) }
    else if (e.key === 'Tab') e.preventDefault() // there is nothing else to go to in here
    else if (e.key === 'Escape') { e.stopPropagation(); onClose() }
  }
  let n = -1
  return (
    <div className="fixed inset-0 z-[80] grid place-items-start justify-items-center bg-slate-950/50 px-3 pt-[6vh] sm:pt-[12vh]" onMouseDown={onClose} role="presentation">
      <div role="dialog" aria-modal="true" aria-label="Search and commands" className="w-full max-w-2xl overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-line" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-line px-5 py-4">
          <Search size={18} className="text-muted" />
          <input ref={box} data-scan="on" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} placeholder="Name, phone, bill number or page" aria-label="Search" className="w-full bg-transparent text-base outline-none placeholder:text-slate-400" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={items[active] ? `pal-${active}` : undefined} />
          <kbd className="rounded-md bg-surface px-2 py-1 text-xs font-semibold text-muted ring-1 ring-line">Esc</kbd>
        </div>
        <ul ref={list} id="palette-list" role="listbox" aria-label="Results" className="max-h-[56vh] overflow-y-auto p-2">
          {groups.map((g) => (
            <li key={g} role="presentation"><p className="px-3 pb-1 pt-2 text-xs font-semibold text-muted">{g}</p>
              <ul role="group">{items.filter((i) => i.group === g).map((i) => { n++; const idx = n; return (
                <li key={i.id} id={`pal-${idx}`} role="option" aria-selected={idx === active} onMouseEnter={() => setActive(idx)} onClick={i.run} className={clsx('flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5', idx === active ? 'bg-brand-50 text-brand-900' : '')}>
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface text-slate-600">{i.icon}</span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{i.label}</span>{i.sub && <span className="block truncate text-xs text-muted">{i.sub}</span>}</span>
                  {i.badge}
                  {idx === active && <kbd className="hidden rounded-md bg-white px-1.5 py-0.5 text-xs font-semibold text-muted ring-1 ring-line sm:block">Enter</kbd>}
                </li>) })}</ul>
            </li>
          ))}
          {found.error && dq.length >= 2 && <li className="p-2"><LoadError error={found.error} retry={() => void found.refetch()} what="The search" /></li>}
          {items.length === 0 && !found.error && <li className="px-4 py-10 text-center text-sm text-muted">{found.isFetching ? 'Searching…' : `Nothing found for “${dq}”. Try part of the name, the phone number or the number on the paper.`}</li>}
        </ul>
        <div className="hidden items-center gap-4 border-t border-line bg-surface px-5 py-2.5 text-xs text-muted sm:flex"><span>↑ ↓ to move</span><span>Enter to open</span><span>Esc to close</span></div>
      </div>
    </div>
  )
}
