
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

/** What was done, in words. An action that is not listed still reads as words, never as its code. */
const WORDS: Record<string, string> = {
  'access.invite.create': 'Invited someone to the staff', 'access.invite.accept': 'Accepted an invitation', 'access.invite.renew': 'Sent an invitation again', 'access.invite.cancel': 'Cancelled an invitation',
  'access.team.roles': 'Changed someone’s roles', 'access.team.branches': 'Changed someone’s branches', 'access.team.update': 'Changed a staff member’s details', 'access.team.pause': 'Paused someone’s access', 'access.team.resume': 'Gave someone their access back', 'access.team.remove': 'Removed someone from the staff', 'access.team.reset_password': 'Reset someone’s password',
  'access.role.create': 'Created a role', 'access.role.update': 'Changed a role', 'access.role.delete': 'Deleted a role', 'access.policy.create': 'Created an access policy', 'access.policy.update': 'Changed an access policy', 'access.policy.delete': 'Deleted an access policy', 'access.override.create': 'Gave or took away one permission', 'access.override.remove': 'Ended a personal exception',
  'security.policy': 'Changed the sign-in rules', 'security.mfa_reset': 'Reset someone’s two-step sign-in',
  'invoice.void': 'Cancelled a bill', 'invoice.refund': 'Gave money back on a bill', 'invoice.below_list': 'Billed below the price list', 'invoice.mark_paid': 'Marked a bill as paid', 'discount.approve': 'Approved a discount', 'discount.refuse': 'Refused a discount', 'sale.return': 'Took medicines back',
  'charge.add': 'Added a charge', 'charge.bill': 'Billed charges', 'charge.below_list': 'Charged below the price list', 'charge.none': 'Closed a visit with nothing to bill', 'charge.included': 'Counted a service as included', 'charge.quantity': 'Changed the quantity of a charge',
  'patient.advance': 'Took a deposit', 'patient.advance_refund': 'Gave a deposit back', 'payment.unmatched': 'An online payment matched no open bill', 'payment.unmatched_resolved': 'Settled an online payment that matched no bill', 'payment_link.paid': 'A payment link was paid',
  'day.close': 'Closed the day’s cash', 'day.reopen': 'Opened a closed day again', 'money.settings': 'Changed the money limits', 'money.cash_limit_off': 'Switched off the cash limit',
  'fee.create': 'Added a price', 'fee.update': 'Changed a price', 'medicine.price': 'Changed a medicine’s price with a delivery', 'medicine.tax': 'Changed the GST rate of medicines', 'export.download': 'Downloaded a report', 'export.patient_data': 'Downloaded patient data',
  'company.create': 'Added a company account', 'company.update': 'Changed a company account', 'company.rates': 'Changed a company’s rates', 'company.member': 'Changed a company’s member', 'company.members': 'Added a company’s members', 'company.bill': 'Billed a company', 'company.statement': 'Made a company statement', 'company.statement_cancel': 'Cancelled a company statement', 'company.receipt': 'Recorded money from a company', 'company.write_off': 'Wrote off a company’s dues', 'company.to_patient': 'Moved a company’s part to the patient', 'company.charge_cancel': 'Took a bill off a company account',
  'payer.create': 'Added an insurer or company', 'payer.update': 'Changed an insurer or company', 'policy.create': 'Recorded a patient’s policy', 'policy.update': 'Changed a patient’s policy', 'claim.write_off': 'Wrote off part of a claim', 'remittance.create': 'Recorded an insurer’s payment',
  'package.create': 'Created a package', 'package.update': 'Changed a package', 'package.sell': 'Sold a package', 'package.cancel': 'Cancelled a sold package', 'package.complete': 'Completed a package', 'card.issue': 'Issued a health card', 'card.renew': 'Renewed a health card',
  'patient.create': 'Registered a patient', 'patient.update': 'Changed a patient’s details', 'patient.merge': 'Joined two records of one patient', 'patients.import': 'Brought in a list of patients', 'patient_request.create': 'A patient asked about their data', 'patient_request.done': 'Answered a patient’s data request', 'patient_request.refuse': 'Refused a patient’s data request', 'family.add': 'Added a family member', 'family.end': 'Ended a family link', 'family.remove': 'Removed a family member',
  'history.view': 'Opened a patient’s record', 'documents.list': 'Opened a patient’s documents', 'document.upload': 'Added a document', 'document.view': 'Opened a document', 'document.update': 'Edited a document', 'document.remove': 'Hid a document', 'document.view.patient': 'A patient opened their document', 'document.upload.patient': 'A patient added a document',
  'clinical_profile.update': 'Edited conditions and blood group', 'allergies.update': 'Changed recorded allergies', 'consultation.view': 'Opened a consultation', 'consultation.export_fhir': 'Exported a visit as a FHIR file', 'prescription.print': 'Printed a prescription', 'message.send': 'Sent a message', 'tele.end': 'Ended a video visit',
  'safety.prescribe_override': 'Signed despite a safety alert', 'safety.dispense_override': 'Handed over despite a safety alert', 'safety_rule.create': 'Added an interaction rule', 'safety_rule.update': 'Changed an interaction rule', 'safety_rule.review': 'Reviewed an interaction rule',
  'appointment.book': 'Booked an appointment', 'appointment.backdate': 'Entered a past visit', 'appointment.walkin': 'Registered a walk-in', 'appointment.checkin': 'Checked a patient in', 'appointment.cancel.patient': 'A patient cancelled their appointment', 'appointment.reschedule.patient': 'A patient moved their appointment',
  'ipd.view': 'Opened an inpatient record', 'ipd.summary_view': 'Opened a discharge summary', 'ipd.admit': 'Admitted a patient', 'ipd.transfer': 'Moved a patient to another bed', 'ipd.discharge': 'Discharged a patient', 'ipd.bill': 'Made an inpatient bill', 'ipd.charge_add': 'Added an inpatient charge', 'ipd.charge_waive': 'Waived an inpatient charge', 'ipd.ward.create': 'Added a ward',
  'er.view': 'Opened an emergency record', 'er.register': 'Registered an emergency patient', 'er.update': 'Changed an emergency record', 'ot.view': 'Opened an operation record', 'ot.book': 'Booked an operation', 'ot.change': 'Changed an operation booking',
  'lab.view': 'Opened a lab order', 'lab.report_view': 'Opened a lab report', 'lab.outside_sent': 'Sent a test to an outside laboratory', 'lab.outside_received': 'Received an outside laboratory’s report', 'lab.collect': 'Collected a sample', 'lab.release': 'Released a lab report', 'lab.release_unpaid': 'Released a report with money due', 'lab.amend': 'Corrected a released report', 'lab.cancel': 'Cancelled a lab test', 'lab.sample_reject': 'Rejected a sample', 'lab.alert_escalated': 'A critical result was escalated', 'lab.alert_phoned': 'Told a doctor of a critical result', 'lab.alert_acknowledged': 'Saw a critical result', 'lab.settings': 'Changed the laboratory settings', 'lab.test_create': 'Added a lab test', 'lab.test_update': 'Changed a lab test', 'lab.test_ranges': 'Changed the normal ranges of a test',
  'po.place': 'Placed a purchase order', 'po.cancel': 'Cancelled a purchase order', 'po.close_short': 'Closed a purchase order with goods missing', 'pharmacy.dues.collect': 'Collected a pharmacy due', 'pharmacy.import': 'Brought in a stock list', 'pharmacy.register': 'Opened a pharmacy register',
  'settings.profile': 'Changed the hospital’s details', 'settings.logo': 'Changed the logo', 'settings.charging': 'Changed what is charged', 'settings.messaging': 'Changed the message settings', 'plan.change': 'Changed the plan',
  'support.open': 'Swasthya support looked at the activity of the staff', 'support.reset_password': 'Swasthya support made a password reset link', 'support.reset_mfa': 'Swasthya support reset someone’s two-step sign-in', 'support.sign_out': 'Swasthya support signed someone out', 'support.invite_owner': 'Swasthya support invited an organization admin', 'support.features': 'Swasthya support switched modules on or off', 'support.account': 'Swasthya support changed the account',
  'abha.record': 'Recorded an ABHA number (not verified)', 'abha.remove': 'Removed an ABHA number', 'abdm.abha_link': 'Recorded an ABHA number (not verified)', 'abdm.abha_unlink': 'Removed an ABHA number', 'abdm.settings': 'Changed the ABDM settings', 'abdm.discovery': 'Answered an ABDM request',
}
export const auditWords = (action: string) => WORDS[action] ?? (() => { const [area, ...rest] = action.split('.'), w = `${area}: ${rest.join(' ')}`.replace(/_/g, ' '); return w[0]!.toUpperCase() + w.slice(1) })()

