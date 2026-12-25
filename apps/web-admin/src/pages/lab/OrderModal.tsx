import SendToPatient from '../../components/SendToPatient'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertCircle, Eye, History, PenLine, Printer, Send, Share2, ShieldCheck, Tag } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import LabAlerts from '../../components/LabAlerts'
import { MoneyNotice } from '../../components/Money'
import { Load, Notice, Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, RowMenu, toast } from '../../components/ui'
import { api, ApiError, openFile, printPdf } from '../../lib/api'
import { ageText, rupees } from '../../lib/format'
import { FLAG_CLS, FLAG_LABEL, flagOf, isCritical, moved, refreshLab, resultOf, timing, VERIFICATION, when } from '../../lib/lab'
import { dueOf, useMoney } from '../../lib/money'
import { useScanner } from '../../lib/scan'
import { sharePdf } from '../../lib/share'
import type { LabBench, LabFlag, LabItem, LabOrder, LabPrevious, LabSettings, LabVerification } from '../../lib/types'
import OutsideTests, { SendOut } from './Outside'
import { ORDER_STATUS, STATUS_WORD } from './status'

interface Revision { id: string; itemId: string; testName: string; revision: number; kind: 'ENTRY' | 'CORRECTION' | 'AMENDMENT' | 'WITHDRAWN' | 'CARRIED_OVER'; resultValue: string | null; resultText: string | null; flag: LabItem['flag']; unit: string | null; notes: string | null; reason: string | null; reportVersion: number | null; enteredByName: string | null; enteredAt: string }
interface OrderHistory { revisions: Revision[]; versions: { version: number; reason: string | null; verification: LabVerification; issuedAt: string; issuedByName: string | null }[] }

const KIND = { ENTRY: 'Entered', CORRECTION: 'Corrected', AMENDMENT: 'Corrected after release', WITHDRAWN: 'Withdrawn', CARRIED_OVER: 'Carried over' } as const
const REJECT = ['Haemolysed', 'Clotted', 'Too little', 'Wrong container', 'Label does not match']
const CHANGE = ['Typing mistake', 'Repeat run', 'Wrong tube read']
/** A test with limits or a unit is measured in numbers; anything else is answered in words. */
const isNumeric = (i: LabItem) => [i.refLow, i.refHigh, i.critLow, i.critHigh].some((v) => v !== null) || !!i.refRange || !!i.unit
const NUMBER = /^[+-]?\d+(\.\d+)?$/
const typed = (order: LabOrder) => Object.fromEntries(order.items.map((i) => [i.id, resultOf(i)]))
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

function HistoryList({ h }: { h: OrderHistory }) {
  return (
    <div className="space-y-3 rounded-xl bg-surface p-3 text-sm ring-1 ring-line">
      {h.revisions.length === 0 && <p className="text-muted">Nothing has been entered yet.</p>}
      <ol className="space-y-2">{h.revisions.map((r) => (
        <li key={r.id} className="border-l-2 border-line pl-3">
          <p><b className="font-semibold">{r.testName}</b>{' '}<span className={clsx(r.flag && FLAG_CLS[r.flag])}>{r.kind === 'WITHDRAWN' ? 'no value' : `${resultOf(r)} ${r.unit ?? ''}`}</span>{r.notes && <span className="text-muted"> ({r.notes})</span>}</p>
          <p className="text-xs text-muted">{KIND[r.kind]} by {r.enteredByName ?? 'unknown'}, {when(r.enteredAt)}{r.reportVersion ? `, report version ${r.reportVersion}` : ''}{r.reason && `. Reason: ${r.reason}`}</p>
        </li>
      ))}</ol>
      {h.versions.length > 0 && <ol className="space-y-1.5 border-t border-line pt-3">{h.versions.map((v) => <li key={v.version}><b className="font-semibold">Report version {v.version}</b> released by {v.issuedByName ?? 'unknown'}, {when(v.issuedAt)}. {VERIFICATION[v.verification]}.{v.reason && ` Reason: ${v.reason}`}</li>)}</ol>}
    </div>
  )
}

