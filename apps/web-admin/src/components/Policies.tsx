import clsx from 'clsx'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileText, PhoneCall, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { rupees } from '../lib/format'
import { CHECK_METHOD, CHECK_RESULT, fmtDay, isoDay, POLICY_STATE, RELATION, relationLabel, STATUS_LABEL, STATUS_TONE, type ClaimRow, type Payer, type Policy } from '../lib/payers'
import DocumentViewer, { type DocRow } from './DocumentViewer'
import Select from './Select'
import { Empty, Problem, Loading, LoadError, MoneyInput, Pill, toPaise } from './States'
import { Button, Field, inputCls, Modal } from './ui'

const rs = (p: number | null | undefined) => (p === null || p === undefined ? '' : String(p / 100))
const orNull = (v: string) => (v.trim() ? v.trim() : null)

/** Adds a policy, or changes one (a renewal is a change of dates). */
export function PolicyModal({ patientId, policy, onClose, onSaved }: { patientId: string; policy?: Policy; onClose: () => void; onSaved?: (id: string) => void }) {
  const qc = useQueryClient()
  const payers = useQuery({ queryKey: ['payers'], queryFn: () => api<Payer[]>('/insurance/payers') })
  const docs = useQuery({ queryKey: ['patient-docs', patientId], queryFn: () => api<DocRow[]>(`/patients/${patientId}/documents`) })
  const [f, setF] = useState({
    payerId: policy?.payer.id ?? '', policyNo: policy?.policyNo ?? '', memberId: policy?.memberId ?? '', insurerName: policy?.insurerName ?? '', holderName: policy?.holderName ?? '', relationship: policy?.relationship ?? '', validFrom: policy?.validFrom?.slice(0, 10) ?? '', validUntil: policy?.validUntil?.slice(0, 10) ?? '',
    sum: rs(policy?.sumInsuredPaise), room: rs(policy?.roomRentLimitPaise), copay: policy?.copayPercent === null || policy === undefined ? '' : String(policy.copayPercent), deductible: rs(policy?.deductiblePaise), waitingNote: policy?.waitingNote ?? '', cardDocumentId: policy?.cardDocument?.id ?? '', floater: policy?.floater ?? false, active: policy?.active ?? true,
  })
  const [subs, setSubs] = useState((policy?.subLimits ?? []).map((s) => ({ label: s.label, amount: rs(s.amountPaise) })))
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const payer = payers.data?.find((p) => p.id === f.payerId)
  const badDates = !!f.validFrom && !!f.validUntil && f.validUntil < f.validFrom
  const save = useMutation({
    mutationFn: () => {
      const all = {
        memberId: orNull(f.memberId), insurerName: orNull(f.insurerName), holderName: orNull(f.holderName), relationship: f.relationship || null, validFrom: f.validFrom || null, validUntil: f.validUntil || null, sumInsuredPaise: f.sum ? toPaise(f.sum) : null,
        roomRentLimitPaise: f.room ? toPaise(f.room) : null, copayPercent: f.copay ? Number(f.copay) : null, deductiblePaise: f.deductible ? toPaise(f.deductible) : null, waitingNote: orNull(f.waitingNote), cardDocumentId: f.cardDocumentId || null,
      }
      const common = { policyNo: f.policyNo.trim(), floater: f.floater, subLimits: subs.filter((s) => s.label.trim().length > 1 && s.amount).map((s) => ({ label: s.label.trim(), amountPaise: toPaise(s.amount) })) }
      return policy
        ? api<{ id: string }>(`/insurance/policies/${policy.id}`, { method: 'PATCH', body: JSON.stringify({ ...common, ...all, active: f.active }) })
        : api<{ id: string }>(`/patients/${patientId}/policies`, { method: 'POST', body: JSON.stringify({ payerId: f.payerId, ...common, ...Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null)) }) })
    },
    onSuccess: (p) => { void qc.invalidateQueries({ queryKey: ['policies', patientId] }); onSaved?.(p.id); onClose() },
  })
  return (
    <Modal title={policy ? `Policy ${policy.policyNo}` : 'Add an insurance policy'} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Insurer or TPA">{policy ? <input className={inputCls} disabled value={policy.payer.name} /> : <Select ariaLabel="Insurer or TPA" value={f.payerId} onChange={(payerId) => set({ payerId })} placeholder={payers.isLoading ? 'Loading…' : 'Choose'} options={(payers.data ?? []).filter((p) => p.active && p.kind !== 'CORPORATE').map((p) => ({ value: p.id, label: p.name }))} />}</Field>
          <Field label="Policy number"><input className={inputCls} value={f.policyNo} onChange={(e) => set({ policyNo: e.target.value })} /></Field>
          {(payer?.kind === 'TPA' || policy?.payer.kind === 'TPA') && <Field label="Insurance company behind the TPA"><input className={inputCls} value={f.insurerName} onChange={(e) => set({ insurerName: e.target.value })} /></Field>}
          <Field label={payer?.kind === 'GOVERNMENT' ? 'Beneficiary ID' : 'Member or card ID'} hint={payer?.kind === 'GOVERNMENT' ? 'Kept sealed. Afterwards only the last four characters are shown.' : undefined}><input className={inputCls} value={f.memberId} onChange={(e) => set({ memberId: e.target.value })} /></Field>
          <Field label="Policy holder"><input className={inputCls} value={f.holderName} onChange={(e) => set({ holderName: e.target.value })} placeholder="If not the patient" /></Field>
          <Field label="Patient is the holder's"><Select ariaLabel="Relationship" value={f.relationship} onChange={(relationship) => set({ relationship })} placeholder="Choose" options={RELATION} /></Field>
          <Field label="Valid from"><input type="date" className={inputCls} value={f.validFrom} onChange={(e) => set({ validFrom: e.target.value })} /></Field>
          <Field label="Valid until"><input type="date" className={inputCls} value={f.validUntil} onChange={(e) => set({ validUntil: e.target.value })} /></Field>
          <Field label="Sum insured (₹)"><MoneyInput value={f.sum} onChange={(sum) => set({ sum })} /></Field>
          <Field label="Room rent limit a day (₹)"><MoneyInput value={f.room} onChange={(room) => set({ room })} /></Field>
          <Field label="Co-pay (%)"><input className={inputCls} inputMode="numeric" value={f.copay} onChange={(e) => { const v = e.target.value.replace(/\D/g, ''); if (Number(v) <= 100) set({ copay: v }) }} /></Field>
          <Field label="Deductible (₹)"><MoneyInput value={f.deductible} onChange={(deductible) => set({ deductible })} /></Field>
        </div>
        {badDates && <p className="text-sm text-red-600">The policy ends before it starts.</p>}
        {(!f.validFrom || !f.validUntil) && <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200">Without both dates, an expired policy cannot be caught.</p>}
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4" checked={f.floater} onChange={(e) => set({ floater: e.target.checked })} /><span>Family floater<span className="block text-xs text-muted">Everyone on this policy number shares one sum insured. Tick it on each family member's record.</span></span></label>
        <div className="space-y-2">
          <p className="text-sm font-medium">Limits on particular treatments</p>
          {subs.map((s, i) => <div key={i} className="flex gap-2"><input aria-label="Treatment" className={`${inputCls} flex-1`} placeholder="As printed on the policy" value={s.label} onChange={(e) => setSubs(subs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} /><MoneyInput label="Limit" className="!w-32" placeholder="₹" value={s.amount} onChange={(amount) => setSubs(subs.map((x, j) => (j === i ? { ...x, amount } : x)))} /><button type="button" aria-label="Remove this limit" className="rounded-lg px-2 text-muted hover:text-red-600 focus-visible:ring-2 focus-visible:ring-brand-300" onClick={() => setSubs(subs.filter((_, j) => j !== i))}><Trash2 size={16} /></button></div>)}
          <button type="button" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700" onClick={() => setSubs([...subs, { label: '', amount: '' }])}><Plus size={14} /> Add a limit</button>
        </div>
        <Field label="Waiting period or other conditions"><textarea className={inputCls} rows={2} value={f.waitingNote} onChange={(e) => set({ waitingNote: e.target.value })} /></Field>
        <Field label="Scan of the card"><Select ariaLabel="Scan of the card" value={f.cardDocumentId} onChange={(cardDocumentId) => set({ cardDocumentId })} placeholder={docs.data?.length ? 'Choose from this patient’s documents' : 'No documents on this patient yet'} options={[{ value: '', label: 'None' }, ...(docs.data ?? []).map((d) => ({ value: d.id, label: d.title, hint: fmtDay(d.createdAt) }))]} /></Field>
        {policy && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.active} onChange={(e) => set({ active: e.target.checked })} />This policy is in use</label>}
        <Problem error={save.error ?? payers.error} />
        <Button type="submit" className="w-full" disabled={!f.payerId || f.policyNo.trim().length < 2 || badDates || save.isPending}>{save.isPending ? 'Saving…' : 'Save policy'}</Button>
      </form>
    </Modal>
  )
}

