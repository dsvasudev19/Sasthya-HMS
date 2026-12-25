import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, ApiError } from '../lib/api'
import { rupees } from '../lib/format'
import { useMoney } from '../lib/money'
import { useDebounced } from '../lib/paged'
import { CONTRACT, relationLabel, type Company } from '../lib/payers'
import { Hold, MoneyNotice } from './Money'
import Select from './Select'
import { LoadError, MoneyInput, toPaise } from './States'
import { Button, Field, inputCls, Modal } from './ui'

interface Member { id: string; employeeNo: string; fullName: string; relationship: string; companyPercent: number | null; active: boolean; patient: { id: string } | null }
export interface ShareForm { accountId: string; memberId: string; share: string; letterNo: string; reason: string }
export const NO_SHARE: ShareForm = { accountId: '', memberId: '', share: '', letterNo: '', reason: '' }

/** Companies this hospital gives credit to, with the employee this patient is already linked to. */
export const useCompanies = (patientId: string | undefined, enabled: boolean) =>
  useQuery({ queryKey: ['companies', 'for', patientId], queryFn: () => api<(Company & { member: Member | null })[]>(`/companies?patientId=${patientId}`), enabled: enabled && !!patientId })

/** Who the company pays for, how much of the bill, and on what letter. Used on a new bill and on one that already exists. */
export function useShare(patientId: string | undefined, totalPaise: number, enabled: boolean) {
  const [f, setF] = useState(NO_SHARE)
  const companies = useCompanies(patientId, enabled)
  const company = companies.data?.find((c) => c.id === f.accountId)
  // A company may cover thousands: the server finds them by name or number, among those this patient's bill can go on.
  const [find, setFind] = useState(''), [chosen, setChosen] = useState<Member | null>(null)
  const asked = useDebounced(find.trim())
  const detail = useQuery({ queryKey: ['company', f.accountId, 'covered', patientId, asked], queryFn: () => api<{ rows: Member[]; total: number }>(`/companies/${f.accountId}/members?for=${patientId}&page=1&pageSize=50&q=${encodeURIComponent(asked)}`), enabled: enabled && !!f.accountId && !!patientId, placeholderData: (d) => d })
  const rows = detail.data?.rows ?? []
  const kept = [chosen, company?.member].find((m) => m?.id === f.memberId)
  const members = kept && !rows.some((m) => m.id === kept.id) ? [kept, ...rows] : rows
  const member = members.find((m) => m.id === f.memberId)
  const percent = member?.companyPercent ?? company?.companyPercent ?? 100
  const sharePaise = f.share ? toPaise(f.share) : Math.round((totalPaise * percent) / 100)
  return {
    f, set: (p: Partial<ShareForm>) => { if (p.memberId !== undefined) setChosen(members.find((m) => m.id === p.memberId) ?? null); if (p.accountId !== undefined) setFind(''); setF((x) => ({ ...x, ...p })) }, companies, company, detail, members, member, percent, sharePaise, find, setFind,
    ready: !!company && !!member && sharePaise > 0 && sharePaise <= totalPaise && (!company.needsLetter || !!f.letterNo.trim()),
    body: { memberId: f.memberId, sharePaise, letterNo: f.letterNo.trim() || undefined, overrideReason: f.reason.trim() || undefined },
  }
}

