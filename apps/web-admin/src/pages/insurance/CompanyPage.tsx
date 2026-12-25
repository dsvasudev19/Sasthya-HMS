import { type Column, numCls, PageHeader, SearchBox, Table } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeft, Download, FileDown, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Kpi } from '../../components/charts'
import InvoiceModal from '../../components/InvoiceModal'
import { Hold, MoneyModal, MoneyNotice } from '../../components/Money'
import Select from '../../components/Select'
import { ConfirmModal, Empty, Problem, Loading, LoadError, MoneyInput, Pill, Tabs, toPaise } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, downloadFile, openFile } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { useMoney } from '../../lib/money'
import { useDebounced, usePaged } from '../../lib/paged'
import { CONTRACT, fmtDay, isoDay, RELATION, relationLabel } from '../../lib/payers'
import type { FeeItem } from '../../lib/types'
import { CompanyModal, type Terms } from './Companies'

interface Rate { id: string; feeItemId: string | null; lineKind: string | null; fixedPaise: number | null; discountPercent: number | null; feeItem: { id: string; name: string; pricePaise: number } | null }
interface Member { id: string; employeeNo: string; fullName: string; relationship: string; employeeId: string | null; entitlement: string | null; companyPercent: number | null; validUntil: string | null; active: boolean; patient: { id: string; fullName: string; patientNo: string } | null }
interface Statement { id: string; statementNo: string; fromDate: string; toDate: string; issuedAt: string; dueOn: string; status: 'ISSUED' | 'CANCELLED'; totalPaise: number; duePaise: number; bills: number; overdue: boolean; cancelReason: string | null }
interface Receipt { id: string; method: string; reference: string; receivedOn: string; amountPaise: number; tdsPaise: number; note: string | null; chequeStatus: 'PENDING' | 'CLEARED' | 'BOUNCED' | null; unmatchedPaise: number; unmatchedTdsPaise: number }
interface Charge { id: string; patient: { id: string; fullName: string }; employeeNo: string | null; invoice: { id: string; invoiceNo: string; createdAt: string; totalPaise: number }; sharePaise: number; receivedPaise: number; writtenOffPaise: number; duePaise: number; letterNo: string | null; overLimit: boolean; overrideReason: string | null; statement: { id: string; statementNo: string } | null }
/** The company without its long lists, which are read page by page. */
interface Detail extends Terms { rates: Rate[]; loosePaise: number; counts: { bills: number; statements: number; receipts: number; people: number; employees: number } }

const KINDS: Record<string, string> = { CONSULTATION: 'All consultations', SERVICE: 'All services', LAB: 'All lab tests', MEDICINE: 'All medicines', OTHER: 'All other charges' }
const METHODS = [{ value: 'BANK_TRANSFER', label: 'Bank transfer' }, { value: 'CHEQUE', label: 'Cheque' }, { value: 'UPI', label: 'UPI' }, { value: 'CARD', label: 'Card' }, { value: 'CASH', label: 'Cash' }]
const useRefresh = (id: string) => { const qc = useQueryClient(); return () => { for (const k of [['company', id], ['companies'], ['ins-summary'], ['invoice'], ['invoices'], ['patient']]) void qc.invalidateQueries({ queryKey: k }) } }