/** One test: its name, the box tied to it, its unit, its normal range and what it was last time. */
function ResultRow({ i, value, onChange, edit, previous, seesValues, status, onNext, sent, delta, onRepeat }: { i: LabItem; sent: LabBench['fromMachine']; delta?: number; onRepeat: (s: LabBench['fromMachine'][number]) => void; value: string; onChange: (v: string) => void; edit: boolean; previous?: LabPrevious; seesValues: boolean; status: LabOrder['status']; onNext: (e: KeyboardEvent<HTMLInputElement>) => void }) {
  const v = value.trim(), saved = resultOf(i), dirty = v !== saved
  const numeric = isNumeric(i), isNumber = NUMBER.test(v)
  const flag: LabFlag | null = !v ? null : dirty ? (numeric && isNumber ? flagOf(Number(v), i) : null) : i.flag
  const unmarked = v !== '' && !flag
  const id = `r-${i.id}`, run = sent[0], shift = moved(v || saved, previous, i.unit)
  return (
    <div role="group" aria-label={i.testName} className={clsx('grid items-start gap-x-4 gap-y-1 px-3 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)_minmax(0,1.1fr)]', isCritical(flag) && 'bg-red-50/60')}>
      <div className="sm:pt-2"><label htmlFor={id} className="text-sm font-medium">{i.testName}</label>{i.method && <span className="block text-xs text-muted">{i.method}</span>}</div>
      <div>
        {edit ? (
          <>
            <div className="flex items-center gap-2">
              <input id={id} data-result className={clsx(inputCls, '!w-36 !py-2 tabular-nums', isCritical(flag) ? '!border-red-500' : flag && flag !== 'NORMAL' && '!border-amber-500')} inputMode={numeric ? 'decimal' : 'text'} aria-describedby={`${id}-d`} value={value} maxLength={200} autoComplete="off" data-from-machine={run && v === run.value ? true : undefined} onChange={(e) => onChange(e.target.value)} onKeyDown={onNext} placeholder={numeric ? 'Value' : 'Result'} />
              <span className="text-sm text-muted">{i.unit}</span>
              {flag && <span className={clsx('whitespace-nowrap text-sm font-semibold', FLAG_CLS[flag])}>{FLAG_LABEL[flag]}</span>}
            </div>
            {run && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <Pill className="bg-sky-50 text-sky-800 ring-1 ring-sky-200 dark:bg-sky-950 dark:text-sky-200">{v === run.value ? 'From the machine, not yet accepted' : `The machine sent ${run.value}`}</Pill>
                <span className="text-muted">{run.machine}, {when(run.observedAt ?? run.receivedAt)}{run.rawUnit && run.rawUnit !== i.unit ? `, sent as ${run.rawValue} ${run.rawUnit}` : ''}{run.rawFlags ? `, its mark: ${run.rawFlags}` : ''}{run.note ? `. ${run.note}` : ''}</span>
                {sent.length > 1 && <span className="text-muted">Earlier runs: {sent.slice(1).map((s) => s.value).join(', ')}.</span>}
                {v !== run.value && <Button type="button" size="sm" variant="quiet" onClick={() => onChange(run.value)}>Use it</Button>}
                <Button type="button" size="sm" variant="quiet" onClick={() => onRepeat(run)} aria-label={`Do not accept ${i.testName}: run it again`}>Run it again</Button>
              </div>
            )}
            <p id={`${id}-d`} className="mt-1 text-xs text-muted">
              {dirty && saved !== '' && <span className="mr-2 font-medium text-amber-800">{v ? `Was ${saved}.` : `Cannot be emptied. ${saved} is kept.`}</span>}
              {numeric && v !== '' && !isNumber ? 'Not a number, so it is not compared with the range.' : numeric && /\.\d{4,}$/.test(v) ? <span className="text-red-600">At most 3 digits after the point.</span> : unmarked && 'No range to compare with. A person has to judge it.'}
            </p>
          </>
        ) : (
          <p className={clsx('text-sm sm:pt-2', flag && FLAG_CLS[flag])}><b className="text-base font-semibold tabular-nums">{seesValues ? saved || (status === 'ORDERED' ? '' : '-') : status === 'RELEASED' ? 'On the report' : status === 'RESULTED' ? 'Being checked' : 'Waiting'}</b> {seesValues && saved && i.unit}{seesValues && flag && ` · ${FLAG_LABEL[flag]}`}{seesValues && unmarked && <span className="ml-1 text-xs text-muted">No range to compare with</span>}</p>
        )}
      </div>
      <div className="text-xs leading-5 text-muted sm:pt-2">
        <p>{i.refRange ? <>Normal <span className="whitespace-nowrap">{i.refRange}</span> <span className="whitespace-nowrap">{i.unit}</span></> : 'No normal range'}{i.rangeLabel && ` (${i.rangeLabel})`}</p>
        {seesValues && previous && <p>Last time <span className={clsx('font-medium', previous.flag && previous.flag !== 'NORMAL' ? FLAG_CLS[previous.flag] : 'text-ink')}>{previous.value}{previous.unit && previous.unit !== i.unit ? ` ${previous.unit}` : ''}</span>, {shortDate(previous.at)}{shift !== null && `, ${shift > 0 ? '+' : ''}${shift}%`}</p>}
        {seesValues && delta !== undefined && shift !== null && Math.abs(shift) > delta && <p className="font-medium text-amber-800">Changed by more than {delta}% since then. Check the name on the tube.</p>}
      </div>
    </div>
  )
}

