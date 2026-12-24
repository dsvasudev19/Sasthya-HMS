import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth'
import PatientSearch from '../../components/PatientSearch'
import { CheckModal, PolicyFacts, PolicyModal } from '../../components/Policies'
import Select from '../../components/Select'
import { FormError, MoneyInput, Pill, toPaise } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { CHECK_RESULT, fmtDay, isoDay, POLICY_STATE, type ClaimRow, type Policy } from '../../lib/payers'
import type { PatientRow } from '../../lib/types'

interface Inv { id: string; invoiceNo: string; totalPaise: number; status: string; createdAt: string }
interface Adm { id: string; admissionNo: string; status: string; admittedAt: string; reason: string }

export default function NewClaim({ onClose, initialPatient = null, admissionId: startAdmission = '' }: { onClose: () => void; initialPatient?: PatientRow | null; admissionId?: string }) {
  const qc = useQueryClient()
  const go = useNavigate()
  const { can } = useAuth()
  const [patient, setPatient] = useState<PatientRow | null>(initialPatient)
  const [f, setF] = useState({ kind: 'CASHLESS', policyId: '', admissionId: startAdmission, invoiceId: '', amount: '', diagnosis: '', packageCode: '', date: '', reason: '' })
  const [modal, setModal] = useState<'policy' | 'check' | null>(null)
  const policies = useQuery({ queryKey: ['policies', patient?.id], queryFn: () => api<Policy[]>(`/patients/${patient!.id}/policies`), enabled: !!patient })
  const invoices = useQuery({ queryKey: ['claim-invoices', patient?.id], queryFn: () => api<Inv[]>(`/invoices?patientId=${patient!.id}`), enabled: !!patient && can('billing:read') })
  const stays = useQuery({ queryKey: ['claim-stays', patient?.id], queryFn: async () => (await Promise.all(['ADMITTED', 'DISCHARGED'].map((s) => api<Adm[]>(`/ipd/admissions?status=${s}&patientId=${patient!.id}`)))).flat(), enabled: !!patient && can('ipd:read') })
  const policy = policies.data?.find((p) => p.id === f.policyId)
  const create = useMutation({
    mutationFn: () => api<ClaimRow>('/insurance/claims', { method: 'POST', body: JSON.stringify({ patientId: patient!.id, payerId: policy!.payer.id, policyId: policy!.id, kind: f.kind, admissionId: f.admissionId || undefined, invoiceId: f.invoiceId || undefined, serviceDate: f.date || undefined, diagnosis: f.diagnosis.trim() || undefined, packageCode: f.packageCode.trim() || undefined, preauthRequestedPaise: f.kind === 'CASHLESS' ? toPaise(f.amount) : 0, overrideReason: f.reason.trim() || undefined }) }),
    onSuccess: (c) => { for (const k of ['claims', 'ins-summary', 'policies']) void qc.invalidateQueries({ queryKey: [k] }); onClose(); go(`/insurance/claims/${c.id}`) },
  })
  const err = create.error
  const needsReason = err instanceof ApiError && !!err.body?.reasonNeeded
  const ok = patient && policy && (f.kind === 'REIMBURSEMENT' || toPaise(f.amount) > 0) && (!needsReason || f.reason.trim().length >= 5)
  const last = policy?.checks[0]
  return (
    <>
      <Modal title="New claim" onClose={onClose} size="lg">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate() }}>
          <Field label="Patient"><PatientSearch value={patient} onChange={(p) => { setPatient(p); setF({ ...f, policyId: '', admissionId: '', invoiceId: '' }) }} autoFocus={!initialPatient} /></Field>
          {patient && (
            <div className="space-y-3">
              <div className="flex items-end gap-2"><div className="min-w-0 flex-1"><Field label="Policy"><Select ariaLabel="Policy" value={f.policyId} onChange={(policyId) => { create.reset(); setF({ ...f, policyId, reason: '' }) }} placeholder={policies.isLoading ? 'Loading…' : policies.data?.length ? 'Choose a policy' : 'No policy on file yet'} options={(policies.data ?? []).map((p) => ({ value: p.id, label: `${p.payer.name} · ${p.policyNo}`, hint: POLICY_STATE[p.state].label }))} /></Field></div><Button type="button" variant="ghost" onClick={() => setModal('policy')}><Plus size={15} /> Add policy</Button></div>
              <FormError error={policies.error} />
              {policy && (
                <div className="space-y-3 rounded-2xl bg-surface p-4 ring-1 ring-line">
                  <Pill className={POLICY_STATE[policy.state].cls}>{POLICY_STATE[policy.state].label}</Pill>
                  <PolicyFacts p={policy} />
                  <div className="flex flex-wrap items-center gap-2 text-sm">{last ? <><Pill className={CHECK_RESULT[last.result].cls}>{CHECK_RESULT[last.result].label}</Pill><span className="mr-auto text-muted">checked {fmtDay(last.checkedOn)}</span></> : <span className="mr-auto text-amber-800">Nobody has checked eligibility with {policy.payer.name} yet.</span>}<Button type="button" variant="ghost" onClick={() => setModal('check')}>Record a check</Button></div>
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Type"><Select ariaLabel="Type" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={[{ value: 'CASHLESS', label: 'Cashless', hint: 'Pre-authorisation first, insurer pays you' }, { value: 'REIMBURSEMENT', label: 'Reimbursement', hint: 'Patient pays you, insurer pays the patient' }]} /></Field>
                <Field label="Admission"><Select ariaLabel="Admission" value={f.admissionId} onChange={(admissionId) => setF({ ...f, admissionId })} placeholder="Not admitted yet" options={[{ value: '', label: 'Not admitted yet' }, ...(stays.data ?? []).map((a) => ({ value: a.id, label: `${a.admissionNo} · ${fmtDate(a.admittedAt)}`, hint: a.reason }))]} /></Field>
                {f.kind === 'CASHLESS' ? <Field label="Amount to pre-authorise (₹)"><MoneyInput value={f.amount} onChange={(amount) => setF({ ...f, amount })} /></Field>
                  : <Field label="Bill"><Select ariaLabel="Bill" value={f.invoiceId} onChange={(invoiceId) => setF({ ...f, invoiceId })} placeholder="Add it later" options={[{ value: '', label: 'Add it later' }, ...(invoices.data ?? []).filter((i) => i.status !== 'VOID').map((i) => ({ value: i.id, label: `${i.invoiceNo} · ${rupees(i.totalPaise)}`, hint: fmtDate(i.createdAt) }))]} /></Field>}
                {!f.admissionId && <Field label="Date of treatment"><input type="date" className={inputCls} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} aria-describedby="day-help" /><span id="day-help" className="mt-1 block text-xs font-normal text-muted">The policy must be running on this day. Empty means {f.invoiceId ? 'the day of the bill' : `today, ${fmtDay(isoDay())}`}.</span></Field>}
                <Field label="Diagnosis"><input className={inputCls} value={f.diagnosis} onChange={(e) => setF({ ...f, diagnosis: e.target.value })} /></Field>
                {policy?.payer.kind === 'GOVERNMENT' && <Field label="Scheme package code"><input className={inputCls} value={f.packageCode} onChange={(e) => setF({ ...f, packageCode: e.target.value })} /><span className="mt-1 block text-xs font-normal text-muted">For your record. The scheme's own site is not connected.</span></Field>}
              </div>
            </div>
          )}
          <FormError error={err} />
          {needsReason && <Field label="Why you are going ahead"><textarea className={inputCls} rows={2} autoFocus value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>}
          <Button type="submit" className="w-full" disabled={!ok || create.isPending}>{create.isPending ? 'Opening…' : needsReason ? 'Open claim with this reason' : 'Open claim'}</Button>
        </form>
      </Modal>
      {modal === 'policy' && patient && <PolicyModal patientId={patient.id} onClose={() => setModal(null)} onSaved={(policyId) => setF({ ...f, policyId })} />}
      {modal === 'check' && patient && policy && <CheckModal policy={policy} patientId={patient.id} onClose={() => setModal(null)} />}
    </>
  )
}