function RatesModal({ c, onClose }: { c: Detail; onClose: () => void }) {
  const refresh = useRefresh(c.id)
  const fees = useQuery({ queryKey: ['fee-items'], queryFn: () => api<FeeItem[]>('/fee-items') })
  const [rows, setRows] = useState(c.rates.map((r) => ({ on: r.feeItemId ?? r.lineKind ?? '', how: r.fixedPaise === null ? 'off' : 'fixed', value: r.fixedPaise === null ? String(r.discountPercent) : String(r.fixedPaise / 100) })))
  const row = (i: number, p: Partial<(typeof rows)[number]>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...p } : x)))
  const options = [...Object.entries(KINDS).map(([value, label]) => ({ value, label, hint: 'Discount only' })), ...(fees.data ?? []).map((f) => ({ value: f.id, label: f.name, hint: `Usual price ${rupees(f.pricePaise)}` }))]
  const save = useMutation({ mutationFn: () => api(`/companies/${c.id}/rates`, { method: 'PUT', body: JSON.stringify({ rates: rows.map((r) => ({ ...(KINDS[r.on] ? { lineKind: r.on } : { feeItemId: r.on }), ...(r.how === 'fixed' && !KINDS[r.on] ? { fixedPaise: toPaise(r.value) } : { discountPercent: Number(r.value) }) })) }) }), onSuccess: () => { refresh(); onClose() } })
  const bad = rows.some((r) => !r.on || r.value === '' || ((r.how === 'off' || KINDS[r.on]) && Number(r.value) > 100)), twice = new Set(rows.map((r) => r.on)).size !== rows.length
  return (
    <Modal title={`Prices agreed with ${c.name}`} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <p className="text-sm text-muted">These are used when a bill is made for this company. Bills already made do not change.</p>
        {fees.error && <LoadError what="Your price list" error={fees.error} retry={() => void fees.refetch()} />}
        <div className="space-y-2">{rows.map((r, i) => <div key={i} className="flex flex-wrap items-center gap-2 sm:flex-nowrap"><div className="min-w-0 flex-1 basis-full sm:basis-auto"><Select ariaLabel="Item" value={r.on} onChange={(on) => row(i, { on })} placeholder="Choose an item" options={options} /></div><div className="w-36 shrink-0"><Select ariaLabel="Price or discount" value={KINDS[r.on] ? 'off' : r.how} onChange={(how) => row(i, { how })} options={KINDS[r.on] ? [{ value: 'off', label: '% less' }] : [{ value: 'fixed', label: 'Price (₹)' }, { value: 'off', label: '% less' }]} /></div><MoneyInput label="Amount" className="!w-28" value={r.value} onChange={(value) => row(i, { value })} /><button type="button" aria-label="Remove this price" className="rounded-lg p-2 text-muted hover:text-red-600 focus-visible:ring-2 focus-visible:ring-brand-300" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={16} /></button></div>)}</div>
        <button type="button" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700" onClick={() => setRows([...rows, { on: '', how: 'fixed', value: '' }])}><Plus size={14} /> Add a price</button>
        {twice && <p role="alert" className="text-sm text-red-600">The same item is on the list twice.</p>}
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={bad || twice || save.isPending}>{save.isPending ? 'Saving…' : 'Save prices'}</Button>
      </form>
    </Modal>
  )
}