export function CheckModal({ policy, patientId, onClose }: { policy: Policy; patientId: string; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ method: 'PORTAL', reference: '', checkedOn: isoDay(), result: '', available: '', note: '' })
  const save = useMutation({ mutationFn: () => api(`/insurance/policies/${policy.id}/checks`, { method: 'POST', body: JSON.stringify({ method: f.method, reference: f.reference.trim() || undefined, checkedOn: f.checkedOn, result: f.result, availablePaise: f.available ? toPaise(f.available) : undefined, note: f.note.trim() || undefined }) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['policies', patientId] }); onClose() } })
  return (
    <Modal title="Record an eligibility check" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <p className="text-sm text-muted">Swasthya is not connected to {policy.payer.name}. Check with them, then write down what you were told.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="How you checked"><Select ariaLabel="How you checked" value={f.method} onChange={(method) => setF({ ...f, method })} options={[{ value: 'PORTAL', label: 'Their website' }, { value: 'PHONE', label: 'Phone' }, { value: 'EMAIL', label: 'Email' }, { value: 'LETTER', label: 'Letter' }]} /></Field>
          <Field label="Date"><input type="date" max={isoDay()} className={inputCls} value={f.checkedOn} onChange={(e) => setF({ ...f, checkedOn: e.target.value })} /></Field>
          <Field label="What they said"><Select ariaLabel="What they said" value={f.result} onChange={(result) => setF({ ...f, result })} placeholder="Choose" options={[{ value: 'ELIGIBLE', label: 'Eligible' }, { value: 'NOT_ELIGIBLE', label: 'Not eligible' }, { value: 'UNCLEAR', label: 'Not clear' }]} /></Field>
          <Field label="Reference or name"><input className={inputCls} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        </div>
        <Field label="Balance they gave (₹)"><MoneyInput value={f.available} onChange={(available) => setF({ ...f, available })} placeholder="Optional" /></Field>
        <Field label="Note"><input className={inputCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={!f.result || !f.checkedOn || save.isPending}>{save.isPending ? 'Saving…' : 'Save check'}</Button>
      </form>
    </Modal>
  )
}

