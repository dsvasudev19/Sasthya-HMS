export type PlanCode = 'PAY_PER_PATIENT' | 'STARTER' | 'UNLIMITED'
/** As the server gives it, from the same table the bill is made from. */
export interface Plan { code: PlanCode; label: string; monthlyPaise: number; perPatientPaise: number; seats: number | null; features: string[]; /** A lower price for the first months, open to new hospitals today. */ offer?: { pricePaise: number; monthlyPaise: number; months: number; billing: 'MONTHLY' | 'UPFRONT'; openUntil: string | null } | null }
export type Kind = 'HOSPITAL' | 'CLINIC' | 'PHARMACY'
export interface SignupForm { hospitalName: string; kind: Kind; ownerName: string; email: string; phone: string; planCode: PlanCode; code: string; emailCode: string; password: string }
type Problems = Partial<Record<keyof SignupForm, string>>

/** What is wrong with the first page of the sign-up form, in words. The server checks it all again. */
export function detailProblems(f: SignupForm): Problems {
  const p: Problems = {}
  if (f.hospitalName.trim().length < 3) p.hospitalName = 'Enter the name, at least 3 letters.'
  if (f.ownerName.trim().length < 2) p.ownerName = 'Enter your name.'
  if (!/^[6-9]\d{9}$/.test(f.phone)) p.phone = 'Enter a 10-digit Indian mobile number.'
  if (f.email && !/^\S+@\S+\.\S+$/.test(f.email)) p.email = 'Check the email address, or leave it empty.'
  return p
}
export function confirmProblems(f: SignupForm): Problems {
  const p: Problems = {}
  if (!/^\d{6}$/.test(f.code)) p.code = 'Enter the 6-digit code from the message.'
  if (f.emailCode && !/^\d{6}$/.test(f.emailCode)) p.emailCode = 'The code has 6 digits. Leave it empty to add the email later.'
  if (f.password.length < 8) p.password = 'Use at least 8 characters.'
  return p
}

const inr = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`
const MODULES: [string, string][] = [['pharmacy', 'pharmacy'], ['lab', 'laboratory'], ['messaging', 'messages to patients'], ['ipd', 'inpatients'], ['ot', 'operation theatre'], ['emergency', 'emergency'], ['insurance', 'insurance'], ['workforce', 'staff rosters'], ['multi_branch', 'several branches']]
/** A plan in one line. */
export function planLine(p: Plan): { price: string; holds: string } {
  const has = MODULES.filter(([k]) => p.features.includes(k)).map(([, l]) => l)
  return {
    price: p.offer ? `${p.offer.billing === 'UPFRONT' ? `${inr(p.offer.pricePaise)} for` : `${inr(p.offer.monthlyPaise)} a month for`} ${p.offer.months === 1 ? 'the first month' : `the first ${p.offer.months} months`}, then ${inr(p.monthlyPaise)} a month` : p.monthlyPaise ? `${inr(p.monthlyPaise)} a month` : `${inr(p.perPatientPaise)} for each new patient`,
    holds: `Appointments, prescriptions and billing${has.length ? `, ${has.slice(0, -1).join(', ')}${has.length > 1 ? ' and ' : ''}${has.at(-1)}` : ''}. ${p.seats === null ? 'No limit on staff.' : `Up to ${p.seats} staff.`}`,
  }
}
