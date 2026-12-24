import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertCircle, FileDown, History, PenLine, Printer, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import LabAlerts from '../../components/LabAlerts'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, ApiError, openFile, printPdf } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { dueOf, useMoney } from '../../lib/money'
import { MoneyNotice } from '../../components/Money'
import { FLAG_CLS, FLAG_LABEL, isCritical, refreshLab, resultOf, VERIFICATION, when } from '../../lib/lab'
import type { LabItem, LabOrder, LabSettings, LabVerification } from '../../lib/types'
import { ORDER_STATUS, STATUS_WORD } from './status'

interface Revision { id: string; itemId: string; testName: string; revision: number; kind: 'ENTRY' | 'CORRECTION' | 'AMENDMENT' | 'WITHDRAWN' | 'CARRIED_OVER'; resultValue: string | null; resultText: string | null; flag: LabItem['flag']; unit: string | null; notes: string | null; reason: string | null; reportVersion: number | null; enteredByName: string | null; enteredAt: string }
interface OrderHistory { revisions: Revision[]; versions: { version: number; reason: string | null; verification: LabVerification; issuedAt: string; issuedByName: string | null }[] }

const KIND = { ENTRY: 'Entered', CORRECTION: 'Corrected', AMENDMENT: 'Amended', WITHDRAWN: 'Withdrawn', CARRIED_OVER: 'Carried over' } as const
/** A test with limits or a unit is measured in numbers; anything else is answered in words. */
const isNumeric = (i: LabItem) => [i.refLow, i.refHigh, i.critLow, i.critHigh].some((v) => v !== null) || !!i.refRange || !!i.unit
const NUMBER = /^[+-]?\d+(\.\d+)?$/
const typed = (order: LabOrder) => Object.fromEntries(order.items.map((i) => [i.id, resultOf(i)]))

function HistoryList({ h }: { h: OrderHistory }) {
  return (
    <div className="mt-3 space-y-3 rounded-xl bg-surface p-3 text-xs ring-1 ring-line">
      {h.revisions.length === 0 && <p className="text-muted">Nothing has been entered yet.</p>}
      <ol className="space-y-2">
        {h.revisions.map((r) => (
          <li key={r.id} className="border-l-2 border-line pl-3">
            <p><b>{r.testName}</b>{' '}<span className={clsx(r.flag && FLAG_CLS[r.flag])}>{r.kind === 'WITHDRAWN' ? 'no value' : `${resultOf(r)} ${r.unit ?? ''}`}</span>{r.notes && <span className="text-muted"> ({r.notes})</span>}</p>
            <p className="text-muted">{KIND[r.kind]} by {r.enteredByName ?? 'unknown'}, {when(r.enteredAt)}{r.reportVersion ? `, report version ${r.reportVersion}` : ''}</p>
            {r.reason && <p>Reason: {r.reason}</p>}
          </li>
        ))}
      </ol>
      {h.versions.length > 0 && (
        <ol className="space-y-1.5 border-t border-line pt-3">
          {h.versions.map((v) => <li key={v.version}><b>Report version {v.version}</b> issued by {v.issuedByName ?? 'unknown'}, {when(v.issuedAt)}. {VERIFICATION[v.verification]}.{v.reason && ` Reason: ${v.reason}`}</li>)}
        </ol>
      )}
    </div>
  )
}

