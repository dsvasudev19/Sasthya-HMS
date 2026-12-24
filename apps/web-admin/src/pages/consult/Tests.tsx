import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { MoneyNotice } from '../../components/Money'
import { Pill } from '../../components/States'
import TestPicker from '../../components/TestPicker'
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
  const input = useRef<HTMLInputElement>(null)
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
  const send = () => { if (picked.length && !order.isPending) order.send() }
  if (locked && !c?.labOrders.length) return null
  return (
    <section aria-label="Lab tests" className="space-y-2">
      <h2 className="text-sm font-semibold">Lab tests</h2>
      {(c?.labOrders ?? []).map((o) => <OrderLine key={o.id} o={o} />)}
      {!locked && (tests.error ? <p role="alert" className="flex items-center gap-2 text-sm text-red-600">The test list could not be loaded. <Button type="button" size="sm" variant="ghost" onClick={() => void tests.refetch()}>Try again</Button></p> : (
        <>
          <TestPicker tests={tests.data ?? []} picked={picked} onChange={setPicked} onDone={send} waiting={waiting} inputRef={input} hint={<kbd className="hidden shrink-0 rounded-md bg-surface px-1.5 py-0.5 text-xs text-muted ring-1 ring-line sm:block">Alt L</kbd>} />
          {tests.data?.length === 0 && <p className="text-xs text-muted">The laboratory has not listed any tests yet.</p>}
          {picked.length > 0 && <div className="flex flex-wrap items-end gap-2"><Field label="Note for the laboratory (optional)" className="min-w-56 flex-1"><input className={inputCls} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Fasting, on blood thinner…" /></Field><Button type="button" disabled={order.isPending || order.unsure} onClick={send}>{order.isPending ? 'Ordering…' : `Order ${picked.length} test${picked.length > 1 ? 's' : ''}, ${rupees(picked.reduce((s, t) => s + t.pricePaise, 0))}`}</Button></div>}
          <MoneyNotice m={order} />
        </>
      ))}
    </section>
  )
}
