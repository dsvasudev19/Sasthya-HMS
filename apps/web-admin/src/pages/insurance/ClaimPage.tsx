import { PageHeader } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeft, Check, Circle, FileDown, FileUp, Paperclip, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import DocumentViewer, { type DocRow } from '../../components/DocumentViewer'
import InvoiceModal from '../../components/InvoiceModal'
import { Hold, MoneyModal, MoneyNotice } from '../../components/Money'
import { PolicyFacts } from '../../components/Policies'
import ScanModal from '../../components/ScanModal'
import Select from '../../components/Select'
import SchemeCard from './Scheme'
import { ConfirmModal, Empty, Problem, Loading, LoadError, MoneyInput, Pill, toPaise } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, ApiError, openFile } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { useMoney } from '../../lib/money'
import { fmtDay, fmtWhen, isoDay, STATUS_LABEL, STATUS_TONE, type ChecklistItem, type ClaimRow, type Payer, type Policy } from '../../lib/payers'

interface Deduction { id: string; kind: string; reason: string; amountPaise: number; patientPaise: number; writtenOffPaise: number; recoveredPaise: number; undecidedPaise: number; decidedBy: string | null }
interface Query { id: string; question: string; dueOn: string | null; raisedAt: string; raisedBy: string | null; answer: string | null; answeredAt: string | null; answeredBy: string | null; overdue: boolean }
interface Detail extends Omit<ClaimRow, 'payer' | 'query' | 'patient'> {
  patient: { id: string; fullName: string; patientNo: string; phone: string | null }; payer: Payer; branch: { name: string }; createdByName: string | null; createdAt: string; submittedAt: string | null; overrideReason: string | null; overrideByName: string | null; contestablePaise: number
  admission: { id: string; admissionNo: string; status: string; admittedAt: string; dischargedAt: string | null; doctor: string | null; room: string } | null
  policy: (Omit<Policy, 'payer' | 'checks' | 'cardDocument'> & { checks: { result: string; checkedOn: string }[] }) | null
  invoice: { id: string; invoiceNo: string; status: string; totalPaise: number; paidPaise: number; createdAt: string } | null
  estimate: { billPaise: number; deductiblePaise: number; copayPaise: number; payerPaise: number; patientPaise: number } | null; roomOverLimit: { ratePaise: number; limitPaise: number } | null
  checklist: (ChecklistItem & { key: string; done: boolean })[]; documents: { id: string; checklistKey: string | null; queryId: string | null; addedAt: string; addedBy: string | null; document: DocRow }[]; queries: Query[]
  settlements: { id: string; reference: string; amountPaise: number; tdsPaise: number; advancePaise: number; receivedOn: string; by: string | null; remittance: { id: string } | null }[]; deductions: Deduction[]
  appeals: { id: string; round: number; kind: string; soughtPaise: number; reason: string; filedAt: string; filedBy: string | null; outcome: string | null; allowedPaise: number | null; outcomeNote: string | null; closedAt: string | null }[]
  events: { id: string; status: string; amountPaise: number | null; note: string | null; at: string; by: string | null }[]; next: string[]
}
interface Person { id: string; name: string | null; roles: string[] }

const OUTCOME: Record<string, string> = { ALLOWED: 'Allowed', PARTLY: 'Partly allowed', REFUSED: 'Refused' }
/** What each step is called, and what it asks for. The server decides which steps are open. */
const STEPS: Record<string, { label: string; quiet?: boolean; amount?: string; note?: string; needNote?: boolean }> = {
  approve_preauth: { label: 'Pre-auth approved', amount: 'Total approved (₹)' }, reject_preauth: { label: 'Pre-auth refused', quiet: true, note: 'Their reason', needNote: true }, retry_preauth: { label: 'Ask for pre-auth again', amount: 'Amount to ask for (₹)', note: 'What has changed', needNote: true },
  enhance: { label: 'Ask for more', quiet: true, amount: 'New total to ask for (₹)', note: 'Why more is needed', needNote: true }, query: { label: 'They raised a query', quiet: true, note: 'What they are asking for', needNote: true }, respond: { label: 'Answer the query', note: 'What you are sending', needNote: true },
  to_reimbursement: { label: 'Change to reimbursement', quiet: true, note: 'Why', needNote: true }, submit: { label: 'Send the claim', note: 'Note (optional)' }, approve: { label: 'Claim approved', amount: 'Amount approved (₹)' }, reject: { label: 'Claim rejected', quiet: true, note: 'Their reason', needNote: true },
  settle: { label: 'Money received', amount: 'Amount received (₹)' }, finish_short: { label: 'They will pay no more', quiet: true }, resubmit: { label: 'Send again', note: 'What has changed', needNote: true }, appeal: { label: 'Appeal', quiet: true, amount: 'Amount to appeal for (₹)', note: 'Grounds of the appeal', needNote: true },
  appeal_allow: { label: 'Appeal allowed', amount: 'Extra amount allowed (₹)', note: 'Note (optional)' }, appeal_refuse: { label: 'Appeal refused', quiet: true, note: 'What they said', needNote: true }, close: { label: 'Close claim', quiet: true, note: 'Why it is being closed', needNote: true },
}
const Card = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => <section className="rounded-2xl p-4 ring-1 ring-line"><div className="mb-3 flex items-center gap-3"><h2 className="mr-auto text-sm font-semibold">{title}</h2>{action}</div>{children}</section>

