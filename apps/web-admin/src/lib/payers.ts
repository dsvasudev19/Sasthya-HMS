export type Stage = 'preauth' | 'queries' | 'admitted' | 'to_submit' | 'with_payer' | 'money' | 'decide' | 'done'
export const STAGES: { key: Stage; label: string; empty: string; alert?: boolean }[] = [
  { key: 'preauth', label: 'Waiting for pre-auth', empty: 'No pre-authorisation is waiting for an answer.' },
  { key: 'queries', label: 'Queries to answer', empty: 'No insurer is waiting for a reply from you.', alert: true },
  { key: 'admitted', label: 'Approved, in treatment', empty: 'No approved patient is waiting for a final bill.' },
  { key: 'to_submit', label: 'Ready to send', empty: 'Every finished bill has been sent.' },
  { key: 'with_payer', label: 'With the insurer', empty: 'Nothing is being decided right now.' },
  { key: 'money', label: 'Approved, money awaited', empty: 'No approved claim is waiting for money.' },
  { key: 'decide', label: 'Refused or short', empty: 'Nothing refused or short-paid needs a decision.', alert: true },
  { key: 'done', label: 'Finished', empty: 'No claim has finished yet.' },
]
export const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Not sent yet', PREAUTH_PENDING: 'Pre-auth asked', PREAUTH_QUERY: 'Pre-auth query', PREAUTH_APPROVED: 'Pre-auth given', PREAUTH_REJECTED: 'Pre-auth refused', ENHANCEMENT_PENDING: 'More asked', ENHANCEMENT_QUERY: 'Query on extra amount',
  SUBMITTED: 'Claim sent', QUERY: 'Query on claim', APPROVED: 'Claim approved', SETTLED: 'Paid', REJECTED: 'Claim rejected', APPEAL: 'Under appeal', CLOSED: 'Closed',
}
const wait = 'bg-sky-100 text-sky-700', good = 'bg-brand-100 text-brand-700', act = 'bg-amber-100 text-amber-800', bad = 'bg-red-100 text-red-700', quiet = 'bg-stone-200 text-stone-700'
export const STATUS_TONE: Record<string, string> = { DRAFT: quiet, PREAUTH_PENDING: wait, PREAUTH_QUERY: act, PREAUTH_APPROVED: good, PREAUTH_REJECTED: bad, ENHANCEMENT_PENDING: wait, ENHANCEMENT_QUERY: act, SUBMITTED: wait, QUERY: act, APPROVED: good, SETTLED: 'bg-emerald-100 text-emerald-800', REJECTED: bad, APPEAL: wait, CLOSED: quiet }

export interface ChecklistItem { key?: string; label: string; stage: 'PREAUTH' | 'CLAIM'; required: boolean }
export interface Payer { id: string; name: string; kind: 'INSURER' | 'TPA' | 'GOVERNMENT' | 'CORPORATE'; creditDays: number; queryDays: number | null; preauthHours?: number | null; submitDays?: number | null; active: boolean; contactEmail: string | null; contactPhone: string | null; checklist: ChecklistItem[] }
export const PAYER_KIND: Record<Payer['kind'], string> = { INSURER: 'Insurer', TPA: 'TPA', GOVERNMENT: 'Government scheme', CORPORATE: 'Company' }

export interface PolicyCheck { id: string; method: string; reference: string | null; checkedOn: string; result: 'ELIGIBLE' | 'NOT_ELIGIBLE' | 'UNCLEAR'; availablePaise: number | null; note: string | null; by: string | null }
export interface Policy {
  id: string; policyNo: string; memberId: string | null; insurerName: string | null; holderName: string | null; relationship: string | null; validFrom: string | null; validUntil: string | null; sumInsuredPaise: number | null; floater: boolean; roomRentLimitPaise: number | null; copayPercent: number | null; deductiblePaise: number | null
  subLimits: { label: string; amountPaise: number }[]; waitingNote: string | null; active: boolean; state: 'ACTIVE' | 'EXPIRED' | 'NOT_STARTED' | 'STOPPED' | 'NO_DATES'; room: { sumInsuredPaise: number | null; usedPaise: number; heldPaise: number; leftPaise: number | null } | null
  payer: { id: string; name: string; kind: string }; cardDocument: { id: string; title: string } | null; checks: PolicyCheck[]
}
export const POLICY_STATE: Record<Policy['state'], { label: string; cls: string }> = { ACTIVE: { label: 'Running', cls: good }, EXPIRED: { label: 'Expired', cls: bad }, NOT_STARTED: { label: 'Not started', cls: act }, STOPPED: { label: 'Not in use', cls: quiet }, NO_DATES: { label: 'Dates not recorded', cls: act } }
export const CHECK_RESULT = { ELIGIBLE: { label: 'Eligible', cls: good }, NOT_ELIGIBLE: { label: 'Not eligible', cls: bad }, UNCLEAR: { label: 'Not clear', cls: act } } as const
export const CHECK_METHOD: Record<string, string> = { PORTAL: 'on the insurer’s site', PHONE: 'by phone', LETTER: 'by letter', EMAIL: 'by email' }

export interface ClaimRow {
  id: string; claimNo: string; kind: 'CASHLESS' | 'REIMBURSEMENT'; status: string; stage: Stage; payTo: 'HOSPITAL' | 'PATIENT'; diagnosis: string | null; serviceDate: string; preauthRequestedPaise: number; preauthApprovedPaise: number; billedPaise: number; claimedPaise: number; approvedPaise: number; settledPaise: number; tdsPaise: number; disallowedPaise: number
  outstandingPaise: number; undecidedPaise: number; ageDays: number; overLimit: boolean; payerClaimNo: string | null; preauthNo: string | null; packageCode: string | null; notes: string | null; query: { question: string; dueOn: string | null; overdue: boolean } | null
  patient: { id: string; fullName: string; patientNo: string }; payer: { id: string; name: string; kind: Payer['kind'] }
}
export interface Company {
  id: string; name: string; state: 'RUNNING' | 'ENDING' | 'ENDED' | 'NOT_STARTED' | 'OFF'; active: boolean; creditDays: number; creditLimitPaise: number | null; owedPaise: number; companyPercent: number; needsLetter: boolean; coversDependants: boolean; gstin: string | null; contractFrom: string | null; contractTo: string | null
  ageing: { unbilledPaise: number; notDuePaise: number; d30: number; d60: number; older: number; totalPaise: number }
}
export const CONTRACT: Record<Company['state'], { label: string; cls: string }> = { RUNNING: { label: 'Contract running', cls: good }, ENDING: { label: 'Contract ends soon', cls: act }, ENDED: { label: 'Contract ended', cls: bad }, NOT_STARTED: { label: 'Not started', cls: act }, OFF: { label: 'Switched off', cls: quiet } }
export const RELATION = [{ value: 'SELF', label: 'Self' }, { value: 'SPOUSE', label: 'Spouse' }, { value: 'CHILD', label: 'Child' }, { value: 'PARENT', label: 'Parent' }, { value: 'OTHER', label: 'Other' }]
export const relationLabel = (r: string | null) => RELATION.find((x) => x.value === r)?.label ?? ''

/** A calendar day from the server ("2026-04-01T00:00:00.000Z") as the day it names, whatever this computer's time zone. */
export const fmtDay = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '-')
export const isoDay = (d = new Date()) => new Date(d.getTime() + 19_800_000).toISOString().slice(0, 10)
export const fmtWhen = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