export const AUDIT_GROUPS: { value: string; label: string }[] = [
  { value: '', label: 'Everything' },
  { value: 'access.,security.', label: 'Staff and access' },
  { value: 'invoice.,discount.,charge.,patient.advance,payment,day.,money.,fee.,sale.,company.,claim.,package.,card.', label: 'Money' },
  { value: 'history.,document,patient.,patients.,patient_request.,family.,consultation.,clinical_profile.,allergies.', label: 'Patient records' },
  { value: 'prescription.,safety', label: 'Prescriptions and safety' },
  { value: 'lab.', label: 'Laboratory' }, { value: 'ipd.,er.,ot.', label: 'Inpatient, emergency and theatre' }, { value: 'po.,pharmacy.,medicine.', label: 'Pharmacy' },
  { value: 'export.', label: 'Downloads' }, { value: 'settings.,plan.,abdm.', label: 'Settings and plan' }, { value: 'support.', label: 'Swasthya support' },
]

const words = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => String(x).replace(/_/g, ' ').toLowerCase()).join(', ') : '')
const list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(', ') : '')
const text = (v: unknown) => (typeof v === 'string' && v.trim() && !/^[0-9a-f-]{36}$/.test(v) ? v.trim() : '')
/** The part of the note that helps someone reading: who, how much, from what to what, and why. Internal ids are left out. */
export function auditDetail(meta: Record<string, unknown> | null, label: (permission: string) => string): string {
  const m = meta ?? {}, before = m['before'], after = m['after'], amount = m['amountPaise'] ?? m['discountPaise'] ?? m['totalPaise'] ?? m['sharePaise']
  const price = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { pricePaise?: unknown }).pricePaise === 'number' ? (v as { pricePaise: number }).pricePaise : null)
  const p0 = price(before), p1 = price(after)
  return [
    text(m['name']) || text(m['company']), text(m['claimNo']) || text(m['returnNo']), text(m['retiredNo']) && text(m['keptNo']) && `${m['retiredNo']} into ${m['keptNo']}`,
    text(m['permission']) && `${m['effect'] === 'DENY' ? 'took away' : 'gave'} “${label(String(m['permission']))}”`, words(m['roles']), list(m['on']) && `on: ${list(m['on'])}`, list(m['off']) && `off: ${list(m['off'])}`, list(m['plan']) && `as in the plan: ${list(m['plan'])}`,
    typeof amount === 'number' && rupees(amount),
    Array.isArray(before) && Array.isArray(after) && words(before) !== words(after) && `${words(before) || 'none'} → ${words(after) || 'none'}`, p0 !== null && p1 !== null && p0 !== p1 && `${rupees(p0)} → ${rupees(p1)}`,
    text(m['date']) && fmtDate(String(m['date'])), text(m['from']) && text(m['to']) && `${fmtDate(String(m['from']))} to ${fmtDate(String(m['to']))}`, typeof m['rows'] === 'number' && `${m['rows']} rows`,
    text(m['expiresAt']) && `until ${fmtDate(String(m['expiresAt']))}`, (text(m['reason']) || text(m['note'])) && `“${text(m['reason']) || text(m['note'])}”`,
  ].filter(Boolean).join(' · ')
}
/** Where the thing itself can be seen. */
export const auditLink = (entity: string, id: string | null) => (!id ? null : entity === 'invoice' ? `/billing?invoice=${id}` : entity === 'patient' ? `/patients/${id}` : entity === 'claim' ? `/insurance/claims/${id}` : entity === 'admission' ? `/ipd/${id}` : null)