function MemberModal({ c, member: m, onClose }: { c: Detail; member?: Member; onClose: () => void }) {
  const refresh = useRefresh(c.id)
  const [many, setMany] = useState(false)
  const [paste, setPaste] = useState('')
  const [f, setF] = useState({ fullName: m?.fullName ?? '', employeeNo: m?.employeeNo ?? '', relationship: m?.relationship ?? 'SELF', employeeId: m?.employeeId ?? '', entitlement: m?.entitlement ?? '', percent: m?.companyPercent === null || !m ? '' : String(m.companyPercent), validUntil: m?.validUntil?.slice(0, 10) ?? '', active: m?.active ?? true })
  const [who, setWho] = useState(''), [picked, setPicked] = useState<Member | null>(null)
  const asked = useDebounced(who.trim())
  const found = useQuery({ queryKey: ['company', c.id, 'employees', asked], queryFn: () => api<{ rows: Member[]; total: number }>(`/companies/${c.id}/members?relationship=SELF&page=1&pageSize=50&q=${encodeURIComponent(asked)}`), enabled: !m && !many && f.relationship !== 'SELF', placeholderData: (d) => d })
  const staff = [...(picked && !found.data?.rows.some((x) => x.id === picked.id) ? [picked] : []), ...(found.data?.rows ?? [])]
  const people = paste.split('\n').map((l) => l.split(/[,\t]/).map((x) => x.trim())).filter((l) => l.some(Boolean))
  const badLine = people.findIndex((l) => !l[0] || (l[1] ?? '').length < 2)
  const save = useMutation({
    mutationFn: () => {
      const rest = { entitlement: f.entitlement.trim() || null, companyPercent: f.percent === '' ? null : Number(f.percent), validUntil: f.validUntil || null }
      if (m) return api(`/companies/${c.id}/members/${m.id}`, { method: 'PATCH', body: JSON.stringify({ fullName: f.fullName.trim(), ...rest, active: f.active }) })
      const members = many ? people.map(([employeeNo, fullName, entitlement]) => ({ employeeNo, fullName, entitlement: entitlement || null }))
        : [{ fullName: f.fullName.trim(), relationship: f.relationship, ...rest, ...(f.relationship === 'SELF' ? { employeeNo: f.employeeNo.trim() } : { employeeId: f.employeeId, employeeNo: staff.find((x) => x.id === f.employeeId)?.employeeNo }) }]
      return api(`/companies/${c.id}/members`, { method: 'POST', body: JSON.stringify({ members }) })
    }, onSuccess: () => { refresh(); onClose() },
  })
  const ok = many ? people.length > 0 && badLine < 0 : f.fullName.trim().length > 1 && (m || (f.relationship === 'SELF' ? f.employeeNo.trim() : f.employeeId))
  return (
    <Modal title={m ? m.fullName : 'Add people'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        {!m && <Tabs value={many ? 'many' : 'one'} onChange={(v) => setMany(v === 'many')} tabs={[{ key: 'one', label: 'One person' }, { key: 'many', label: 'Paste a list' }]} />}
        {many ? <Field label="Employee number, name, grade"><textarea className={inputCls} rows={8} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'One employee on each line, copied from a sheet.\nE101, Full name, Grade'} /><span className="mt-1 block text-xs font-normal text-muted">{badLine >= 0 ? `Line ${badLine + 1} needs an employee number and a name.` : `${people.length} ${people.length === 1 ? 'person' : 'people'}. Add dependants one at a time.`}</span></Field> : (
          <>
            {!m && <Field label="This person is"><Select ariaLabel="This person is" value={f.relationship} onChange={(relationship) => setF({ ...f, relationship })} options={RELATION.filter((r) => r.value === 'SELF' || (c.coversDependants && c.counts.employees > 0)).map((r) => ({ value: r.value, label: r.value === 'SELF' ? 'The employee' : `${r.label} of an employee` }))} /></Field>}
            {!m && f.relationship !== 'SELF' && c.counts.employees > 50 && <Field label="Find the employee"><input className={inputCls} placeholder="Name or employee number" value={who} onChange={(e) => setWho(e.target.value)} /></Field>}
            {!m && f.relationship !== 'SELF' && <Field label="Employee"><Select ariaLabel="Employee" value={f.employeeId} onChange={(employeeId) => { setF({ ...f, employeeId }); setPicked(staff.find((x) => x.id === employeeId) ?? null) }} placeholder="Choose the employee" options={staff.map((x) => ({ value: x.id, label: x.fullName, hint: x.employeeNo }))} /></Field>}
            <Field label="Full name"><input className={inputCls} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>
            {!m && f.relationship === 'SELF' && <Field label="Employee number"><input className={inputCls} value={f.employeeNo} onChange={(e) => setF({ ...f, employeeNo: e.target.value })} /></Field>}
            <div className="grid gap-3 sm:grid-cols-2"><Field label="Company pays (%)"><input className={inputCls} inputMode="numeric" placeholder={`${c.companyPercent}, as agreed`} value={f.percent} onChange={(e) => { const v = e.target.value.replace(/\D/g, ''); if (Number(v) <= 100) setF({ ...f, percent: v }) }} /></Field><Field label="Covered until"><input type="date" className={inputCls} value={f.validUntil} onChange={(e) => setF({ ...f, validUntil: e.target.value })} /></Field></div>
            <Field label="Entitlement"><input className={inputCls} placeholder="Such as grade, or room type" value={f.entitlement} onChange={(e) => setF({ ...f, entitlement: e.target.value })} /></Field>
            {m && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />Still covered by {c.name}</label>}
          </>
        )}
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={!ok || save.isPending}>{save.isPending ? 'Saving…' : m ? 'Save' : many ? `Add ${people.length || ''} people` : 'Add'}</Button>
      </form>
    </Modal>
  )
}