export function PolicyFacts({ p, narrow }: { p: Policy; narrow?: boolean }) {
  const r = p.room
  const facts: [string, string][] = [['Member ID', p.memberId ?? ''], ['Insurer', p.insurerName ?? ''], ['Holder', [p.holderName, relationLabel(p.relationship)].filter(Boolean).join(', ')], ['Valid', p.validFrom || p.validUntil ? `${fmtDay(p.validFrom)} to ${fmtDay(p.validUntil)}` : ''], ['Room rent limit', p.roomRentLimitPaise ? `${rupees(p.roomRentLimitPaise)} a day` : ''], ['Co-pay', p.copayPercent ? `${p.copayPercent}%` : ''], ['Deductible', p.deductiblePaise ? rupees(p.deductiblePaise) : ''], ...p.subLimits.map((s): [string, string] => [s.label, `up to ${rupees(s.amountPaise)}`]), ['Conditions', p.waitingNote ?? '']]
  return (
    <div className="space-y-3 text-sm">
      {r && r.sumInsuredPaise !== null && (
        <div>
          <div className="flex justify-between gap-3"><span className="font-medium">{rupees(r.leftPaise ?? 0)} left of {rupees(r.sumInsuredPaise)}{p.floater ? ' (family)' : ''}</span></div>
          <div className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-surface ring-1 ring-line" role="img" aria-label={`${rupees(r.usedPaise)} approved, ${rupees(r.heldPaise)} asked for`}><span className="bg-brand-600" style={{ width: `${Math.min(100, (r.usedPaise / Math.max(1, r.sumInsuredPaise)) * 100)}%` }} /><span className="bg-amber-400" style={{ width: `${Math.min(100, (r.heldPaise / Math.max(1, r.sumInsuredPaise)) * 100)}%` }} /></div>
          <p className="mt-1 text-xs text-muted">{rupees(r.usedPaise)} approved or paid here · {rupees(r.heldPaise)} asked for. Claims at other hospitals are not known here.</p>
        </div>
      )}
      <dl className={clsx('grid gap-x-6 gap-y-1', !narrow && 'sm:grid-cols-2')}>{facts.filter(([, v]) => v).map(([k, v]) => <div key={k} className="flex gap-2"><dt className={clsx('shrink-0 text-muted', narrow && 'w-28')}>{k}</dt><dd className="font-medium">{v}</dd></div>)}</dl>
    </div>
  )
}