function StepModal({ c, action, onClose }: { c: Detail; action: string; onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const step = STEPS[action]!
  const due = c.payTo === 'HOSPITAL' ? c.outstandingPaise : Math.max(0, c.approvedPaise - c.settledPaise - c.tdsPaise)
  const suggested = action === 'approve_preauth' ? c.preauthRequestedPaise : action === 'approve' ? c.claimedPaise : action === 'settle' ? due : action === 'appeal' ? c.contestablePaise : action === 'appeal_allow' ? c.appeals.find((a) => !a.outcome)?.soughtPaise ?? 0 : 0
  const [f, setF] = useState({ amount: suggested ? String(suggested / 100) : '', tds: '', note: '', reference: '', receivedOn: isoDay(), preauthNo: c.preauthNo ?? '', payerClaimNo: c.payerClaimNo ?? '', dueOn: '', assignTo: '', invoiceId: c.invoice?.id ?? '', claimed: '', final: false, missing: '', override: '' })
  const [reasons, setReasons] = useState([{ reason: '', amount: '' }])
  const [docs, setDocs] = useState<string[]>([])
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const people = useQuery({ queryKey: ['staff-directory'], queryFn: () => api<Person[]>('/staff-directory'), enabled: action === 'query' })
  const papers = useQuery({ queryKey: ['patient-docs', c.patient.id], queryFn: () => api<DocRow[]>(`/patients/${c.patient.id}/documents`), enabled: action === 'respond' && can('documents:read') })
  const bills = useQuery({ queryKey: ['claim-invoices', c.patient.id], queryFn: () => api<{ id: string; invoiceNo: string; totalPaise: number; paidPaise: number; status: string; createdAt: string }[]>(`/invoices?patientId=${c.patient.id}`), enabled: action === 'submit' && can('billing:read') })
  const bill = bills.data?.find((b) => b.id === f.invoiceId) ?? c.invoice
  const paise = toPaise(f.amount), tds = toPaise(f.tds)
  // What the payer is not paying at this step, which needs its reasons.
  const cut = action === 'approve' && f.amount ? c.claimedPaise - paise : action === 'finish_short' ? due : action === 'settle' && f.final ? due - paise - tds : 0
  const given = reasons.filter((r) => r.reason.trim().length >= 3).map((r) => ({ reason: r.reason.trim(), amountPaise: reasons.length === 1 ? cut : toPaise(r.amount) }))
  const cutOk = cut <= 0 || (given.length === reasons.length && given.reduce((a, r) => a + r.amountPaise, 0) === cut)
  const go = useMoney<ClaimRow & { duplicate?: boolean }>({
    scope: `claim:${c.id}:${action}`, label: action === 'settle' ? `${rupees(paise)} received on ${c.claimNo}` : `${step.label}, ${c.claimNo}`, path: `/insurance/claims/${c.id}/act`, body: () => ({
      action, ...(step.amount && action !== 'settle' ? { amountPaise: paise } : {}), ...(action === 'settle' ? { amountPaise: paise, tdsPaise: tds, reference: f.reference, receivedOn: f.receivedOn, closeShort: f.final && cut > 0 } : {}), note: f.note.trim() || undefined, ...(cut > 0 ? { reasons: given } : {}),
      ...(action === 'approve_preauth' && f.preauthNo.trim() ? { preauthNo: f.preauthNo.trim() } : {}), ...(['submit', 'approve'].includes(action) && f.payerClaimNo.trim() ? { payerClaimNo: f.payerClaimNo.trim() } : {}), ...(action === 'query' ? { dueOn: f.dueOn || undefined, assignTo: f.assignTo || undefined } : {}),
      ...(action === 'respond' ? { documentIds: docs } : {}), ...(action === 'submit' ? { invoiceId: f.invoiceId || undefined, claimedPaise: f.claimed ? toPaise(f.claimed) : undefined } : {}), missingReason: f.missing.trim() || undefined, overrideReason: f.override.trim() || undefined }),
    onSuccess: () => { for (const k of ['claim', 'claims', 'ins-summary', 'invoices', 'invoice', 'policies', 'tasks', 'inbox', 'patient']) void qc.invalidateQueries({ queryKey: [k] }); onClose() },
  })
  const err = go.error instanceof ApiError ? go.error : null
  const missing = err?.code === 'PAPERS_MISSING', override = !!err?.body?.reasonNeeded
  const ok = (!step.amount || paise > 0 || (action === 'settle' && tds > 0)) && (!step.needNote || f.note.trim().length >= 3) && cut >= 0 && cutOk && (action !== 'settle' || (f.reference.trim().length >= 3 && paise + tds <= due)) && (action !== 'submit' || !!f.invoiceId) && (!missing || f.missing.trim().length >= 3) && (!override || f.override.trim().length >= 5)
  return (
    <Modal title={step.label} onClose={onClose} size={cut > 0 || action === 'respond' ? 'lg' : 'md'}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); go.send() }}>
        <Hold m={go} className="space-y-4">
        {action === 'enhance' && <p className="text-sm text-muted">{rupees(c.preauthApprovedPaise)} is approved now. Ask for the new total, not the difference.</p>}
        {action === 'finish_short' && <p className="text-sm text-muted">{rupees(due)} of the approved amount has not come. Say why they are not paying it, then decide who bears it.</p>}
        {action === 'to_reimbursement' && <p className="text-sm text-muted">The patient will pay the hospital, and the insurer will pay the patient. You will not be owed anything by {c.payer.name}.</p>}
        {action === 'settle' && c.payTo === 'PATIENT' && <p className="rounded-xl bg-surface px-3 py-2 text-sm text-muted ring-1 ring-line">The insurer pays the patient on this claim, so nothing is put on the hospital's bill.</p>}
        {action === 'submit' && (
          <>
            <Field label="Final bill"><Select ariaLabel="Final bill" value={f.invoiceId} onChange={(invoiceId) => set({ invoiceId })} placeholder={bills.isLoading ? 'Loading…' : 'Choose the bill'} options={(bills.data ?? (c.invoice ? [c.invoice] : [])).filter((b) => b.status !== 'VOID').map((b) => ({ value: b.id, label: `${b.invoiceNo} · ${rupees(b.totalPaise)}`, hint: fmtDate(b.createdAt) }))} /></Field>
            {!f.invoiceId && c.admission?.status === 'ADMITTED' && <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-200">{c.patient.fullName} is still admitted. The final bill comes at discharge.</p>}
            {bill && <Field label="Amount to claim (₹)"><MoneyInput value={f.claimed} onChange={(claimed) => set({ claimed })} placeholder={String(bill.totalPaise / 100)} /><span className="mt-1 block text-xs font-normal text-muted">Leave empty for the whole bill. Leave out what the patient has to pay.</span></Field>}
            {c.estimate && c.estimate.patientPaise > 0 && <p className="text-xs text-muted">By this policy's terms the patient would bear about {rupees(c.estimate.patientPaise)}. {c.payer.name} decides.</p>}
          </>
        )}
        {step.amount && <div className="grid gap-3 sm:grid-cols-2"><Field label={step.amount}><MoneyInput autoFocus value={f.amount} onChange={(amount) => set({ amount })} /></Field>{action === 'settle' && <Field label="Tax deducted, TDS (₹)"><MoneyInput value={f.tds} onChange={(v) => set({ tds: v })} placeholder="0" /></Field>}</div>}
        {action === 'settle' && (
          <>
            <div className="grid gap-3 sm:grid-cols-2"><Field label="UTR or cheque number"><input className={inputCls} value={f.reference} onChange={(e) => set({ reference: e.target.value })} /></Field><Field label="Date received"><input type="date" max={isoDay()} className={inputCls} value={f.receivedOn} onChange={(e) => set({ receivedOn: e.target.value })} /></Field></div>
            {paise + tds > due ? <p role="alert" className="text-sm text-red-600">Only {rupees(due)} is due on this claim.</p> : paise + tds > 0 && paise + tds < due && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4" checked={f.final} onChange={(e) => set({ final: e.target.checked })} />This is all they will pay. The other {rupees(due - paise - tds)} is refused.</label>}
          </>
        )}
        {cut < 0 && <p role="alert" className="text-sm text-red-600">That is more than the {rupees(c.claimedPaise)} claimed.</p>}
        {cut > 0 && (
          <fieldset className="space-y-2"><legend className="text-sm font-medium">Why {rupees(cut)} is not being paid</legend>
            {reasons.map((r, i) => <div key={i} className="flex gap-2"><input aria-label="Reason" className={`${inputCls} flex-1`} placeholder="Their reason, such as items not covered" value={r.reason} onChange={(e) => setReasons(reasons.map((x, j) => (j === i ? { ...x, reason: e.target.value } : x)))} />{reasons.length > 1 && <><MoneyInput label="Amount" className="!w-32" placeholder="₹" value={r.amount} onChange={(amount) => setReasons(reasons.map((x, j) => (j === i ? { ...x, amount } : x)))} /><button type="button" aria-label="Remove this reason" className="rounded-lg px-1.5 text-muted hover:text-red-600" onClick={() => setReasons(reasons.filter((_, j) => j !== i))}><X size={16} /></button></>}</div>)}
            <button type="button" className="text-sm font-semibold text-brand-700" onClick={() => setReasons([...reasons, { reason: '', amount: '' }])}>Split into more reasons</button>
            {reasons.length > 1 && !cutOk && <p className="text-xs text-amber-800">The amounts must add up to {rupees(cut)}. Now {rupees(given.reduce((a, r) => a + r.amountPaise, 0))}.</p>}
          </fieldset>
        )}
        {action === 'approve_preauth' && <Field label="Their approval number"><input className={inputCls} value={f.preauthNo} onChange={(e) => set({ preauthNo: e.target.value })} /></Field>}
        {['submit', 'approve'].includes(action) && <Field label="Their claim number"><input className={inputCls} value={f.payerClaimNo} onChange={(e) => set({ payerClaimNo: e.target.value })} placeholder="If they have given one" /></Field>}
        {step.note && <Field label={step.note}><textarea className={inputCls} rows={2} autoFocus={!step.amount && action !== 'submit'} value={f.note} onChange={(e) => set({ note: e.target.value })} /></Field>}
        {action === 'query' && <div className="grid gap-3 sm:grid-cols-2"><Field label="Answer by"><input type="date" min={isoDay()} className={inputCls} value={f.dueOn} onChange={(e) => set({ dueOn: e.target.value })} />{c.payer.queryDays !== null && !f.dueOn && <span className="mt-1 block text-xs font-normal text-muted">Empty means {c.payer.queryDays} days from today.</span>}</Field><Field label="Who will answer"><Select ariaLabel="Who will answer" value={f.assignTo} onChange={(assignTo) => set({ assignTo })} placeholder="Me" options={[{ value: '', label: 'Me' }, ...(people.data ?? []).map((p) => ({ value: p.id, label: p.name ?? 'Staff' }))]} /><span className="mt-1 block text-xs font-normal text-muted">They get a task with this date.</span></Field></div>}
        {action === 'respond' && <fieldset><legend className="mb-1.5 text-sm font-medium">Papers sent with the answer</legend>{papers.isLoading ? <Loading /> : !papers.data?.length ? <p className="text-sm text-muted">No documents on this patient yet. Add them from the claim page.</p> : <div className="max-h-48 space-y-1 overflow-y-auto rounded-xl p-2 ring-1 ring-line">{papers.data.map((d) => <label key={d.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface"><input type="checkbox" className="size-4" checked={docs.includes(d.id)} onChange={(e) => setDocs(e.target.checked ? [...docs, d.id] : docs.filter((x) => x !== d.id))} /><span className="mr-auto">{d.title}</span><span className="text-xs text-muted">{fmtDate(d.createdAt)}</span></label>)}</div>}</fieldset>}
        {missing && <Field label="Why you are sending it without them"><input className={inputCls} autoFocus value={f.missing} onChange={(e) => set({ missing: e.target.value })} /></Field>}
        {override && <Field label="Why you are going ahead"><input className={inputCls} autoFocus value={f.override} onChange={(e) => set({ override: e.target.value })} /></Field>}
        <div className="flex gap-2"><Button type="submit" className="flex-1" disabled={!ok}>{go.isPending ? 'Saving…' : step.label}</Button><Button type="button" variant="ghost" onClick={onClose}>Back</Button></div>
        </Hold>
        <MoneyNotice m={go} />
      </form>
    </Modal>
  )
}

function AttachModal({ c, onClose, onUpload }: { c: Detail; onClose: () => void; onUpload: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const [picked, setPicked] = useState<string[]>([])
  const [key, setKey] = useState(c.checklist.find((x) => !x.done)?.key ?? '')
  const docs = useQuery({ queryKey: ['patient-docs', c.patient.id], queryFn: () => api<DocRow[]>(`/patients/${c.patient.id}/documents`) })
  const save = useMutation({ mutationFn: () => api(`/insurance/claims/${c.id}/documents`, { method: 'POST', body: JSON.stringify({ documentIds: picked, checklistKey: key || undefined }) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['claim', c.id] }); onClose() } })
  return (
    <Modal title="Add papers to this claim" onClose={onClose}>
      <div className="space-y-4">
        {docs.isLoading ? <Loading /> : docs.error ? <LoadError what="Documents" error={docs.error} retry={() => void docs.refetch()} /> : !docs.data?.length ? <Empty>No documents on this patient yet.</Empty> : <div className="max-h-64 space-y-1 overflow-y-auto rounded-xl p-2 ring-1 ring-line">{docs.data.map((d) => <label key={d.id} className="flex items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-surface"><input type="checkbox" className="size-4" checked={picked.includes(d.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, d.id] : picked.filter((x) => x !== d.id))} /><span className="mr-auto">{d.title}</span><span className="text-xs text-muted">{fmtDate(d.createdAt)}</span></label>)}</div>}
        {can('documents:write') && <Button variant="ghost" className="w-full" onClick={onUpload}><FileUp size={15} /> Scan or upload a new one</Button>}
        {c.checklist.length > 0 && <Field label={`On ${c.payer.name}'s list, this is`}><Select ariaLabel="Checklist line" value={key} onChange={setKey} options={[{ value: '', label: 'Something else' }, ...c.checklist.map((x) => ({ value: x.key, label: x.label, hint: x.done ? 'already added' : undefined }))]} /></Field>}
        <Problem error={save.error} />
        <Button className="w-full" disabled={!picked.length || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Adding…' : picked.length > 1 ? `Add ${picked.length} papers` : 'Add paper'}</Button>
      </div>
    </Modal>
  )
}

function DecideModal({ c, d, onClose }: { c: Detail; d: Deduction; onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const mayWrite = can('insurance:writeoff')
  const [bearer, setBearer] = useState<'PATIENT' | 'WRITE_OFF'>('PATIENT')
  const open = d.undecidedPaise + (bearer === 'WRITE_OFF' ? d.patientPaise : 0)
  const [amount, setAmount] = useState('')
  const paise = amount ? toPaise(amount) : open
  const save = useMoney<unknown, string>({ scope: `deduction:${d.id}`, label: `Decision on ${rupees(paise)}, ${c.claimNo}`, path: `/insurance/claims/${c.id}/deductions/${d.id}/decide`, body: (reason) => ({ bearer, amountPaise: paise, reason }), onSuccess: () => { for (const k of ['claim', 'claims', 'ins-summary', 'invoice', 'invoices', 'patient']) void qc.invalidateQueries({ queryKey: [k] }); onClose() } })
  return (
    <MoneyModal m={save} title={`Who bears ${rupees(open)}?`} action={bearer === 'PATIENT' ? `Patient pays ${rupees(paise)}` : `Write off ${rupees(paise)}`} ready={paise > 0 && paise <= open} onSend={save.send} onClose={onClose}>
      <p className="text-muted">{c.payer.name} did not pay this: {d.reason}.</p>
      <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Who bears it">
        {([['PATIENT', 'The patient', 'It stays on their bill.'], ['WRITE_OFF', 'The hospital', mayWrite ? 'Written off. This cannot be undone.' : 'Needs the write-off permission.']] as const).map(([k, l, h]) => <button key={k} type="button" role="radio" aria-checked={bearer === k} disabled={k === 'WRITE_OFF' && !mayWrite} onClick={() => setBearer(k)} className={clsx('rounded-xl p-3 text-left text-sm outline-none ring-1 transition focus-visible:ring-4 focus-visible:ring-brand-200 disabled:opacity-50', bearer === k ? 'bg-brand-50 ring-brand-500' : 'ring-line hover:bg-surface')}><span className="block font-semibold">{l}</span><span className="block text-xs text-muted">{h}</span></button>)}
      </div>
      <Field label="Amount (₹)"><MoneyInput value={amount} onChange={setAmount} placeholder={String(open / 100)} />{(paise > open || paise <= 0) && <span role="alert" className="mt-1 block text-xs font-normal text-red-600">Enter up to {rupees(open)}.</span>}</Field>
    </MoneyModal>
  )
}

function EditModal({ c, onClose }: { c: Detail; onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const [f, setF] = useState({ payerClaimNo: c.payerClaimNo ?? '', preauthNo: c.preauthNo ?? '', diagnosis: c.diagnosis ?? '', packageCode: c.packageCode ?? '', notes: c.notes ?? '', admissionId: '' })
  const stays = useQuery({ queryKey: ['claim-stays', c.patient.id], queryFn: async () => (await Promise.all(['ADMITTED', 'DISCHARGED'].map((s) => api<{ id: string; admissionNo: string; admittedAt: string }[]>(`/ipd/admissions?status=${s}&patientId=${c.patient.id}`)))).flat(), enabled: !c.admission && can('ipd:read') })
  const save = useMutation({ mutationFn: () => api(`/insurance/claims/${c.id}`, { method: 'PATCH', body: JSON.stringify({ payerClaimNo: f.payerClaimNo.trim() || null, preauthNo: f.preauthNo.trim() || null, diagnosis: f.diagnosis.trim() || null, notes: f.notes.trim() || null, ...(c.payer.kind === 'GOVERNMENT' && f.packageCode !== (c.packageCode ?? '') ? { packageCode: f.packageCode.trim() || null } : {}), ...(f.admissionId ? { admissionId: f.admissionId } : {}) }) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['claim', c.id] }); void qc.invalidateQueries({ queryKey: ['claims'] }); onClose() } })
  return (
    <Modal title="Claim details" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        {!c.admission && <Field label="Admission"><Select ariaLabel="Admission" value={f.admissionId} onChange={(admissionId) => setF({ ...f, admissionId })} placeholder={stays.data?.length === 0 ? 'No admission on this patient' : 'Link the admission'} options={(stays.data ?? []).map((a) => ({ value: a.id, label: `${a.admissionNo} · ${fmtDate(a.admittedAt)}` }))} /></Field>}
        <Field label="Their claim number"><input className={inputCls} value={f.payerClaimNo} onChange={(e) => setF({ ...f, payerClaimNo: e.target.value })} /></Field>
        <Field label="Their pre-auth number"><input className={inputCls} value={f.preauthNo} onChange={(e) => setF({ ...f, preauthNo: e.target.value })} /></Field>
        {c.payer.kind === 'GOVERNMENT' && (c.packageCode ?? '').length <= 40 && <Field label="Scheme package code" hint="Packages added from the list write their codes here"><input className={inputCls} value={f.packageCode} onChange={(e) => setF({ ...f, packageCode: e.target.value })} /></Field>}
        <Field label="Diagnosis"><input className={inputCls} value={f.diagnosis} onChange={(e) => setF({ ...f, diagnosis: e.target.value })} /></Field>
        <Field label="Notes"><textarea className={inputCls} rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
      </form>
    </Modal>
  )
}

/** One claim from start to finish: the next step, the money, the papers, and everything that has happened. */
export default function ClaimPage() {
  const { id = '' } = useParams()
  const { can } = useAuth()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['claim', id], queryFn: () => api<Detail>(`/insurance/claims/${id}`) })
  const [step, setStep] = useState<string | null>(null)
  const [modal, setModal] = useState<'attach' | 'scan' | 'edit' | null>(null)
  const [decide, setDecide] = useState<Deduction | null>(null)
  const [doc, setDoc] = useState<DocRow | null>(null)
  const [bill, setBill] = useState(false)
  const [drop, setDrop] = useState<string | null>(null)
  const remove = useMutation({ mutationFn: (link: string) => api(`/insurance/claims/${id}/documents/${link}/remove`, { method: 'POST' }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['claim', id] }) } })
  const print = useMutation({ mutationFn: (kind: string) => openFile(`/insurance/claims/${id}/${kind}.pdf`) })
  const back = <Link to="/insurance" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft size={15} /> All claims</Link>
  if (q.isLoading) return <div className="space-y-4">{back}<Loading /></div>
  if (q.error || !q.data) return <div className="space-y-4">{back}<LoadError what="This claim" error={q.error ?? new Error('')} retry={() => void q.refetch()} /></div>
  const c = q.data, write = can('insurance:write')
  const openQ = c.queries.find((x) => !x.answeredAt)
  const main = c.next.filter((n) => !STEPS[n]?.quiet), rest = c.next.filter((n) => STEPS[n]?.quiet)
  const money: [string, number][] = [['Pre-auth asked', c.preauthRequestedPaise], ['Pre-auth given', c.preauthApprovedPaise], ['Bill', c.billedPaise || c.invoice?.totalPaise || 0], ['Claimed', c.claimedPaise], ['Approved', c.approvedPaise], ['Received', c.settledPaise], ['Tax deducted', c.tdsPaise], ['Refused', c.disallowedPaise]]
  const loose = c.documents.filter((d) => !d.checklistKey && !d.queryId)
  const paper = (d: Detail['documents'][number]) => <span key={d.id} className="inline-flex items-center gap-1"><button className="inline-flex items-center gap-1 rounded text-sm font-medium text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-300 disabled:text-muted disabled:no-underline" disabled={!can('documents:read')} onClick={() => setDoc(d.document)}><Paperclip size={13} />{d.document.title}</button>{write && c.status !== 'CLOSED' && <button aria-label={`Take ${d.document.title} off the claim`} className="rounded p-1 text-muted hover:text-red-600 focus-visible:ring-2 focus-visible:ring-brand-300" onClick={() => setDrop(d.id)}><X size={13} /></button>}</span>
  return (
    <div className="space-y-5 pb-6">
      <PageHeader back={<Link to="/insurance" className="inline-flex items-center gap-1.5 hover:text-ink"><ArrowLeft size={15} /> Claims</Link>} title={<>{c.claimNo} <Pill className={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Pill>{c.overLimit && <Pill className="bg-amber-100 text-amber-800">Over the sum insured</Pill>}</>}
        sub={<><Link className="font-medium text-brand-700 hover:underline" to={`/patients/${c.patient.id}`}>{c.patient.fullName}</Link> · {c.patient.patientNo} · {c.payer.name} · {c.kind === 'CASHLESS' ? 'cashless' : 'reimbursement'}{c.payTo === 'PATIENT' ? ', paid to the patient' : ''}</>}>
        <Button variant="ghost" disabled={print.isPending} onClick={() => print.mutate('summary')}><FileDown size={15} /> Claim letter</Button>
        {c.kind === 'CASHLESS' && <Button variant="ghost" disabled={print.isPending} onClick={() => print.mutate('preauth')}><FileDown size={15} /> Pre-auth form</Button>}
        {c.payer.kind === 'GOVERNMENT' && can('documents:read') && <Button variant="ghost" disabled={print.isPending} onClick={() => print.mutate('file')}><FileDown size={15} /> Claim file, all papers</Button>}
        {write && c.status !== 'CLOSED' && <Button variant="ghost" onClick={() => setModal('edit')}>Edit details</Button>}
      </PageHeader>
      <Problem error={print.error} />

      {write && c.next.length > 0 && <section aria-label="Next step" className="flex flex-wrap items-center gap-2 rounded-2xl bg-surface p-3 ring-1 ring-line">{main.map((n) => <Button key={n} onClick={() => setStep(n)}>{STEPS[n]?.label ?? n}</Button>)}{rest.map((n) => <Button key={n} variant="ghost" onClick={() => setStep(n)}>{STEPS[n]?.label ?? n}</Button>)}</section>}
      {openQ && <div className={clsx('rounded-2xl p-4 text-sm ring-1', openQ.overdue ? 'bg-red-50 text-red-800 ring-red-200' : 'bg-amber-50 text-amber-900 ring-amber-200')}><p className="font-semibold">{c.payer.name} asked: {openQ.question}</p><p>{openQ.dueOn ? `${openQ.overdue ? 'The answer was due' : 'Answer'} by ${fmtDay(openQ.dueOn)}. ` : ''}Noted by {openQ.raisedBy} on {fmtWhen(openQ.raisedAt)}.</p></div>}
      {c.roomOverLimit && <p className="rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">The room costs {rupees(c.roomOverLimit.ratePaise)} a day, above this policy's limit of {rupees(c.roomOverLimit.limitPaise)}. Insurers usually pay less when it is. Tell the patient.</p>}

      <div className="grid gap-5 lg:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-5">
          <Card title="Money" action={c.invoice && can('billing:read') ? <button className="text-sm font-semibold text-brand-700 hover:underline" onClick={() => setBill(true)}>Bill {c.invoice.invoiceNo}</button> : undefined}>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">{money.map(([l, v]) => <div key={l} className="rounded-xl bg-surface p-3"><dt className="text-xs text-muted">{l}</dt><dd className={clsx('font-bold', !v && 'font-normal text-muted')}>{v ? rupees(v) : '-'}</dd></div>)}</dl>
            {c.outstandingPaise > 0 && <p className="mt-3 text-sm font-semibold">{c.payer.name} still owes {rupees(c.outstandingPaise)}.</p>}
            {c.deductions.length > 0 && (
              <div className="mt-4"><h3 className="mb-1.5 text-sm font-medium">Not paid by the insurer</h3><ul className="divide-y divide-line rounded-xl ring-1 ring-line">{c.deductions.map((d) => <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-sm"><span className="mr-auto min-w-40">{d.reason}<span className="block text-xs text-muted">{[d.patientPaise ? `patient pays ${rupees(d.patientPaise)}` : '', d.writtenOffPaise ? `written off ${rupees(d.writtenOffPaise)}` : '', d.recoveredPaise ? `${rupees(d.recoveredPaise)} asked again or allowed later` : '', d.undecidedPaise && c.payTo === 'HOSPITAL' ? `${rupees(d.undecidedPaise)} not decided` : ''].filter(Boolean).join(' · ')}</span></span><span className="font-semibold">{rupees(d.amountPaise)}</span>{write && c.payTo === 'HOSPITAL' && c.status !== 'APPEAL' && (d.undecidedPaise > 0 || (d.patientPaise > 0 && can('insurance:writeoff'))) && <Button variant="ghost" className="!py-1.5" onClick={() => setDecide(d)}>{d.undecidedPaise > 0 ? 'Decide' : 'Change'}</Button>}</li>)}</ul></div>
            )}
            {c.settlements.length > 0 && <div className="mt-4"><h3 className="mb-1.5 text-sm font-medium">Received</h3><ul className="divide-y divide-line rounded-xl ring-1 ring-line">{c.settlements.map((s) => <li key={s.id} className="flex flex-wrap gap-x-4 gap-y-1 px-3 py-2.5 text-sm"><span className="mr-auto">{s.reference}<span className="block text-xs text-muted">{fmtDay(s.receivedOn)}{s.by ? ` · ${s.by}` : ''}{s.remittance ? ' · part of one payment for many claims' : ''}{s.advancePaise ? ` · ${rupees(s.advancePaise)} went to the patient's deposit` : ''}</span></span><span className="text-right font-semibold">{rupees(s.amountPaise)}{s.tdsPaise > 0 && <span className="block text-xs font-normal text-muted">+ {rupees(s.tdsPaise)} tax</span>}</span></li>)}</ul></div>}
          </Card>

          {c.payer.kind === 'GOVERNMENT' && <SchemeCard claimId={c.id} payerId={c.payer.id} payerName={c.payer.name} policyId={c.policy?.id ?? null} write={write} />}

          <Card title="Papers" action={write && c.status !== 'CLOSED' ? <Button variant="ghost" className="!py-1.5" onClick={() => setModal('attach')}><Paperclip size={14} /> Add papers</Button> : undefined}>
            {c.checklist.length > 0 && <ul className="mb-3 space-y-2">{c.checklist.map((i) => <li key={i.key} className="flex flex-wrap items-center gap-2 text-sm">{i.done ? <Check size={16} className="text-brand-700" aria-label="Added" /> : <Circle size={16} className={i.required ? 'text-amber-600' : 'text-slate-400'} aria-label="Missing" />}<span className={clsx(!i.done && i.required && 'font-medium')}>{i.label}</span><span className="text-xs text-muted">{i.stage === 'PREAUTH' ? 'for pre-auth' : ''}{i.required ? '' : i.stage === 'PREAUTH' ? ', if there is one' : 'if there is one'}</span>{c.documents.filter((d) => d.checklistKey === i.key).map(paper)}</li>)}</ul>}
            {loose.length > 0 ? <div className="flex flex-wrap gap-x-5 gap-y-1">{loose.map(paper)}</div> : c.checklist.length === 0 && <p className="text-sm text-muted">No papers added. {can('insurance:manage') ? <>You can list what {c.payer.name} asks for under <Link className="text-brand-700 underline" to="/insurance?tab=payers">Insurers and TPAs</Link>.</> : ''}</p>}
          </Card>

          {c.queries.length > 0 && <Card title="Queries and answers"><ul className="space-y-3">{c.queries.map((x) => <li key={x.id} className="rounded-xl bg-surface p-3 text-sm"><p className="font-medium">{x.question}</p><p className="text-xs text-muted">{fmtWhen(x.raisedAt)}{x.dueOn ? ` · due ${fmtDay(x.dueOn)}` : ''}</p>{x.answeredAt ? <><p className="mt-2">{x.answer}</p><p className="text-xs text-muted">Answered by {x.answeredBy}, {fmtWhen(x.answeredAt)}</p><div className="flex flex-wrap gap-x-4">{c.documents.filter((d) => d.queryId === x.id).map(paper)}</div></> : <p className="mt-2 font-semibold text-amber-800">Not answered yet</p>}</li>)}</ul></Card>}
          {c.appeals.length > 0 && <Card title="Sent again and appeals"><ol className="space-y-3">{c.appeals.map((a) => <li key={a.id} className="rounded-xl bg-surface p-3 text-sm"><p className="flex flex-wrap items-center gap-2 font-medium">{a.kind === 'APPEAL' ? 'Appeal' : 'Sent again'} for {rupees(a.soughtPaise)}<Pill className={a.outcome === null ? 'bg-sky-100 text-sky-700' : a.outcome === 'REFUSED' ? 'bg-red-100 text-red-700' : 'bg-brand-100 text-brand-700'}>{a.outcome ? `${OUTCOME[a.outcome]}${a.allowedPaise ? ` ${rupees(a.allowedPaise)}` : ''}` : 'Waiting'}</Pill></p><p>{a.reason}</p><p className="text-xs text-muted">{a.filedBy}, {fmtWhen(a.filedAt)}{a.closedAt ? ` · answered ${fmtWhen(a.closedAt)}` : ''}{a.outcomeNote ? ` · ${a.outcomeNote}` : ''}</p></li>)}</ol></Card>}
        </div>

        <aside className="min-w-0 space-y-5">
          <Card title="Policy">{c.policy ? <div className="space-y-2 text-sm"><p className="font-medium">{c.policy.policyNo}</p><PolicyFacts narrow p={{ ...c.policy, payer: c.payer, checks: [], cardDocument: null }} /></div> : <p className="text-sm text-muted">Raised before policies were required. No policy is linked.</p>}{c.overrideReason && <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">{c.overrideByName} allowed this past the checks: {c.overrideReason}</p>}</Card>
          <Card title="Treatment"><dl className="space-y-1.5 text-sm">{([['Diagnosis', c.diagnosis], ['Admission', c.admission ? `${c.admission.admissionNo}, ${c.admission.room}` : null], ['Doctor', c.admission?.doctor ?? null], ['Admitted', c.admission ? fmtDate(c.admission.admittedAt) : null], ['Discharged', c.admission?.dischargedAt ? fmtDate(c.admission.dischargedAt) : c.admission ? 'Still admitted' : null], ['Treatment date', c.admission ? null : fmtDay(c.serviceDate)], ['Pre-auth no.', c.preauthNo], ['Their claim no.', c.payerClaimNo], ['Package code', c.packageCode], ['Notes', c.notes]] as [string, string | null][]).filter(([, v]) => v).map(([k, v]) => <div key={k} className="flex gap-3"><dt className="w-28 shrink-0 text-muted">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}</dl></Card>
          <Card title="Everything that happened"><ol className="space-y-3 border-l-2 border-line pl-4 text-sm">{[...c.events].reverse().map((e) => <li key={e.id}><p className="break-words font-medium">{e.note ?? STATUS_LABEL[e.status]}{e.amountPaise && !e.note?.startsWith('₹') ? ` · ${rupees(e.amountPaise)}` : ''}</p><p className="text-xs text-muted">{e.by} · {fmtWhen(e.at)}</p></li>)}</ol></Card>
        </aside>
      </div>
      {step && <StepModal c={c} action={step} onClose={() => setStep(null)} />}
      {modal === 'attach' && <AttachModal c={c} onClose={() => setModal(null)} onUpload={() => setModal('scan')} />}
      {modal === 'scan' && <ScanModal patientId={c.patient.id} defaultKind="INSURANCE" onClose={() => setModal('attach')} />}
      {modal === 'edit' && <EditModal c={c} onClose={() => setModal(null)} />}
      {decide && <DecideModal c={c} d={decide} onClose={() => setDecide(null)} />}
      {doc && <DocumentViewer doc={doc} onClose={() => setDoc(null)} />}
      {bill && c.invoice && <InvoiceModal invoiceId={c.invoice.id} onClose={() => setBill(false)} />}
      {drop && <ConfirmModal title="Take this paper off the claim?" action="Take it off" onConfirm={() => remove.mutateAsync(drop)} onClose={() => setDrop(null)}><p>It stays in the patient&rsquo;s record.</p></ConfirmModal>}
    </div>
  )
}