function StatementModal({ c, onClose }: { c: Detail; onClose: () => void }) {
  const refresh = useRefresh(c.id)
  const now = isoDay(), first = new Date(Date.UTC(Number(now.slice(0, 4)), Number(now.slice(5, 7)) - 1, 1))
  const [from, setFrom] = useState(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() - 1, 1)).toISOString().slice(0, 10))
  const [to, setTo] = useState(new Date(first.getTime() - 86_400_000).toISOString().slice(0, 10))
  // Counted by the server over every open bill, the same way the statement itself picks them.
  const preview = useQuery({ queryKey: ['company', c.id, 'preview', from, to], queryFn: () => api<{ bills: number; duePaise: number }>(`/companies/${c.id}/statement-preview?from=${from}&to=${to}`), enabled: !!from && !!to && from <= to })
  const ready = preview.data?.bills ?? 0
  const save = useMoney({ scope: `statement:${c.id}`, label: `Statement for ${c.name}`, path: `/companies/${c.id}/statements`, body: () => ({ from, to }), onSuccess: () => { refresh(); onClose() } })
  return (
    <Modal title="Make a statement" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.send() }}>
        <Hold m={save} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Bills from"><input type="date" className={inputCls} value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="To"><input type="date" className={inputCls} value={to} max={now} onChange={(e) => setTo(e.target.value)} /></Field></div>
        <p className="rounded-xl bg-surface p-3 text-sm ring-1 ring-line">{preview.isLoading ? 'Counting…' : ready ? <><b>{ready} bill{ready > 1 ? 's' : ''}</b>, {rupees(preview.data!.duePaise)}. {c.name} will have {c.creditDays} days to pay.</> : 'No bill in these dates is waiting to go on a statement.'}</p>
        <p className="text-xs text-muted">Bills already on another statement are left out, so nothing is asked for twice.</p>
        <Button type="submit" className="w-full" disabled={!from || !to || !ready}>{save.isPending ? 'Making…' : 'Make statement'}</Button>
        </Hold>
        <Problem error={preview.error} />
        <MoneyNotice m={save} />
      </form>
    </Modal>
  )
}

