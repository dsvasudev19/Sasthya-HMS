import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { FlaskConical, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import Floating from '../../components/Floating'
import { MoneyNotice } from '../../components/Money'
import { Pill } from '../../components/States'
import { Button, Field, inputCls, useLeaveWarning } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { FLAG_CLS, FLAG_LABEL, isCritical, refreshLab, resultOf } from '../../lib/lab'
import { useMoney } from '../../lib/money'
import type { Consultation, LabOrder, LabTest } from '../../lib/types'
import { ORDER_STATUS, STAND } from '../lab/status'

export function OrderLine({ o }: { o: Pick<LabOrder, 'orderNo' | 'status' | 'reportVersion' | 'items' | 'versions'> }) {
  const early = o.status !== 'RELEASED' && o.items.some((i) => i.resultedAt)
  return (
    <div className="rounded-xl px-3 py-2 text-sm ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-2"><span className="mr-auto text-muted">{o.orderNo}</span>{o.reportVersion > 1 && <Pill className="bg-red-50 text-red-700">Corrected report</Pill>}<Pill className={ORDER_STATUS[o.status]}>{early ? 'Not verified yet' : STAND[o.status]}</Pill></div>
      <ul className="mt-1">{o.items.map((i) => <li key={i.id} className="flex justify-between gap-3"><span>{i.testName}</span>{resultOf(i) !== '' ? <span className={clsx('tabular-nums', i.flag && FLAG_CLS[i.flag])}>{resultOf(i)} {i.unit ?? ''}{i.flag && i.flag !== 'NORMAL' && ` ${isCritical(i.flag) ? '' : '· '}${FLAG_LABEL[i.flag]}`}</span> : <span className="text-muted">waiting</span>}</li>)}</ul>
      {o.reportVersion > 1 && <p className="mt-1 text-xs text-red-700">Corrected: {o.versions[o.versions.length - 1]?.reason}</p>}
    </div>
  )
}

/** Tests asked for in the visit. Choosing is typing two letters and Enter; the order goes to the laboratory's list at once. */
export default function Tests({ appointmentId, c, locked, onPicked }: { appointmentId: string; c: Consultation | null; locked: boolean; /** How many are chosen and not ordered yet, so that a visit is not signed without them. */ onPicked?: (n: number) => void }) {
  const qc = useQueryClient()
  const tests = useQuery({ queryKey: ['lab-tests'], queryFn: () => api<LabTest[]>('/lab/tests') })
  const [picked, setPicked] = useState<LabTest[]>([])
  const [notes, setNotes] = useState('')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), id = useId()
  const close = useCallback(() => setOpen(false), [])
  useEffect(() => onPicked?.(picked.length), [picked.length, onPicked])
  useLeaveWarning(picked.length > 0)
  const order = useMoney({
    scope: `visit-lab:${appointmentId}`, label: 'Lab tests for this visit', path: `/appointments/${appointmentId}/lab-orders`, body: () => ({ testIds: picked.map((t) => t.id), clinicalNotes: notes.trim() || undefined }),
    onSuccess: () => { setPicked([]); setNotes(''); refreshLab(qc) },
  })
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.altKey && !e.ctrlKey && e.code === 'KeyL' && !document.querySelector('[role=dialog]')) { e.preventDefault(); input.current?.focus() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const waiting = new Set((c?.labOrders ?? []).filter((o) => !['RELEASED', 'CANCELLED'].includes(o.status)).flatMap((o) => o.items.map((i) => i.testName)))
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const list = (tests.data ?? []).filter((t) => !picked.includes(t) && words.every((w) => `${t.name} ${t.code} ${t.department ?? ''}`.toLowerCase().includes(w))).slice(0, 30)
  const take = (t: LabTest) => { setPicked([...picked, t]); setQ(''); setActive(0); setOpen(false) }
  const send = () => { if (picked.length && !order.isPending) order.send() }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(list.length - 1, i + 1)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)) }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (q.trim() && list[active]) take(list[active]); else if (!q.trim()) send() }
    else if (e.key === 'Backspace' && !q && picked.length) setPicked(picked.slice(0, -1))
    else if (e.key === 'Tab') close()
  }
  if (locked && !c?.labOrders.length) return null
  return (
    <section aria-label="Lab tests" className="space-y-2">
      <h2 className="text-sm font-semibold">Lab tests</h2>
      {(c?.labOrders ?? []).map((o) => <OrderLine key={o.id} o={o} />)}
      {!locked && (tests.error ? <p role="alert" className="flex items-center gap-2 text-sm text-red-600">The test list could not be loaded. <Button type="button" size="sm" variant="ghost" onClick={() => void tests.refetch()}>Try again</Button></p> : (
        <>
          <div ref={box} onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); input.current?.focus() } }} className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-white px-2 py-1.5 transition focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100">
            <FlaskConical size={16} className="mx-1.5 shrink-0 text-muted" aria-hidden />
            {picked.map((t) => <span key={t.id} className="flex items-center gap-1 rounded-lg bg-surface py-1 pl-2.5 pr-1 text-sm font-medium ring-1 ring-line">{t.name}<button type="button" onClick={() => setPicked(picked.filter((x) => x !== t))} aria-label={`Remove ${t.name}`} className="rounded p-1 text-muted hover:text-red-600"><X size={13} /></button></span>)}
            <input ref={input} role="combobox" aria-label="Order a lab test" aria-expanded={open} aria-controls={id} aria-activedescendant={open && list[active] ? `${id}-${active}` : undefined} autoComplete="off" value={q} onChange={(e) => { setQ(e.target.value); setActive(0); setOpen(true) }} onFocus={() => { if (!picked.length) setOpen(true) }} onClick={() => setOpen(true)} onBlur={close} onKeyDown={onKey} placeholder={picked.length ? 'Another test, or Enter to order' : 'Order a test: type its name'} className="min-w-48 flex-1 bg-transparent py-1 text-sm outline-none placeholder:text-slate-400" />
            <kbd className="hidden shrink-0 rounded-md bg-surface px-1.5 py-0.5 text-xs text-muted ring-1 ring-line sm:block">Alt L</kbd>
          </div>
          <Floating anchor={box} open={open && list.length > 0} onClose={close}>
            <ul id={id} role="listbox" aria-label="Lab tests">{list.map((t, i) => <li key={t.id} id={`${id}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); take(t) }} className={clsx('flex cursor-pointer items-baseline justify-between gap-3 rounded-lg px-2.5 py-2 text-sm', i === active && 'bg-brand-50')}><span>{t.name}{waiting.has(t.name) && <span className="ml-2 text-xs text-amber-700">already ordered in this visit</span>}</span><span className="shrink-0 text-xs text-muted">{rupees(t.pricePaise)}</span></li>)}</ul>
          </Floating>
          {tests.data?.length === 0 && <p className="text-xs text-muted">The laboratory has not listed any tests yet.</p>}
          {picked.length > 0 && <div className="flex flex-wrap items-end gap-2"><Field label="Note for the laboratory (optional)" className="min-w-56 flex-1"><input className={inputCls} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Fasting, on blood thinner…" /></Field><Button type="button" disabled={order.isPending || order.unsure} onClick={send}>{order.isPending ? 'Ordering…' : `Order ${picked.length} test${picked.length > 1 ? 's' : ''}, ${rupees(picked.reduce((s, t) => s + t.pricePaise, 0))}`}</Button></div>}
          <MoneyNotice m={order} />
        </>
      ))}
    </section>
  )
}