/** One order from sample to report. What each person can do here follows their permissions; the server checks every step again. */
export default function OrderModal({ initial, onClose }: { initial: LabOrder; onClose: () => void }) {
  const qc = useQueryClient()
  const { can, me } = useAuth()
  const [order, setOrder] = useState(initial)
  const [vals, setVals] = useState<Record<string, string>>(() => typed(initial))
  const [barcode, setBarcode] = useState(order.sampleBarcode ?? '')
  const [mode, setMode] = useState<null | 'reject' | 'cancel' | 'amend'>(null)
  const [reason, setReason] = useState('')
  const [showHistory, setShowHistory] = useState(false)
  const [fileError, setFileError] = useState('')

  const mayWrite = can('lab:write')
  const mayVerify = can('lab:verify')
  /** The front desk sees where the order is and prints the finished report; the values are for the laboratory and those who treat. */
  const seesValues = can('lab:write', 'lab:verify', 'clinical:read')
  const stamp = `${order.reportVersion}:${order.items.map((i) => i.revision).join('.')}`
  const history = useQuery({ queryKey: ['lab-history', order.id, stamp], queryFn: () => api<OrderHistory>(`/lab/orders/${order.id}/history`), enabled: seesValues && (showHistory || order.status === 'RELEASED') })
  const rules = useQuery({ queryKey: ['lab-settings'], queryFn: () => api<LabSettings>('/lab/settings') })

  const done = (o: LabOrder) => {
    setOrder(o)
    setVals(typed(o))
    setMode(null)
    setReason('')
    refreshLab(qc)
  }
  const post = (path: string, body: object = {}) => api<LabOrder>(`/lab/orders/${order.id}/${path}`, { method: 'POST', body: JSON.stringify(body) })

  const editable = mayWrite && mode === null && (order.status === 'COLLECTED' || order.status === 'RESULTED')
  const amending = mode === 'amend'
  const changed = order.items.filter((i) => (vals[i.id] ?? '').trim() !== '' && (vals[i.id] ?? '').trim() !== resultOf(i))
  const replacing = changed.filter((i) => resultOf(i) !== '')
  const blanked = order.items.filter((i) => resultOf(i) !== '' && (vals[i.id] ?? '').trim() === '')
  const rows = () => changed.map((i) => {
    const v = (vals[i.id] ?? '').trim()
    return { itemId: i.id, expectedRevision: i.revision, ...(isNumeric(i) && NUMBER.test(v) ? { resultValue: Number(v) } : { resultText: v }) }
  })

  const collect = useMutation({ mutationFn: () => post('collect', { sampleBarcode: barcode.trim() || undefined }), onSuccess: done })
  const reject = useMutation({ mutationFn: () => post('sample-reject', { reason: reason.trim() }), onSuccess: done })
  const cancel = useMoney<LabOrder>({ scope: `lab-cancel:${order.id}`, label: `Cancelling ${order.orderNo}`, path: `/lab/orders/${order.id}/cancel`, body: () => ({ reason: reason.trim() || undefined }), onSuccess: done })
  const save = useMutation({ mutationFn: () => api<LabOrder>(`/lab/orders/${order.id}/results`, { method: 'PUT', body: JSON.stringify({ results: rows(), reason: replacing.length ? reason.trim() : undefined }) }), onSuccess: done })
  const amend = useMutation({ mutationFn: () => post('amend', { results: rows(), reason: reason.trim() }), onSuccess: done })
  // What the verifier has on screen goes with the release, so a value changed a moment ago is not released unseen.
  const release = useMutation({ mutationFn: (force: boolean) => post('release', { force, seen: order.items.map((i) => ({ itemId: i.id, revision: i.revision })) }), onSuccess: done })
  const reload = useMutation({ mutationFn: () => api<LabOrder>(`/lab/orders/${order.id}`), onSuccess: (o) => { for (const m of [collect, reject, cancel, save, amend, release]) m.reset(); done(o) } })

  const busy = cancel.unsure || [collect, reject, cancel, save, amend, release, reload].some((m) => m.isPending)
  const err = collect.error ?? reject.error ?? cancel.error ?? save.error ?? amend.error ?? release.error ?? reload.error
  const stale = err instanceof ApiError && err.status === 409
  const unpaid = !!order.invoice && order.invoice.status !== 'PAID'
  const hasAny = order.items.some((i) => resultOf(i) !== '')
  const enteredByMe = order.items.some((i) => i.resultedBy === me?.user.id)
  const blockedSelf = enteredByMe && !rules.data?.allowSameVerifier
  const others = (rules.data?.verifiers ?? []).filter((v) => v.id !== me?.user.id).map((v) => v.name ?? 'Staff')
  const amended = order.reportVersion > 1
  const issued = history.data?.versions[history.data.versions.length - 1]
  const reasonOk = reason.trim().length >= 3
  const openPdf = (path: string, print = false) => { setFileError(''); (print ? printPdf(path) : openFile(path)).catch((e: Error) => setFileError(e.message)) }
  const mayPreview = seesValues

  return (
    <Modal title={`${order.orderNo} · ${order.patient.fullName}`} onClose={onClose} size="lg">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <span className="text-xs text-muted">UHID: {order.patient.patientNo} · {fmtDate(order.createdAt)}</span>
        <div className="flex flex-wrap gap-2">
          {seesValues && <Button variant="ghost" className="!px-3 !py-1.5 !text-xs" aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)}><History size={14} /> History</Button>}
          {hasAny && (order.status === 'RELEASED' || (mayPreview && order.status !== 'CANCELLED')) && (
            <Button variant="ghost" className="!px-3 !py-1.5 !text-xs" onClick={() => openPdf(`/lab/orders/${order.id}/report.pdf`)}><FileDown size={14} /> {order.status === 'RELEASED' ? 'PDF report' : 'Provisional PDF'}</Button>
          )}
          <Button variant="ghost" className="!px-3 !py-1.5 !text-xs" onClick={() => openPdf(`/lab/orders/${order.id}/labels.pdf?copies=${Math.min(4, Math.max(1, order.items.length))}`, true)}><Printer size={14} /> Labels</Button>
        </div>
      </div>
      {fileError && <p role="alert" className="mb-2 text-sm text-red-600">{fileError}</p>}

      {order.items.some((i) => i.revision > 0) && <div className="mb-4 print:hidden"><LabAlerts orderId={order.id} patientId={order.patient.id} view="recent" /></div>}

      <div id="receipt" className="space-y-4 text-sm">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-medium text-muted">{order.sampleBarcode ? `Sample barcode: ${order.sampleBarcode}` : 'No barcode assigned'}</span>
          <span className={`rounded-full px-3 py-1 text-xs font-semibold ${ORDER_STATUS[order.status]}`}>{STATUS_WORD[order.status]}</span>
        </div>

        {order.rejectionReason && order.status === 'ORDERED' && (
          <div className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-xs text-red-800 ring-1 ring-red-200">
            <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-600" />
            <div><p className="font-semibold">The last sample was rejected</p><p className="text-red-700">{order.rejectionReason}. Collect a new sample with a new barcode.</p></div>
          </div>
        )}
        {order.status === 'CANCELLED' && order.cancelReason && <p className="rounded-xl bg-surface p-3 text-xs ring-1 ring-line">Cancelled: {order.cancelReason}</p>}
        {order.status === 'RELEASED' && (
          <div className={clsx('rounded-xl p-3 text-xs ring-1', amended ? 'bg-red-50 text-red-800 ring-red-200' : 'bg-brand-50 text-brand-800 ring-brand-200')}>
            <p className="font-semibold">{amended ? `Amended report, version ${order.reportVersion}. Reason: ${order.versions[order.versions.length - 1]?.reason ?? '-'}` : 'Final report'}</p>
            <p>{issued?.issuedByName ? `Issued by ${issued.issuedByName}, ${when(issued.issuedAt)}. ` : ''}{order.verification ? `${VERIFICATION[order.verification]}.` : ''}</p>
          </div>
        )}
        {hasAny && (order.status === 'COLLECTED' || order.status === 'RESULTED') && <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 ring-1 ring-amber-200">Provisional: not verified yet.</p>}

        <div className="overflow-x-auto rounded-xl ring-1 ring-line">
          <table className="w-full text-left">
            <thead className="bg-surface text-xs font-semibold"><tr><th className="px-3 py-2">Test</th><th className="px-3 py-2">Result</th><th className="px-3 py-2">Reference</th></tr></thead>
            <tbody className="divide-y divide-line">
              {order.items.map((i) => {
                const v = (vals[i.id] ?? '').trim()
                const dirty = v !== resultOf(i)
                const words = v !== '' && !(isNumeric(i) && NUMBER.test(v))
                return (
                  <tr key={i.id} className={clsx(isCritical(i.flag) && 'bg-red-50/60')}>
                    <td className="px-3 py-2 font-medium">{i.testName}{i.method && <span className="block text-xs font-normal text-muted">{i.method}</span>}</td>
                    <td className="px-3 py-2">
                      {editable || amending ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input className={`${inputCls} !w-32 !py-1.5`} inputMode={isNumeric(i) ? 'decimal' : 'text'} aria-label={`Result of ${i.testName}`} value={vals[i.id] ?? ''} maxLength={200} onChange={(e) => setVals((x) => ({ ...x, [i.id]: e.target.value }))} placeholder={isNumeric(i) ? 'Value' : 'Result'} />
                          <span className="text-xs text-muted">{i.unit}</span>
                          {!dirty && i.flag && <span className={`text-xs ${FLAG_CLS[i.flag]}`}>{FLAG_LABEL[i.flag]}</span>}
                          {dirty && resultOf(i) !== '' && <span className="text-xs text-amber-700">was {resultOf(i)}</span>}
                          {v !== '' && (dirty ? words : !i.flag) && <span className="text-xs text-muted" title="Words, or a test with no reference range, are never flagged. A person has to judge them.">not auto-flagged</span>}
                        </div>
                      ) : (
                        <span className={clsx(i.flag && FLAG_CLS[i.flag])}>
                          {seesValues ? resultOf(i) || '-' : order.status === 'RELEASED' ? 'On the report' : order.status === 'RESULTED' ? 'Being verified' : 'Waiting'} {seesValues && i.unit}{i.flag && i.flag !== 'NORMAL' ? ` (${FLAG_LABEL[i.flag]})` : ''}
                          {resultOf(i) !== '' && !i.flag && <span className="ml-1.5 text-xs text-muted">not auto-flagged</span>}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs text-muted">{i.refRange ?? '-'}{i.rangeLabel && <span className="block">{i.rangeLabel}</span>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {!order.invoice && order.status !== 'CANCELLED' && <p className="text-xs text-muted">No separate bill: these tests are on the patient's inpatient charges.</p>}
        {order.invoice && <p className={clsx('text-xs', unpaid ? 'font-semibold text-red-600' : 'text-muted')}>Bill {order.invoice.invoiceNo}: {order.invoice.status === 'PAID' ? 'paid' : order.invoice.status === 'VOID' ? 'void' : `${rupees(dueOf(order.invoice))} due`}</p>}
      </div>

      {showHistory && (
        <div className="print:hidden">
          {history.isLoading && <p className="mt-3 text-sm text-muted">Loading the history…</p>}
          {history.error && <p role="alert" className="mt-3 text-sm text-red-600">{history.error.message}</p>}
          {history.data && <HistoryList h={history.data} />}
        </div>
      )}

      {((editable && replacing.length > 0) || mode) && (
        <div className={clsx('mt-4 rounded-xl p-3 ring-1 print:hidden', mode === 'reject' || mode === 'cancel' ? 'bg-red-50 ring-red-200' : 'bg-amber-50 ring-amber-200')}>
          <Field label={mode === 'reject' ? 'Why is the sample rejected?' : mode === 'cancel' ? `Why is the order cancelled?${order.status === 'ORDERED' ? ' (optional)' : ''}` : amending ? 'Why is the report amended? This is printed on the new version.' : `Why is ${replacing.map((i) => i.testName).join(', ')} being changed?`}>
            <input className={inputCls} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} autoFocus={mode !== null} placeholder={mode === 'reject' ? 'Haemolysed, clotted, too little, wrong container' : mode === 'cancel' ? 'Patient left before the test' : 'Typing mistake, repeat run, wrong tube read'} />
          </Field>
          {mode === 'reject' && hasAny && <p className="mt-2 text-xs text-red-800">Results already entered from this sample will be withdrawn. They stay in the history.</p>}
        </div>
      )}
      {blanked.length > 0 && (editable || amending) && <p className="mt-2 text-xs text-amber-800 print:hidden">A result cannot be left blank once entered, so {blanked.map((i) => i.testName).join(', ')} will keep the old value. If the sample was bad, reject the sample.</p>}

      {cancel.unsure && <div className="mt-3"><MoneyNotice m={cancel} /></div>}
      {err && (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 text-sm text-red-600 print:hidden">
          <span className="flex-1">{err.message}</span>
          {stale && <Button variant="ghost" className="!py-2" disabled={busy} onClick={() => reload.mutate()}>Reload the order</Button>}
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2 print:hidden">
        {order.status === 'ORDERED' && mayWrite && mode === null && (
          <div className="w-full space-y-2">
            <input className={inputCls} aria-label="Sample barcode" placeholder="Sample barcode or specimen ID (optional)" value={barcode} maxLength={40} onChange={(e) => setBarcode(e.target.value)} />
            <div className="flex gap-2">
              <Button className="flex-1" disabled={busy} onClick={() => collect.mutate()}>Mark sample collected</Button>
              <Button variant="ghost" className="text-red-600 hover:bg-red-50" onClick={() => setMode('cancel')}>Cancel order</Button>
            </div>
          </div>
        )}
        {editable && (
          <>
            <Button className="flex-1" variant={order.status === 'RESULTED' && changed.length === 0 ? 'ghost' : 'primary'} disabled={busy || changed.length === 0 || (replacing.length > 0 && !reasonOk)} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : replacing.length ? 'Save correction' : 'Save results'}</Button>
            <Button variant="ghost" className="text-red-600 hover:bg-red-50" onClick={() => { setReason(''); setMode('reject') }}>Reject sample</Button>
            {!hasAny && <Button variant="ghost" className="text-red-600 hover:bg-red-50" onClick={() => { setReason(''); setMode('cancel') }}>Cancel order</Button>}
          </>
        )}
        {mode === 'reject' && <Button className="flex-1 !bg-red-600 hover:!bg-red-700" disabled={!reasonOk || busy} onClick={() => reject.mutate()}>Reject and collect again</Button>}
        {mode === 'cancel' && <Button className="flex-1 !bg-red-600 hover:!bg-red-700" disabled={busy || (order.status !== 'ORDERED' && !reasonOk)} onClick={() => cancel.send()}>Cancel this order and its bill</Button>}
        {amending && <Button className="flex-1" disabled={!reasonOk || changed.length === 0 || busy} onClick={() => amend.mutate()}>{amend.isPending ? 'Issuing…' : `Issue version ${order.reportVersion + 1}`}</Button>}
        {mode && <Button variant="ghost" onClick={() => { setMode(null); setReason(''); setVals(typed(order)) }}>Back</Button>}

        {order.status === 'RELEASED' && !mode && (
          <>
            <Button className="flex-1" onClick={() => openPdf(`/lab/orders/${order.id}/report.pdf`)}><FileDown size={16} /> Download report PDF</Button>
            {mayVerify && <Button variant="ghost" onClick={() => { setReason(''); setMode('amend') }}><PenLine size={16} /> Amend report</Button>}
            <Button variant="ghost" onClick={() => window.print()}><Printer size={16} /> Print view</Button>
          </>
        )}
      </div>

      {order.status === 'RESULTED' && mode === null && (
        <section className="mt-4 rounded-2xl p-4 ring-1 ring-line print:hidden">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck size={16} className="text-brand-700" /> Verify and release</h3>
          {changed.length > 0 ? <p className="mt-2 text-sm text-amber-800">Save or undo your changes before releasing.</p>
            : !mayVerify || blockedSelf ? (
              <p className="mt-2 text-sm text-muted">
                {blockedSelf && mayVerify ? 'You entered a result on this order, so someone else has to verify it. ' : 'Results are in and wait for someone who verifies reports. '}
                {rules.isLoading ? 'Checking who can…' : rules.error ? 'The list of people who can verify could not be loaded.' : others.length ? <>Can release: <b className="text-ink">{others.join(', ')}</b>.</> : 'Nobody else at this branch can. The owner can give someone the Pathologist role in Settings, or allow one person to do both under Laboratory, Rules.'}
              </p>
            ) : (
              <>
                <p className="mt-2 text-sm text-muted">Your name goes on the report.{enteredByMe ? ' It will also say that you both entered and verified it.' : ''} {order.items.some((i) => isCritical(i.flag)) && 'Releasing does not close a critical alert: a doctor still has to be told.'}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button className="flex-1" disabled={busy} onClick={() => release.mutate(false)}>{release.isPending ? 'Releasing…' : 'I have checked these results. Release.'}</Button>
                  {unpaid && can('lab:release_override') && <Button variant="ghost" disabled={busy} onClick={() => release.mutate(true)}>Release unpaid</Button>}
                </div>
              </>
            )}
        </section>
      )}
    </Modal>
  )
}
