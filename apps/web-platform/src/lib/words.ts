import { fmtDate, fmtMonth, rupees } from './format'

export type Status = 'TRIAL' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED'
export const STATUS: Record<Status, { label: string; cls: string }> = {
  TRIAL: { label: 'On trial', cls: 'bg-sky-100 text-sky-800' }, ACTIVE: { label: 'Active', cls: 'bg-brand-100 text-brand-800' }, SUSPENDED: { label: 'Read-only', cls: 'bg-red-100 text-red-700' }, CLOSED: { label: 'Closed', cls: 'bg-surface text-muted ring-1 ring-line' },
}
export const PLAN: Record<string, string> = { PAY_PER_PATIENT: 'Pay per patient', STARTER: 'Starter', UNLIMITED: 'Unlimited' }
export const KIND: Record<string, string> = { HOSPITAL: 'Hospital', CLINIC: 'Clinic', PHARMACY: 'Pharmacy' }
export const ROLE: Record<string, string> = { OWNER: 'Organization admin', ADMIN: 'Administrator', DOCTOR: 'Doctor', NURSE: 'Nurse', RECEPTIONIST: 'Reception', PHARMACIST: 'Pharmacist', CASHIER: 'Pharmacy cashier', LAB_TECH: 'Lab technician', PATHOLOGIST: 'Pathologist' }
export const roleWord = (k: string) => ROLE[k] ?? (k[0] + k.slice(1).toLowerCase()).replace(/_/g, ' ')
export const INVOICE = { DUE: { label: 'To be paid', cls: 'bg-amber-100 text-amber-800' }, PAID: { label: 'Paid', cls: 'bg-brand-100 text-brand-800' }, VOID: { label: 'Cancelled', cls: 'bg-surface text-muted ring-1 ring-line' } } as const
export const AGREEMENT: Record<string, string> = { MSA: 'Master services agreement', DPA: 'Data processing agreement', ORDER_FORM: 'Order form', BAA: 'Business associate agreement', OTHER: 'Other agreement' }
export const ENTITY: Record<string, string> = { PRIVATE_LIMITED: 'Private limited company', LLP: 'LLP', PARTNERSHIP: 'Partnership firm', PROPRIETORSHIP: 'Proprietorship', TRUST: 'Trust or society', GOVERNMENT: 'Government', OTHER: 'Other' }
/** Why an account is read-only: our own billing says it with a code, an operator in words. */
export const whySuspended = (r: string | null) => (!r || r === 'operator' ? null : r === 'unpaid_invoice' ? 'an invoice from us is overdue' : r)