/** A patient's insurance on their own page: policies, what is left on each, who checked, and their claims. */
export default function Policies({ patientId }: { patientId: string }) {
  const { can, canStart } = useAuth()
  const [edit, setEdit] = useState<Policy | 'new' | null>(null)
  const [check, setCheck] = useState<Policy | null>(null)
  const [card, setCard] = useState<{ id: string; title: string } | null>(null)
  const q = useQuery({ queryKey: ['policies', patientId], queryFn: () => api<Policy[]>(`/patients/${patientId}/policies`) })
  const claims = useQuery({ queryKey: ['claims', 'patient', patientId], queryFn: () => api<ClaimRow[]>(`/insurance/claims?patientId=${patientId}`) })
  const write = can('insurance:write') && canStart('insurance')
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3"><h2 className="mr-auto text-sm font-semibold">Insurance policies</h2>{write && <Button variant="ghost" onClick={() => setEdit('new')}><Plus size={15} /> Add policy</Button>}</div>
      {q.isLoading ? <Loading /> : q.error ? <LoadError what="Policies" error={q.error} retry={() => void q.refetch()} /> : !q.data?.length ? <Empty>No insurance policy on this patient.</Empty> : (
        <ul className="grid gap-3 xl:grid-cols-2">{q.data.map((p) => {
          const last = p.checks[0]
          return (
            <li key={p.id} className="space-y-3 rounded-2xl p-4 ring-1 ring-line">
              <div className="flex flex-wrap items-center gap-2"><p className="mr-auto font-semibold">{p.payer.name}<span className="ml-2 font-normal text-muted">{p.policyNo}</span></p><Pill className={POLICY_STATE[p.state].cls}>{POLICY_STATE[p.state].label}</Pill></div>
              <PolicyFacts p={p} />
              <p className="text-sm">{last ? <><Pill className={CHECK_RESULT[last.result].cls}>{CHECK_RESULT[last.result].label}</Pill> <span className="text-muted">checked {CHECK_METHOD[last.method]} on {fmtDay(last.checkedOn)} by {last.by}{last.reference ? `, ref ${last.reference}` : ''}{last.note ? `. ${last.note}` : ''}</span></> : <span className="text-muted">Eligibility has not been checked.</span>}</p>
              <div className="flex flex-wrap gap-2">{can('insurance:write') && <><Button variant="ghost" onClick={() => setCheck(p)}><PhoneCall size={15} /> Record a check</Button><Button variant="ghost" onClick={() => setEdit(p)}>Edit or renew</Button></>}{p.cardDocument && can('documents:read') && <Button variant="ghost" onClick={() => setCard(p.cardDocument)}><FileText size={15} /> Card</Button>}</div>
            </li>
          )
        })}</ul>
      )}
      <h2 className="text-sm font-semibold">Claims</h2>
      {claims.isLoading ? <Loading /> : claims.error ? <LoadError what="Claims" error={claims.error} retry={() => void claims.refetch()} /> : !claims.data?.length ? <Empty>No claim has been raised for this patient.</Empty> : (
        <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{claims.data.map((c) => <li key={c.id}><Link to={`/insurance/claims/${c.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-100"><span className="font-semibold">{c.claimNo}</span><span className="mr-auto text-muted">{c.payer.name}</span><span>{rupees(c.claimedPaise || c.preauthRequestedPaise)}</span><Pill className={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Pill></Link></li>)}</ul>
      )}
      {edit && <PolicyModal patientId={patientId} policy={edit === 'new' ? undefined : edit} onClose={() => setEdit(null)} />}
      {check && <CheckModal policy={check} patientId={patientId} onClose={() => setCheck(null)} />}
      {card && <CardViewer patientId={patientId} doc={card} onClose={() => setCard(null)} />}
    </div>
  )
}

/** The viewer needs the file's type, which only the patient's document list has. */
function CardViewer({ patientId, doc, onClose }: { patientId: string; doc: { id: string; title: string }; onClose: () => void }) {
  const docs = useQuery({ queryKey: ['patient-docs', patientId], queryFn: () => api<DocRow[]>(`/patients/${patientId}/documents`) })
  const row = docs.data?.find((d) => d.id === doc.id)
  if (row) return <DocumentViewer doc={row} onClose={onClose} />
  return <Modal title={doc.title} onClose={onClose}>{docs.isLoading ? <Loading /> : <p className="text-sm text-red-600">This scan is no longer in the patient's documents.</p>}</Modal>
}