function ReceiptModal({ c, onClose }: { c: Detail; onClose: () => void }) {
  const refresh = useRefresh(c.id)
  const [f, setF] = useState({ method: 'BANK_TRANSFER', reference: '', receivedOn: isoDay(), amount: '', tds: '', statementId: '', note: '' })
  const open = useQuery({ queryKey: ['company', c.id, 'open-statements'], queryFn: () => api<{ rows: Statement[] }>(`/companies/${c.id}/statements?open=true&page=1&pageSize=100`) })
  const total = toPaise(f.amount) + toPaise(f.tds), st = open.data?.rows ?? [], due = f.statementId ? st.find((s) => s.id === f.statementId)?.duePaise ?? 0 : c.ageing.totalPaise
  const save = useMoney({ scope: `company-receipt:${c.id}`, label: `${rupees(total)} from ${c.name}`, path: `/companies/${c.id}/receipts`, body: () => ({ method: f.method, reference: f.reference.trim(), receivedOn: f.receivedOn, amountPaise: toPaise(f.amount), tdsPaise: toPaise(f.tds), note: f.note.trim() || undefined, statementId: f.statementId || undefined }), onSuccess: () => { refresh(); onClose() } })
  return (
    <Modal title={`Money received from ${c.name}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.send() }}>
        <Hold m={save} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Amount received (₹)"><MoneyInput autoFocus value={f.amount} onChange={(amount) => setF({ ...f, amount })} /></Field><Field label="Tax deducted, TDS (₹)"><MoneyInput value={f.tds} onChange={(tds) => setF({ ...f, tds })} placeholder="0" /></Field>
          <Field label="Paid by"><Select ariaLabel="Paid by" value={f.method} onChange={(method) => setF({ ...f, method })} options={METHODS} /></Field><Field label="Date received"><input type="date" className={inputCls} max={isoDay()} value={f.receivedOn} onChange={(e) => setF({ ...f, receivedOn: e.target.value })} /></Field>
        </div>
        <Field label="UTR or cheque number"><input className={inputCls} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        <Field label="For"><Select ariaLabel="For" value={f.statementId} onChange={(statementId) => setF({ ...f, statementId })} options={[{ value: '', label: 'Oldest bills first' }, ...st.map((s) => ({ value: s.id, label: s.statementNo, hint: `${rupees(s.duePaise)} due` }))]} /></Field>
        {total > due && <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">Only {rupees(due)} is open. The other {rupees(total - due)} will wait here until there is a bill to match it to.</p>}
        <Button type="submit" className="w-full" disabled={total <= 0 || f.reference.trim().length < 3 || !f.receivedOn}>{save.isPending ? 'Saving…' : `Record ${rupees(total)}`}</Button>
        </Hold>
        <MoneyNotice m={save} />
      </form>
    </Modal>
  )
}

function ShortModal({ c, charge, onClose }: { c: Detail; charge: Charge; onClose: () => void }) {
  const refresh = useRefresh(c.id)
  const { can } = useAuth()
  const whole = !charge.statement && !charge.receivedPaise && !charge.writtenOffPaise
  const [how, setHow] = useState<'CANCEL' | 'PATIENT' | 'WRITE_OFF'>(whole ? 'CANCEL' : 'PATIENT')
  const [amount, setAmount] = useState('')
  const paise = how === 'CANCEL' ? charge.duePaise : amount ? toPaise(amount) : charge.duePaise
  const save = useMoney<unknown, string>({ scope: `company-part:${charge.id}`, label: `${rupees(paise)} that ${c.name} does not pay`, path: `/companies/charges/${charge.id}/${how === 'CANCEL' ? 'cancel' : 'short'}`, body: (reason) => (how === 'CANCEL' ? { reason } : { bearer: how, amountPaise: paise, reason }), onSuccess: () => { refresh(); onClose() } })
  const opts = [...(whole ? [['CANCEL', 'Take the whole bill off the company', 'The patient owes it instead.'] as const] : []), ['PATIENT', 'The patient pays a part', 'It goes back on their bill.'] as const, ...(can('insurance:writeoff') ? [['WRITE_OFF', 'Write it off', 'The hospital loses it. This cannot be undone.'] as const] : [])]
  const bad = paise <= 0 || paise > charge.duePaise
  return (
    <MoneyModal m={save} title={`${charge.patient.fullName}, ${charge.invoice.invoiceNo}`} action={how === 'WRITE_OFF' ? `Write off ${rupees(paise)}` : `Move ${rupees(paise)} to the patient`} ready={!bad} onSend={save.send} onClose={onClose}>
      <p className="text-muted">{c.name} still owes {rupees(charge.duePaise)} on this bill.</p>
      <div role="radiogroup" aria-label="What to do" className="space-y-2">{opts.map(([k, l, h]) => <button key={k} type="button" role="radio" aria-checked={how === k} onClick={() => setHow(k)} className={clsx('block w-full rounded-xl p-3 text-left text-sm outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200', how === k ? 'bg-brand-50 ring-brand-500' : 'ring-line hover:bg-surface')}><span className="block font-semibold">{l}</span><span className="block text-xs text-muted">{h}</span></button>)}</div>
      {how !== 'CANCEL' && <Field label="Amount (₹)"><MoneyInput value={amount} onChange={setAmount} placeholder={String(charge.duePaise / 100)} />{bad && <span role="alert" className="mt-1 block text-xs font-normal text-red-600">Enter up to {rupees(charge.duePaise)}.</span>}</Field>}
    </MoneyModal>
  )
}

type Tab = 'bills' | 'statements' | 'receipts' | 'people' | 'prices'
const head = (cols: string[], right: number): Column[] => cols.map((label, i) => (label ? { label, right: i >= right } : { label, sr: 'Actions' }))

export default function CompanyPage() {
  const { id = '' } = useParams()
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const refresh = useRefresh(id)
  const [modal, setModal] = useState<'terms' | 'rates' | 'member' | 'statement' | 'receipt' | null>(null)
  const [member, setMember] = useState<Member | null>(null)
  const [short, setShort] = useState<Charge | null>(null)
  const [drop, setDrop] = useState<Statement | null>(null)
  const [bill, setBill] = useState<string | null>(null)
  const [find, setFind] = useState('')
  const q = useQuery({ queryKey: ['company', id, 'brief'], queryFn: () => api<Detail>(`/companies/${id}?brief=true`) })
  const asked = useDebounced(find.trim())
  const shown = (['bills', 'statements', 'receipts', 'people', 'prices'] as const).find((t) => t === params.get('tab')) ?? 'bills'
  const charges = usePaged<Charge>(['company', id], `/companies/${id}/charges`, {}, { enabled: shown === 'bills' })
  const statements = usePaged<Statement>(['company', id], `/companies/${id}/statements`, {}, { enabled: shown === 'statements' })
  const receipts = usePaged<Receipt>(['company', id], `/companies/${id}/receipts`, {}, { enabled: shown === 'receipts' })
  const people = usePaged<Member>(['company', id], `/companies/${id}/members`, { q: asked }, { enabled: shown === 'people' })
  const cancel = useMutation({ mutationFn: (reason: string) => api(`/companies/statements/${drop!.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }), onSuccess: refresh })
  const match = useMutation({ mutationFn: (rid: string) => api(`/companies/receipts/${rid}/match`, { method: 'POST' }), onSuccess: refresh })
  const file = useMutation({ mutationFn: (s: { id: string; no: string; csv: boolean }) => (s.csv ? downloadFile(`/companies/statements/${s.id}/csv`, `${s.no}.csv`) : openFile(`/companies/statements/${s.id}/pdf`)) })
  const back = <Link to="/insurance?tab=companies" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft size={15} /> All companies</Link>
  if (q.isLoading) return <div className="space-y-4">{back}<Loading /></div>
  if (q.error || !q.data) return <div className="space-y-4">{back}<LoadError what="This company" error={q.error ?? new Error('')} retry={() => void q.refetch()} /></div>
  const c = q.data, write = can('insurance:write'), manage = can('insurance:manage')
  const tab = shown, late = c.ageing.d30 + c.ageing.d60 + c.ageing.older, loose = c.loosePaise
  /** The list of the tab on screen, while it is being read or has failed. */
  const wait = (l: { rows?: unknown[]; error: Error | null; refetch: () => unknown }) => (l.rows ? null : l.error ? <LoadError what="This list" error={l.error} retry={() => void l.refetch()} /> : <Loading />)
  return (
    <div className="space-y-5 pb-6">
      <PageHeader back={<Link to="/insurance?tab=companies" className="inline-flex items-center gap-1.5 hover:text-ink"><ArrowLeft size={15} /> Companies</Link>} title={<>{c.name} <Pill className={CONTRACT[c.state].cls}>{CONTRACT[c.state].label}</Pill></>}
        sub={<><span className="block">{[c.contractFrom || c.contractTo ? `${c.contractFrom ? fmtDay(c.contractFrom) : 'Any day'} to ${c.contractTo ? fmtDay(c.contractTo) : 'no end date'}` : 'No contract dates', `pays ${c.companyPercent}% within ${c.creditDays} days`, c.needsLetter ? 'needs a letter for each visit' : '', c.coversDependants ? '' : 'employees only', c.gstin ? `GSTIN ${c.gstin}` : ''].filter(Boolean).join(' · ')}</span>
          {(c.contactName || c.contactPhone || c.contactEmail) && <span className="block">{[c.contactName, c.contactPhone, c.contactEmail].filter(Boolean).join(' · ')}</span>}{c.note && <span className="mt-1 block text-ink">{c.note}</span>}</>}>
        {manage && <Button variant="ghost" onClick={() => setModal('terms')}>Edit terms</Button>}
        {write && <Button variant="ghost" onClick={() => setModal('statement')}>Make a statement</Button>}
        {write && <Button onClick={() => setModal('receipt')}>Money received</Button>}
      </PageHeader>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Kpi label="Owes you" value={rupees(c.ageing.totalPaise)} sub={c.creditLimitPaise === null ? 'no credit limit' : `limit ${rupees(c.creditLimitPaise)}`} />
        <Kpi label="Not on a statement" value={rupees(c.ageing.unbilledPaise)} sub="to send to them" />
        <Kpi label="Past the due date" value={rupees(late)} tone={late ? 'alert' : 'plain'} sub={c.ageing.older ? `${rupees(c.ageing.older)} over 60 days` : undefined} />
        <Kpi label="Received, not matched" value={rupees(loose)} tone={loose ? 'warn' : 'plain'} />
      </div>
      {c.creditLimitPaise !== null && c.owedPaise > c.creditLimitPaise && <p className="rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">Across all branches {c.name} owes {rupees(c.owedPaise)}, above the limit of {rupees(c.creditLimitPaise)}. New bills need a reason from someone who manages company accounts.</p>}
      <Tabs<Tab> value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} tabs={[{ key: 'bills', label: 'Open bills', count: c.counts.bills }, { key: 'statements', label: 'Statements', count: c.counts.statements }, { key: 'receipts', label: 'Money received', count: c.counts.receipts }, { key: 'people', label: 'Employees and dependants', count: c.counts.people }, { key: 'prices', label: 'Agreed prices', count: c.rates.length }]} />
      <Problem error={match.error ?? file.error} />

      {tab === 'bills' && (wait(charges) ?? (!charges.total ? <Empty>No open bills. A bill comes here when someone chooses this company on it.</Empty> : <Table label="Open bills" minWidth={680} head={head(['Bill', 'Patient', 'Statement', 'Company share', 'Received', 'Still due', ''], 3)}>{charges.rows!.map((x) => (
        <tr key={x.id}><td className="whitespace-nowrap">{can('billing:read') ? <button className="font-semibold text-brand-700 hover:underline" onClick={() => setBill(x.invoice.id)}>{x.invoice.invoiceNo}</button> : <span className="font-semibold">{x.invoice.invoiceNo}</span>}<p className="text-xs text-muted">{fmtDate(x.invoice.createdAt)}</p></td><td className="min-w-32"><Link className="hover:underline" to={`/patients/${x.patient.id}`}>{x.patient.fullName}</Link><p className="text-xs text-muted">{[x.employeeNo, x.letterNo && `letter ${x.letterNo}`].filter(Boolean).join(' · ')}{x.overLimit && <span title={x.overrideReason ?? ''} className="text-amber-800"> · over the credit limit</span>}</p></td><td className="whitespace-nowrap">{x.statement?.statementNo ?? <span className="text-muted">Not sent</span>}</td><td className={numCls}>{rupees(x.sharePaise)}</td><td className={numCls}>{x.receivedPaise ? rupees(x.receivedPaise) : '-'}</td><td className={`${numCls} font-semibold`}>{rupees(x.duePaise)}</td><td className="text-right">{write && <Button size="sm" variant="ghost" onClick={() => setShort(x)}>Not paying</Button>}</td></tr>
      ))}</Table>))}
      {tab === 'bills' && charges.pager}

      {tab === 'statements' && (wait(statements) ?? (!statements.total ? <Empty>No statement yet. Make one to ask {c.name} for a month's bills together.</Empty> : <Table label="Statements" minWidth={740} head={head(['Statement', 'Bills', 'Pay by', 'Total', 'Still due', ''], 3)}>{statements.rows!.map((s) => (
        <tr key={s.id} className={s.status === 'CANCELLED' ? 'text-muted' : undefined}><td><span className="font-semibold">{s.statementNo}</span><p className="text-xs text-muted">{fmtDay(s.fromDate)} to {fmtDay(s.toDate)}</p></td><td>{s.status === 'CANCELLED' ? <Pill className="bg-stone-200 text-stone-700">Cancelled</Pill> : s.bills}{s.cancelReason && <p className="text-xs">{s.cancelReason}</p>}</td><td className={clsx( s.overdue && s.duePaise > 0 && 'font-semibold text-red-700')}>{s.status === 'CANCELLED' ? '-' : `${fmtDay(s.dueOn)}${s.overdue && s.duePaise > 0 ? ', late' : ''}`}</td><td className={numCls}>{rupees(s.totalPaise)}</td><td className={`${numCls} font-semibold`}>{s.status === 'CANCELLED' ? '-' : s.duePaise ? rupees(s.duePaise) : 'Paid'}</td>
          <td><div className="flex justify-end gap-1.5"><Button size="sm" variant="ghost" aria-label={`Open ${s.statementNo}`} disabled={file.isPending} onClick={() => file.mutate({ id: s.id, no: s.statementNo, csv: false })}><FileDown size={14} /> PDF</Button><Button size="sm" variant="ghost" aria-label={`Download ${s.statementNo} as CSV`} disabled={file.isPending} onClick={() => file.mutate({ id: s.id, no: s.statementNo, csv: true })}><Download size={14} /> CSV</Button>{manage && s.status === 'ISSUED' && s.duePaise === s.totalPaise && <Button size="sm" variant="ghost" className="!text-red-700" onClick={() => setDrop(s)}>Cancel</Button>}</div></td></tr>
      ))}</Table>))}
      {tab === 'statements' && statements.pager}

      {tab === 'receipts' && (wait(receipts) ?? (!receipts.total ? <Empty>No money recorded from {c.name} yet.</Empty> : <Table label="Money received" minWidth={700} head={head(['Reference', 'Date', 'Received', 'Tax deducted', 'Not matched', ''], 2)}>{receipts.rows!.map((r) => (
        <tr key={r.id}><td className="font-medium">{r.reference}<p className="text-xs font-normal text-muted">{[METHODS.find((m) => m.value === r.method)?.label, r.chequeStatus === 'PENDING' ? 'not cleared yet' : r.chequeStatus === 'BOUNCED' ? 'came back unpaid' : '', r.note].filter(Boolean).join(' · ')}</p></td><td>{fmtDay(r.receivedOn)}</td><td className={numCls}>{rupees(r.amountPaise)}</td><td className={numCls}>{r.tdsPaise ? rupees(r.tdsPaise) : '-'}</td><td className={clsx(numCls, r.unmatchedPaise + r.unmatchedTdsPaise > 0 && 'font-semibold text-amber-800')}>{r.unmatchedPaise + r.unmatchedTdsPaise ? rupees(r.unmatchedPaise + r.unmatchedTdsPaise) : '-'}</td><td className="text-right">{write && r.unmatchedPaise + r.unmatchedTdsPaise > 0 && c.ageing.totalPaise > 0 && <Button size="sm" variant="ghost" disabled={match.isPending} onClick={() => match.mutate(r.id)}>Match to open bills</Button>}</td></tr>
      ))}</Table>))}
      {tab === 'receipts' && receipts.pager}

      {tab === 'people' && (
        <div className="space-y-3">
          {c.counts.people > 0 && <div className="flex gap-2"><SearchBox label="Find a person" placeholder="Name or employee number" value={find} onChange={setFind} className="w-72 max-sm:w-full" />{write && <Button className="ml-auto" onClick={() => setModal('member')}><Plus size={15} /> Add people</Button>}</div>}
          {!c.counts.people ? <Empty action={write ? <Button onClick={() => setModal('member')}><Plus size={15} /> Add people</Button> : undefined}>Add the people {c.name} pays for. Only they can be billed to the company.</Empty> : wait(people) ?? (!people.total ? <Empty>Nobody matches "{find}".</Empty> : <Table label="Employees and dependants" minWidth={760} head={head(['Name', 'Employee no.', 'Entitlement', 'Company pays', 'Patient record', ''], 5)}>{people.rows!.map((m) => (
            <tr key={m.id} className={m.active ? undefined : 'text-muted'}><td className={clsx( m.employeeId && 'pl-9')}><span className="font-medium">{m.fullName}</span>{m.employeeId && <span className="text-muted">, {relationLabel(m.relationship).toLowerCase()}</span>}{!m.active ? <Pill className="ml-2 bg-stone-200 text-stone-700">Not covered</Pill> : m.validUntil && <p className="text-xs text-muted">until {fmtDay(m.validUntil)}</p>}</td><td>{m.employeeNo}</td><td>{m.entitlement ?? '-'}</td><td>{m.companyPercent ?? c.companyPercent}%</td><td>{m.patient ? <Link className="text-brand-700 hover:underline" to={`/patients/${m.patient.id}`}>{m.patient.patientNo}</Link> : <span className="text-muted">On first bill</span>}</td><td className="text-right">{write && <Button size="sm" variant="ghost" aria-label={`Edit ${m.fullName}`} onClick={() => setMember(m)}>Edit</Button>}</td></tr>
          ))}</Table>)}
          {people.pager}
        </div>
      )}

      {tab === 'prices' && (
        <div className="space-y-3">
          {c.rates.length > 0 && manage && <div className="flex justify-end"><Button variant="ghost" onClick={() => setModal('rates')}>Change prices</Button></div>}
          {!c.rates.length ? <Empty action={manage ? <Button onClick={() => setModal('rates')}><Plus size={15} /> Add prices</Button> : undefined}>No special prices. {c.name} is billed at your usual price list.</Empty> : <Table label="Agreed prices" minWidth={560} head={head(['Item', 'Usual price', 'Agreed'], 1)}>{c.rates.map((r) => <tr key={r.id}><td className="font-medium">{r.feeItem?.name ?? KINDS[r.lineKind ?? ''] ?? r.lineKind}</td><td className={`${numCls} text-muted`}>{r.feeItem ? rupees(r.feeItem.pricePaise) : '-'}</td><td className={`${numCls} font-semibold`}>{r.fixedPaise !== null ? rupees(r.fixedPaise) : `${r.discountPercent}% less${r.feeItem ? `, ${rupees(Math.round((r.feeItem.pricePaise * (100 - (r.discountPercent ?? 0))) / 100))}` : ''}`}</td></tr>)}</Table>}
        </div>
      )}
      {modal === 'terms' && <CompanyModal company={c} onClose={() => setModal(null)} />}
      {modal === 'rates' && <RatesModal c={c} onClose={() => setModal(null)} />}
      {(modal === 'member' || member) && <MemberModal c={c} member={member ?? undefined} onClose={() => { setModal(null); setMember(null) }} />}
      {modal === 'statement' && <StatementModal c={c} onClose={() => setModal(null)} />}
      {modal === 'receipt' && <ReceiptModal c={c} onClose={() => setModal(null)} />}
      {short && <ShortModal c={c} charge={short} onClose={() => setShort(null)} />}
      {bill && <InvoiceModal invoiceId={bill} onClose={() => { setBill(null); refresh() }} />}
      {drop && <ConfirmModal title={`Cancel ${drop.statementNo}?`} action="Cancel statement" danger reason="Reason (kept on the record)" onConfirm={(r) => cancel.mutateAsync(r)} onClose={() => setDrop(null)}><p>Its bills can then go on another statement. The number is not used again.</p></ConfirmModal>}
    </div>
  )
}