const DONE: Record<string, string> = {
  'tenant.onboard': 'Set up a hospital', 'tenant.update': 'Changed an account', 'tenant.profile': 'Changed registered details', 'tenant.agreement': 'Recorded an agreement', 'tenant.features': 'Switched modules on or off', 'tenant.limits': 'Changed the limits',
  'support.open': 'Looked at the activity of a hospital', 'user.invite_owner': 'Invited an organization admin', 'user.renew_invite': 'Made a new invitation link', 'user.cancel_invite': 'Cancelled an invitation', 'user.reset_password': 'Made a password reset link', 'user.sign_out_everywhere': 'Signed someone out everywhere', 'user.reset_mfa': 'Reset two-step sign-in',
  'invoices.generate': 'Made the monthly invoices', 'invoice.mark_paid': 'Recorded a payment', 'invoice.void': 'Cancelled an invoice', 'billing.enforce': 'Checked trials and overdue accounts', 'operator.profile': 'Changed our own details', 'gst_rule.add': 'Added a GST rule', 'gst_rule.end': 'Ended a GST rule',
  'offer.create': 'Added an offer', 'offer.update': 'Changed an offer', 'offer.on': 'Switched an offer on', 'offer.off': 'Switched an offer off', 'price.give': 'Gave a lower price', 'price.stop': 'Ended a lower price', 'price.resume': 'Let a lower price go on', 'price.settle': 'Recorded a decision on money paid ahead', 'price.invoice': 'Made a new invoice for a period paid ahead',
  'flag.maintenance_mode': 'Changed maintenance mode', 'flag.signup_open': 'Opened or closed sign-ups', 'flag.trial_days': 'Changed the length of a trial', 'flag.log_retention_days': 'Changed how long logs are kept', 'announcement.create': 'Published an announcement', 'announcement.delete': 'Removed an announcement', 'logs.purge': 'Deleted old logs', 'job.retry': 'Ran background work again', 'messages.retry': 'Sent messages again',
}
export const operatorWords = (a: string) => DONE[a] ?? (() => { const w = a.replace(/[._]/g, ' '); return w[0]!.toUpperCase() + w.slice(1) })()
export const OPERATOR_GROUPS = [
  { value: '', label: 'Everything' }, { value: 'tenant.', label: 'Accounts, plans and modules' }, { value: 'support.,user.', label: 'Support to a hospital’s staff' }, { value: 'invoice,billing.', label: 'Invoices and payments' }, { value: 'offer.,price.', label: 'Offers and lower prices' }, { value: 'operator.,gst_rule.', label: 'GST and our details' }, { value: 'flag.,announcement.,logs.,job.,messages.', label: 'System and announcements' },
]
const str = (v: unknown) => (typeof v === 'string' && v && !/^[0-9a-f-]{36}$/.test(v) ? v : '')
/** The useful part of an audit note, in words. */
export function operatorDetail(action: string, meta: unknown, hospital?: string | null): string {
  const m = (meta ?? {}) as Record<string, unknown>, out: string[] = [], add = (s: string | false | null | undefined) => { if (s) out.push(s) }
  const b = (m.before ?? m.from ?? {}) as Record<string, unknown>, a = (m.after ?? m.to ?? {}) as Record<string, unknown>
  add((str(m.name) !== hospital && str(m.name)) || str(m.title) || str(m.label) || str(m.invoiceNo))
  if (action === 'tenant.update') { if (b.plan !== a.plan) add(`${PLAN[String(b.plan)] ?? b.plan} to ${PLAN[String(a.plan)] ?? a.plan}`); if (b.status !== a.status) add(`${STATUS[b.status as Status]?.label ?? b.status} to ${(STATUS[a.status as Status]?.label ?? String(a.status)).toLowerCase()}`); if (m.extendTrialDays) add(`trial longer by ${m.extendTrialDays} days`); if (m.graceUntil) add(`pay by ${fmtDate(String(m.graceUntil))}`) }
  if (Array.isArray(m.changes)) add((m.changes as { feature: string; to: boolean | null }[]).map((c) => `${c.feature.replace(/_/g, ' ')} ${c.to === null ? 'as in the plan' : c.to ? 'on' : 'off'}`).join(', '))
  if (action === 'tenant.limits') { add(m.maxSeats ? `${m.maxSeats} staff` : 'staff as in the plan'); add(m.maxBranches ? `${m.maxBranches} branches` : 'no branch limit') }
  if (action.startsWith('flag.')) { const day = (x: Record<string, unknown>) => (x.value as { days?: number } | null)?.days; add(day(a) ? `${day(b) ?? '–'} to ${day(a)} days` : a.enabled ? 'on' : 'off') }
  if (typeof m.totalPaise === 'number') add(rupees(m.totalPaise)); if (typeof m.gstPercent === 'number') add(`${m.gstPercent}% GST`)
  add(str(m.price)); if (action.startsWith('offer.') && str(m.openFrom)) add(m.openUntil ? `open ${fmtDate(String(m.openFrom))} to ${fmtDate(String(m.openUntil))}` : `open from ${fmtDate(String(m.openFrom))}, no last day`)
  add(str(m.paymentRef) && `reference ${m.paymentRef}`); add(str(m.month) && fmtMonth(String(m.month))); add(typeof m.sessions === 'number' && `${m.sessions} sign-ins ended`); add(typeof m.removed === 'number' && `${m.removed} entries`); add(str(m.job)); add(str(m.version) && `version ${m.version}`)
  add(str(m.reason) && `“${m.reason}”`); add(str(m.note) && `“${m.note}”`)
  return out.join(' · ')
}