/** One order from sample to report. What each person can do here follows their permissions; the server checks every step again. */
export default function OrderModal({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['lab-order', id], queryFn: () => api<LabOrder>(`/lab/orders/${id}`), staleTime: 0, refetchOnWindowFocus: false })
  if (!q.data) return <Modal title="Lab order" onClose={onClose} size="lg" dirty={false}><Load q={q} what="This order" /></Modal>
  return <Order initial={q.data} onClose={onClose} />
}

function Order({ initial, onClose }: { initial: LabOrder; onClose: () => void }) {
  const qc = useQueryClient(), ask = useAsk()
  const { can, me } = useAuth()
  const [order, setOrder] = useState(initial)
  const [vals, setVals] = useState<Record<string, string>>(() => typed(initial))
  const [barcode, setBarcode] = useState(order.sampleBarcode ?? '')
  const [mode, setMode] = useState<null | 'reject' | 'cancel' | 'amend'>(null)
  const [reason, setReason] = useState('')
  const [showHistory, setShowHistory] = useState(false), [sending, setSending] = useState(false)
  const boxes = useRef<HTMLDivElement>(null), saveBtn = useRef<HTMLButtonElement>(null)

  const mayWrite = can('lab:write'), mayVerify = can('lab:verify')
  /** The front desk sees where the order is and prints the finished report; the values are for the laboratory and those who treat. */
  const seesValues = can('lab:write', 'lab:verify', 'clinical:read')
  const stamp = `${order.reportVersion}:${order.items.map((i) => i.revision).join('.')}`
  const history = useQuery({ queryKey: ['lab-history', order.id, stamp], queryFn: () => api<OrderHistory>(`/lab/orders/${order.id}/history`), enabled: seesValues && (showHistory || order.status === 'RELEASED') })
  const previous = useQuery({ queryKey: ['lab-previous', order.id], queryFn: () => api<LabPrevious[]>(`/lab/orders/${order.id}/previous`), enabled: seesValues && order.status !== 'CANCELLED' })
  const bench = useQuery({ queryKey: ['lab-bench', order.id, stamp, order.status], queryFn: () => api<LabBench>(`/lab/orders/${order.id}/bench`), enabled: (mayWrite || mayVerify) && order.status !== 'CANCELLED', refetchInterval: ['COLLECTED', 'RESULTED'].includes(order.status) ? 15_000 : false })
  const sentFor = (id: string) => bench.data?.fromMachine.filter((s) => s.itemId === id) ?? []
  const rules = useQuery({ queryKey: ['lab-settings'], queryFn: () => api<LabSettings>('/lab/settings') })

  const done = (o: LabOrder) => {
    setOrder(o); setVals(typed(o)); setMode(null); setReason('')
    qc.setQueryData(['lab-order', o.id], o)
    refreshLab(qc)
  }
  const post = (path: string, body: object = {}) => api<LabOrder>(`/lab/orders/${order.id}/${path}`, { method: 'POST', body: JSON.stringify(body) })

  const editable = mayWrite && mode === null && (order.status === 'COLLECTED' || order.status === 'RESULTED')
  const amending = mode === 'amend'
  // A value of the machine that says the same as what is saved still has to be accepted.
  const taken = (i: LabItem) => (editable ? sentFor(i.id)[0] : undefined)
  const changed = order.items.filter((i) => { const v = (vals[i.id] ?? '').trim(); return v !== '' && (v !== resultOf(i) || v === taken(i)?.value) })
  const replacing = changed.filter((i) => resultOf(i) !== '' && resultOf(i) !== (vals[i.id] ?? '').trim())
  const rows = () => changed.map((i) => {
    const v = (vals[i.id] ?? '').trim()
    return { itemId: i.id, expectedRevision: i.revision, ...(taken(i) ? { machineResultId: taken(i)!.id } : {}), ...(isNumeric(i) && NUMBER.test(v) ? { resultValue: Number(v) } : { resultText: v }) }
  })

  const collect = useMutation({ mutationFn: () => post('collect', { sampleBarcode: barcode.trim() || undefined }), onSuccess: (o) => { toast(`Sample of ${o.patient.fullName} taken`); done(o) } })
  const reject = useMutation({ mutationFn: () => post('sample-reject', { reason: reason.trim() }), onSuccess: done })
  const cancel = useMoney<LabOrder>({ scope: `lab-cancel:${order.id}`, label: `Cancelling ${order.orderNo}`, path: `/lab/orders/${order.id}/cancel`, body: () => ({ reason: reason.trim() || undefined }), onSuccess: done })
  const save = useMutation({ mutationFn: () => api<LabOrder>(`/lab/orders/${order.id}/results`, { method: 'PUT', body: JSON.stringify({ results: rows(), reason: replacing.length ? reason.trim() : undefined }) }), onSuccess: (o) => { toast('Results saved'); done(o) } })
  const amend = useMutation({ mutationFn: () => post('amend', { results: rows(), reason: reason.trim() }), onSuccess: (o) => { toast(`Report version ${o.reportVersion} released`); done(o) } })
  // What the verifier has on screen goes with the release, so a value changed a moment ago is not released unseen.
  const release = useMutation({ mutationFn: (force: boolean) => post('release', { force, seen: order.items.map((i) => ({ itemId: i.id, revision: i.revision })) }), onSuccess: (o) => { toast(`Report of ${o.patient.fullName} released`); done(o) } })
  const reload = useMutation({ mutationFn: () => api<LabOrder>(`/lab/orders/${order.id}`), onSuccess: (o) => { for (const m of [collect, reject, cancel, save, amend, release]) m.reset(); done(o) } })
  const file = useMutation({ mutationFn: (what: 'preview' | 'print' | 'share' | 'labels') => {
    const report = `/lab/orders/${order.id}/report.pdf`
    return what === 'preview' ? openFile(report) : what === 'print' ? printPdf(report) : what === 'share' ? sharePdf(report, `${order.orderNo}.pdf`, `Lab report ${order.orderNo}`) : printPdf(`/lab/orders/${order.id}/labels.pdf?copies=${Math.min(4, Math.max(1, new Set(order.items.map((i) => i.test?.sampleType)).size))}`)
  } })

  const repeat = async (s: LabBench['fromMachine'][number]) => {
    const name = order.items.find((i) => i.id === s.itemId)?.testName
    const why = await ask({ title: `Run ${name} again?`, body: `${s.value} is put aside and stays in the records of the machine. Run the sample again; the new value comes here by itself.`, yes: 'Put it aside', input: { label: 'Why is it not accepted?', placeholder: 'Clot, too little sample, not believable' }, run: (reason) => api(`/lab/machine-results/${s.id}/repeat`, { method: 'POST', body: JSON.stringify({ reason }) }) })
    if (why === null) return
    setVals((x) => ({ ...x, [s.itemId]: resultOf(order.items.find((i) => i.id === s.itemId)!) }))
    void qc.invalidateQueries({ queryKey: ['lab-bench'] })
  }

  // What the machine sent is filled in where nothing was typed. A person still has to look at it and save.
  const filled = useRef(new Set<string>())
  useEffect(() => {
    if (!editable) return
    const fresh = order.items.flatMap((i) => { const s = bench.data?.fromMachine.find((x) => x.itemId === i.id); return s && !filled.current.has(s.id) ? [[i, s] as const] : [] })
    if (!fresh.length) return
    for (const [, s] of fresh) filled.current.add(s.id)
    // An empty box takes it, and so does one that holds an earlier run of the machine. Anything a person typed, or that is saved, stays until they press "Use it".
    setVals((x) => { const n = { ...x }; for (const [i, s] of fresh) if (!(n[i.id] ?? '').trim() || (resultOf(i) === '' && bench.data!.fromMachine.some((e) => e.itemId === i.id && e.id !== s.id && e.value === n[i.id]))) n[i.id] = s.value; return n })
  }, [bench.data, editable, order.items])

  const busy = cancel.unsure || cancel.isPending || [collect, reject, save, amend, release, reload].some((m) => m.isPending)
  const err = collect.error ?? reject.error ?? cancel.error ?? save.error ?? amend.error ?? release.error ?? reload.error
  const stale = err instanceof ApiError && err.status === 409
  const unpaid = !!order.invoice && order.invoice.status !== 'PAID' && order.invoice.status !== 'VOID'
  const hasAny = order.items.some((i) => resultOf(i) !== ''), empty = order.items.filter((i) => resultOf(i) === '').length
  const enteredByMe = order.items.some((i) => i.resultedBy === me?.user.id), blockedSelf = enteredByMe && !rules.data?.allowSameVerifier
  const others = (rules.data?.verifiers ?? []).filter((v) => v.id !== me?.user.id).map((v) => v.name ?? 'Staff')
  const issued = history.data?.versions[history.data.versions.length - 1]
  const reasonOk = reason.trim().length >= 3
  const t = timing(order)
  const told = order.notice && ({ QUEUED: 'is on its way to the patient', SENT: 'was sent to the patient', DELIVERED: 'reached the patient', FAILED: 'could not be sent to the patient', SKIPPED: 'was not sent to the patient' } as Record<string, string>)[order.notice.status]

  /** A value beyond a critical limit is the one typing mistake that must not pass, so it is read once more before it is saved. */
  const store = async (send: () => void) => {
    const critical = changed.filter((i) => { const v = (vals[i.id] ?? '').trim(); return isNumeric(i) && NUMBER.test(v) && isCritical(flagOf(Number(v), i)) })
    if (critical.length && (await ask({ title: 'Check the critical value', body: <><p>Read it from the machine or the worksheet once more.</p><ul className="mt-2 space-y-1">{critical.map((i) => <li key={i.id}><b className="font-semibold">{i.testName}: {vals[i.id]?.trim()} {i.unit}</b>{i.refRange && <span className="text-muted"> · normal {i.refRange}</span>}</li>)}</ul><p className="mt-2">The doctor is alerted as soon as it is saved.</p></>, yes: 'It is right, save it' })) === null) return
    send()
  }
  const mayStore = !busy && changed.length > 0 && !changed.some((i) => isNumeric(i) && /\.\d{4,}$/.test((vals[i.id] ?? '').trim())) && (replacing.length === 0 || reasonOk)
  const next = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = Array.from(boxes.current?.querySelectorAll<HTMLInputElement>('[data-result]') ?? []), to = all[all.indexOf(e.currentTarget) + (e.key === 'ArrowUp' ? -1 : 1)]
    if (to) { to.focus(); to.select() } else if (e.key === 'Enter') saveBtn.current?.focus()
  }

  // The first empty box, or the first one, is ready for typing.
  useEffect(() => { if (!editable && !amending) return; const all = Array.from(boxes.current?.querySelectorAll<HTMLInputElement>('[data-result]') ?? []); if (order.status === 'COLLECTED') (all.find((x) => !x.value) ?? all[0])?.focus() }, [order.status, editable, amending])

  // While a sample is being taken, a scanned tube fills its number in. The label of somebody else's order is refused.
  const takeBtn = useRef<HTMLButtonElement>(null)
  const [wrongLabel, setWrongLabel] = useState('')
  const readTube = (code: string) => {
    const c = code.trim()
    const own = c.toUpperCase() === order.orderNo.toUpperCase(), other = !own && /^LAB-\d{4}-/i.test(c)
    setWrongLabel(other ? c : '')
    setBarcode(own || other ? '' : c.slice(0, 40))
    if (own) toast(`This is the label of ${order.patient.fullName}.`)
    if (!other) takeBtn.current?.focus()
  }
  useScanner((code) => { if (order.status !== 'ORDERED' || !mayWrite || mode) return false; readTube(code); return true })
  const turn = (m: 'reject' | 'cancel' | 'amend' | null) => { setReason(''); setMode(m); if (m === null) setVals(typed(order)) }
  const quick = mode === 'reject' ? REJECT : mode === 'cancel' ? ['Patient left before the test', 'Ordered by mistake'] : CHANGE

  return (
    <Modal title={order.patient.fullName} onClose={onClose} size="lg" dirty={changed.length > 0}>
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="w-full text-muted">{[order.patient.patientNo, ageText(order.patient), order.patient.gender ? order.patient.gender[0] + order.patient.gender.slice(1).toLowerCase() : null, order.orderNo].filter(Boolean).join(' · ')}{order.sampleBarcode && ` · Tube ${order.sampleBarcode}`}</span>
        <Pill className={ORDER_STATUS[order.status]}>{STATUS_WORD[order.status]}</Pill>
        <span className={clsx('mr-auto', t.late ? 'font-semibold text-red-700' : 'text-muted')}>{t.text}</span>
        <RowMenu label={`More for ${order.orderNo}`} items={[
          order.status !== 'CANCELLED' && { label: 'Print the sample labels', icon: <Tag size={15} />, onSelect: () => file.mutate('labels') },
          seesValues && { label: showHistory ? 'Hide the history' : 'Show the history', icon: <History size={15} />, hint: 'Every value entered, by whom and why', onSelect: () => setShowHistory(!showHistory) },
          editable && order.items.some((i) => resultOf(i) === '' && !i.outsideReceivedAt) && { label: 'Send to an outside laboratory', icon: <Send size={15} />, hint: 'For a test that is not done here', onSelect: () => setSending(true) },
          mayWrite && ['COLLECTED', 'RESULTED'].includes(order.status) && { label: 'Reject the sample', danger: true, onSelect: () => turn('reject') },
          mayWrite && (order.status === 'ORDERED' || (order.status === 'COLLECTED' && !hasAny)) && { label: 'Cancel the order', danger: true, onSelect: () => turn('cancel') },
        ]} />
      </div>

      <div className="space-y-4">
        <Problem error={file.error} />
        {order.items.some((i) => i.revision > 0) && <div className="empty:hidden"><LabAlerts orderId={order.id} patientId={order.patient.id} view="recent" /></div>}
        {order.rejectionReason && order.status === 'ORDERED' && <p className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span><b className="font-semibold">The last sample was rejected.</b> {order.rejectionReason}. Take a new one, in a tube with a new number.</span></p>}
        {order.status === 'CANCELLED' && <p className="rounded-xl bg-surface p-3 text-sm ring-1 ring-line">Cancelled{order.cancelReason ? `: ${order.cancelReason}` : ''}</p>}
        {order.clinicalNotes && <p className="rounded-xl bg-surface p-3 text-sm ring-1 ring-line"><span className="text-muted">From the doctor: </span>{order.clinicalNotes}</p>}
        {order.status === 'RELEASED' && (
          <div className={clsx('rounded-xl p-3 text-sm ring-1', order.reportVersion > 1 ? 'bg-red-50 text-red-800 ring-red-200' : 'bg-brand-50 text-brand-800 ring-brand-200')}>
            <p className="font-semibold">{order.reportVersion > 1 ? `Corrected report, version ${order.reportVersion}. Reason: ${order.versions[order.versions.length - 1]?.reason ?? '-'}` : 'Final report'}</p>
            <p>{issued?.issuedByName ? `Released by ${issued.issuedByName}, ${when(issued.issuedAt)}. ` : ''}{order.verification ? `${VERIFICATION[order.verification]}. ` : ''}{told && `A message that it is ready ${told}.`}</p>
          </div>
        )}
        {hasAny && (order.status === 'COLLECTED' || order.status === 'RESULTED') && seesValues && <p className="text-sm font-medium text-amber-800">Not verified yet. Nothing here has gone out as a report.</p>}

        {sending && editable && <SendOut order={order} onDone={(o) => { toast('Marked as sent out'); done(o) }} onClose={() => setSending(false)} />}
        {seesValues && order.status !== 'CANCELLED' && <OutsideTests order={order} edit={editable && changed.length === 0} onDone={(o) => { toast('Report received'); done(o) }} />}

        <div ref={boxes} className="divide-y divide-line rounded-xl ring-1 ring-line">
          {order.items.map((i) => <ResultRow key={i.id} i={i} value={vals[i.id] ?? ''} onChange={(v) => setVals((x) => ({ ...x, [i.id]: v }))} edit={editable || amending} sent={editable ? sentFor(i.id) : []} delta={bench.data?.deltas.find((d) => d.itemId === i.id)?.percent} onRepeat={(s) => void repeat(s)} previous={previous.data?.find((x) => x.itemId === i.id)} seesValues={seesValues} status={order.status} onNext={next} />)}
        </div>
        {bench.error && <p className="text-xs text-muted">What the analysers sent and how the controls stand could not be loaded.</p>}
        {!!bench.data?.qc.length && <Notice title={bench.data.qcBlocksRelease && bench.data.qc.some((x) => x.holds) ? 'Quality control holds this report back' : 'Look at quality control first'}><ul className="space-y-0.5">{bench.data.qc.map((x) => <li key={x.itemId}><b className="font-semibold">{x.testName}</b>: {x.words}.</li>)}</ul></Notice>}
        {previous.error && <p className="text-xs text-muted">The earlier values could not be loaded.</p>}
        <p className={clsx('text-sm', unpaid ? 'font-medium text-amber-800' : 'text-muted')}>{!order.invoice ? order.status !== 'CANCELLED' && "These tests are on the patient's inpatient bill." : `Bill ${order.invoice.invoiceNo}: ${order.invoice.status === 'PAID' ? 'paid' : order.invoice.status === 'VOID' ? 'void' : `${rupees(dueOf(order.invoice))} due`}`}</p>

        {showHistory && <Load q={history} what="The history">{(h) => <HistoryList h={h} />}</Load>}

        {((editable && replacing.length > 0) || mode) && (
          <div className={clsx('space-y-2 rounded-xl p-3 ring-1', mode === 'reject' || mode === 'cancel' ? 'bg-red-50 ring-red-200' : 'bg-amber-50 ring-amber-200')}>
            <Field label={mode === 'reject' ? 'Why is the sample rejected?' : mode === 'cancel' ? `Why is the order cancelled?${order.status === 'ORDERED' ? ' (optional)' : ''}` : amending ? 'Why is the report corrected? This is printed on the new version.' : `Why is ${replacing.map((i) => i.testName).join(', ')} changed?`}>
              <input className={inputCls} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} autoFocus={mode !== null} />
            </Field>
            <div className="flex flex-wrap gap-1.5">{quick.map((r) => <Button key={r} type="button" size="sm" variant="ghost" onClick={() => setReason(r)}>{r}</Button>)}</div>
            {mode === 'reject' && hasAny && <p className="text-sm text-red-800">The results already entered from this sample are withdrawn. They stay in the history.</p>}
          </div>
        )}

        {cancel.unsure && <MoneyNotice m={cancel} />}
        {err && <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-600"><span className="flex-1">{err.message}</span>{stale && <Button variant="ghost" size="sm" disabled={busy} onClick={() => reload.mutate()}>Load the order again</Button>}</div>}

        {order.status === 'ORDERED' && mayWrite && mode === null && (
          <form className="space-y-3 rounded-2xl p-4 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); if (!busy) collect.mutate() }}>
            <p className="text-sm">Ask the patient to say their full name, and compare it with <b className="font-semibold">{order.patient.fullName}</b>.</p>
            <Field label="Number on the tube" hint="Scan it or type it. Leave it empty when the tube carries this order's own label."><input className={inputCls} value={barcode} maxLength={40} autoComplete="off" autoFocus onChange={(e) => { setWrongLabel(''); setBarcode(e.target.value) }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); readTube(barcode) } /* a scanner ends with Enter: that must never take the sample by itself */ }} /></Field>
            {wrongLabel && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm font-medium text-red-800 ring-1 ring-red-200">{wrongLabel} is the label of another order. Do not use this tube for {order.patient.fullName}.</p>}
            <Button ref={takeBtn} type="submit" className="w-full" disabled={busy || !!wrongLabel}>{collect.isPending ? 'Saving…' : 'The name matches. Sample taken.'}</Button>
          </form>
        )}
        {editable && (order.status === 'COLLECTED' || changed.length > 0) && <Button ref={saveBtn} className="w-full" disabled={!mayStore} onClick={() => void store(() => save.mutate())}>{save.isPending ? 'Saving…' : replacing.length ? 'Save the correction' : changed.some((i) => taken(i)) ? `Accept and save ${changed.length === 1 ? 'the result' : `${changed.length} results`}${empty > changed.length ? ', the rest later' : ''}` : empty > changed.length && changed.length > 0 ? `Save ${changed.length} of ${empty}, the rest later` : 'Save the results'}</Button>}
        {mode && (
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={() => turn(null)}>Back</Button>
            {mode === 'reject' && <Button variant="danger" className="flex-1" disabled={!reasonOk || busy} onClick={() => reject.mutate()}>{reject.isPending ? 'Saving…' : 'Reject it and take a new sample'}</Button>}
            {mode === 'cancel' && <Button variant="danger" className="flex-1" disabled={busy || (order.status !== 'ORDERED' && !reasonOk)} onClick={() => cancel.send()}>{cancel.isPending ? 'Cancelling…' : order.invoice ? 'Cancel the order and its bill' : 'Cancel the order'}</Button>}
            {amending && <Button ref={saveBtn} className="flex-1" disabled={!reasonOk || changed.length === 0 || busy} onClick={() => void store(() => amend.mutate())}>{amend.isPending ? 'Releasing…' : `Release version ${order.reportVersion + 1}`}</Button>}
          </div>
        )}

        {order.status === 'RESULTED' && mode === null && changed.length === 0 && (
          <section className="space-y-3 rounded-2xl p-4 ring-1 ring-line">
            <h3 className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck size={16} className="text-brand-700" /> Check and release</h3>
            {!mayVerify || blockedSelf ? (
              <p className="text-sm text-muted">{blockedSelf && mayVerify ? 'You entered a result on this order, so someone else has to check it. ' : 'The results are in and wait for someone who checks reports. '}{rules.isLoading ? 'Looking up who can…' : rules.error ? 'The list of people who can could not be loaded.' : others.length ? <>Can release: <b className="font-semibold text-ink">{others.join(', ')}</b>.</> : 'Nobody else at this branch can. The owner can give someone the Pathologist role in Settings, or allow one person to do both under Rules.'}</p>
            ) : (
              <p className="text-sm text-muted">Your name goes on the report.{enteredByMe ? ' It will also say that you both entered and checked it.' : ''}{order.items.some((i) => isCritical(i.flag)) && ' Releasing does not close a critical alert: a doctor still has to be told.'}{unpaid && ' The bill is not paid, so the report cannot go out yet.'}</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" disabled={file.isPending} onClick={() => file.mutate('preview')}><Eye size={16} /> See the report</Button>
              {mayVerify && !blockedSelf && <>
                <Button className="flex-1" disabled={busy} onClick={() => release.mutate(false)}>{release.isPending ? 'Releasing…' : 'I have checked these results. Release.'}</Button>
                {unpaid && can('lab:release_override') && <Button variant="ghost" disabled={busy} onClick={() => release.mutate(true)}>Release unpaid</Button>}
              </>}
            </div>
          </section>
        )}
        {order.status === 'RELEASED' && !mode && (
          <div className="flex flex-wrap gap-2">
            <Button className="flex-1" disabled={file.isPending} onClick={() => file.mutate('print')}><Printer size={16} /> {file.isPending ? 'Preparing…' : 'Print the report'}</Button>
            <Button variant="ghost" disabled={file.isPending} onClick={() => file.mutate('share')}><Share2 size={16} /> Share</Button>
            <SendToPatient path={`/lab/orders/${order.id}/send`} what="report" />
            <Button variant="ghost" disabled={file.isPending} onClick={() => file.mutate('preview')}><Eye size={16} /> Open</Button>
            {mayVerify && <Button variant="ghost" onClick={() => turn('amend')}><PenLine size={16} /> Correct the report</Button>}
          </div>
        )}
      </div>
    </Modal>
  )
}