export function ShareFields({ s, totalPaise, error }: { s: ReturnType<typeof useShare>; totalPaise: number; error: Error | null }) {
  const needsReason = error instanceof ApiError && !!error.body?.reasonNeeded
  const { f, company } = s
  if (s.companies.error) return <LoadError what="Companies" error={s.companies.error} retry={() => void s.companies.refetch()} />
  const open = (s.companies.data ?? []).filter((c) => c.state !== 'OFF')
  return (
    <div className="space-y-3 rounded-2xl bg-surface p-4 ring-1 ring-line">
      <Field label="Company"><Select ariaLabel="Company" value={f.accountId} onChange={(accountId) => { const c = open.find((x) => x.id === accountId); s.set({ accountId, memberId: c?.member?.id ?? '', share: '', reason: '' }) }} placeholder={s.companies.isLoading ? 'Loading…' : open.length ? 'Choose the company' : 'No company account yet'} options={open.map((c) => ({ value: c.id, label: c.name, hint: c.member ? `${c.member.fullName}, ${c.member.employeeNo}` : c.state === 'RUNNING' ? undefined : CONTRACT[c.state].label }))} /></Field>
      {company && (
        <>
          {((s.detail.data?.total ?? 0) > 50 || s.find) && <Field label="Find in their list"><input className={inputCls} placeholder="Name or employee number" value={s.find} onChange={(e) => s.setFind(e.target.value)} /></Field>}
          {s.detail.error ? <LoadError what="Its employees" error={s.detail.error} retry={() => void s.detail.refetch()} /> : <Field label="Employee or dependant"><Select ariaLabel="Employee or dependant" value={f.memberId} onChange={(memberId) => s.set({ memberId, share: '' })} placeholder={s.detail.isLoading ? 'Loading…' : s.members.length ? 'Choose from their list' : 'Nobody on their list yet'} options={s.members.map((m) => ({ value: m.id, label: m.relationship === 'SELF' ? m.fullName : `${m.fullName}, ${relationLabel(m.relationship).toLowerCase()}`, hint: m.employeeNo }))} /></Field>}
          <div className="grid gap-3 sm:grid-cols-2"><Field label="Company pays (₹)"><MoneyInput value={f.share} onChange={(share) => s.set({ share })} placeholder={`${s.sharePaise / 100} (${s.percent}%)`} /></Field><Field label={`Authorisation letter no.${company.needsLetter ? '' : ' (optional)'}`}><input className={inputCls} value={f.letterNo} onChange={(e) => s.set({ letterNo: e.target.value })} /></Field></div>
          {s.sharePaise > totalPaise ? <p role="alert" className="text-sm text-red-600">That is more than the {rupees(totalPaise)} on the bill.</p> : <p className="text-sm">{company.name} pays <b>{rupees(s.sharePaise)}</b>. The patient pays <b>{rupees(totalPaise - s.sharePaise)}</b>.</p>}
          {needsReason && <Field label="Why you are going ahead"><input className={inputCls} autoFocus value={f.reason} onChange={(e) => s.set({ reason: e.target.value })} /></Field>}
        </>
      )}
    </div>
  )
}

/** Puts what is still open on an existing bill, such as an inpatient bill, on a company's account. */
export function CompanyBillModal({ invoiceId, patientId, openPaise, onClose }: { invoiceId: string; patientId: string; openPaise: number; onClose: () => void }) {
  const qc = useQueryClient()
  const s = useShare(patientId, openPaise, true)
  const save = useMoney({ scope: `company-part:${invoiceId}`, label: 'Billing a company', path: `/invoices/${invoiceId}/company`, body: () => ({ accountId: s.f.accountId, ...s.body }), onSuccess: () => { for (const k of ['invoice', 'invoices', 'companies', 'company', 'patient']) void qc.invalidateQueries({ queryKey: [k] }); onClose() } })
  return (
    <Modal title="Bill to a company" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.send() }}>
        <Hold m={save} className="space-y-4">
        <p className="text-sm text-muted">{rupees(openPaise)} is open on this bill. The prices on it stay as they are.</p>
        <ShareFields s={s} totalPaise={openPaise} error={save.error} />
        <div className="flex gap-2"><Button type="submit" className="flex-1" disabled={!s.ready || save.isPending}>{save.isPending ? 'Saving…' : `Bill ${rupees(s.company ? s.sharePaise : 0)} to the company`}</Button><Button type="button" variant="ghost" onClick={onClose}>Back</Button></div>
        </Hold>
        <MoneyNotice m={save} />
      </form>
    </Modal>
  )
}
