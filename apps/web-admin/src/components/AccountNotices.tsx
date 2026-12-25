import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, BookOpen, CalendarClock, Clock, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { PAGES } from '../lib/nav'

export interface ModuleUse { feature: string; label: string; activePatients: number }
interface Notices {
  trial: { endsAt: string; daysLeft: number; plan: string; wouldLock: ModuleUse[] } | null
  overdue: { count: number; paise: number; since: string; locksOn: string | null } | null
  locked: ModuleUse[]
  /** A lower price for the first months that ends soon. */
  price: { id: string; stage: number; daysLeft: number; plan: string; words: string; endsOn: string; billing: 'MONTHLY' | 'UPFRONT'; month: Amount; whole: Amount; after: Amount } | null
}
interface Amount { paise: number; gstPaise: number; totalPaise: number }

const TONE = { red: 'bg-red-50 text-red-800 ring-red-200', amber: 'bg-amber-50 text-amber-900 ring-amber-300', brand: 'bg-brand-50 text-brand-800 ring-brand-200' } as const
const patients = (n: number) => `${n} patient${n === 1 ? '' : 's'}`
/** "Inpatient care (2 patients in it now), Emergency" */
export const listModules = (m: ModuleUse[]) => m.map((x) => (x.activePatients ? `${x.label} (${patients(x.activePatients)} in it now)` : x.label)).join(', ')

function Notice({ tone, icon, children, onClose }: { tone: keyof typeof TONE; icon?: ReactNode; children: ReactNode; onClose?: () => void }) {
  return <div role="status" className={clsx('mb-3 flex shrink-0 items-start gap-3 rounded-2xl px-4 py-2.5 text-sm ring-1', TONE[tone])}>{icon && <span className="mt-0.5 shrink-0">{icon}</span>}<p className="min-w-0 flex-1">{children}</p>{onClose && <button type="button" onClick={onClose} aria-label="Close this notice" className="-my-1 rounded-md p-1.5 opacity-70 outline-none hover:opacity-100 focus-visible:ring-4 focus-visible:ring-brand-200"><X size={15} /></button>}</div>
}

const SEEN = 'hms.price.notice'
/** Said 60 days before the end and again 15 days before. Each can be closed, and stays closed on this device. */
function PriceEnds({ p, link }: { p: NonNullable<Notices['price']>; link: ReactNode }) {
  const key = `${p.id}:${p.stage}`, [seen, setSeen] = useState(() => { try { return localStorage.getItem(SEEN) } catch { return null } })
  if (seen === key) return null
  const gst = (a: Amount) => (a.gstPaise ? ` (${rupees(a.totalPaise)} with GST)` : '')
  return (
    <Notice tone={p.stage <= 15 ? 'amber' : 'brand'} icon={<CalendarClock size={17} />} onClose={() => { setSeen(key); try { localStorage.setItem(SEEN, key) } catch { /* private mode */ } }}>
      <b>Your {p.words} ends on {fmtDate(p.endsOn)}, {p.daysLeft === 0 ? 'today' : p.daysLeft === 1 ? 'tomorrow' : `in ${p.daysLeft} days`}.</b> After that the {p.plan} plan is {rupees(p.after.paise)} a month{gst(p.after)}. {p.billing === 'MONTHLY' ? <>You pay {rupees(p.month.paise)} a month{gst(p.month)} now.</> : 'You paid the first period in one invoice.'} {link}
    </Notice>
  )
}

const STILL_WORKS = 'Every record stays open. You can still take emergencies, treat and discharge the patients you have, give medicines already prescribed, and record payments. New registrations, appointments and planned admissions have to wait.'

/** The state of the hospital's Swasthya account. Everyone sees what they can and cannot do; the people who run the hospital are also told in good time what is coming. */
export function AccountBanner() {
  const { me } = useAuth()
  return <>{me?.tenant.demo && <Notice tone="amber" icon={<AlertTriangle size={17} />}><b>Demonstration hospital.</b> Every person, number, result and bill here is made up. Do not enter anything about a real patient.</Notice>}<AccountState /></>
}

function AccountState() {
  const { me, can } = useAuth()
  const t = me?.tenant
  const runs = can('team:manage')
  const { data: n } = useQuery({ queryKey: ['account-notices', t?.id], queryFn: () => api<Notices>('/subscription/notices'), enabled: !!t && runs, refetchInterval: 5 * 60_000 })
  if (!t) return null
  const warn = <AlertTriangle size={17} />
  const link = can('subscription:manage') && <Link to="/settings?tab=subscription" className="font-semibold underline">Plan and billing</Link>

  if (t.status === 'CLOSED') return <Notice tone="red" icon={warn}><b>This hospital account is closed.</b> {t.handoverUntil && <>You can read and download its records until {fmtDate(t.handoverUntil)}. {can('patients:export') && <Link to="/settings?tab=records" className="font-semibold underline">Download the records</Link>}</>}</Notice>
  if (t.status === 'SUSPENDED') return <Notice tone="red" icon={warn}><b>{t.suspendedReason === 'unpaid_invoice' ? 'This hospital is read-only because a Swasthya invoice is overdue.' : 'This hospital account is suspended.'}</b> {STILL_WORKS} {link}</Notice>
  if (t.status === 'TRIAL' && t.trialEndsAt && new Date(t.trialEndsAt) < new Date()) return <Notice tone="red" icon={warn}><b>Your free trial has ended.</b> {STILL_WORKS} {link}</Notice>

  const days = t.trialEndsAt ? Math.max(0, Math.ceil((new Date(t.trialEndsAt).getTime() - Date.now()) / 86_400_000)) : 0
  const stuck = n?.locked.filter((m) => m.activePatients > 0) ?? []
  return (
    <>
      {n?.overdue && <Notice tone="amber" icon={warn}><b>{rupees(n.overdue.paise)} is overdue to Swasthya since {fmtDate(n.overdue.since)}.</b> {n.overdue.locksOn && <>Unless it is paid, the account stops taking new patients after {fmtDate(n.overdue.locksOn)}. Records and patients already in your care are not affected.</>} {link}</Notice>}
      {n?.trial ? (
        <Notice tone="amber" icon={<Clock size={17} />}>
          <b>Your free trial ends {n.trial.daysLeft <= 1 ? 'within a day' : `in ${n.trial.daysLeft} days`} ({fmtDate(n.trial.endsAt)}).</b> You will then be on the {n.trial.plan} plan          {n.trial.wouldLock.length > 0 ? <>, which does not include modules you use: <b>{listModules(n.trial.wouldLock)}</b>. Their records stay open and care already under way can be finished, but nothing new can be started there.</> : ', which covers everything you use.'} {link}
        </Notice>
      ) : t.status === 'TRIAL' && <Notice tone="brand">Free trial: <b>{days} day{days === 1 ? '' : 's'} left</b> with every module open. {link}</Notice>}
      {n?.price && <PriceEnds key={`${n.price.id}:${n.price.stage}`} p={n.price} link={link} />}
      {stuck.length > 0 && <Notice tone="amber" icon={<BookOpen size={17} />}><b>Not in your plan, with patients still in them: {listModules(stuck)}.</b> Staff can read everything and finish their care, but cannot start anything new there. {link}</Notice>}
    </>
  )
}

const HOW: Record<string, string> = {
  lab_machines: 'Values the analysers have already sent can still be accepted or put aside. New ones need the module; results can always be typed.',
  icu: 'The charts of patients who are in intensive care can still be written and finished. New beds, checklists and devices need the module.',
  ipd: 'Patients already admitted can be nursed, moved and discharged, and a patient in the emergency department can always be admitted. Planned admissions and new wards need the module.',
  emergency: 'Emergencies can still be registered, treated, admitted and discharged.',
  ot: 'Booked surgeries can be moved, started and completed, and a patient already in a bed can be booked. Other bookings need the module.',
  lab: 'Tests already ordered can be collected, resulted and released, and a patient already in a bed can have new ones. Other orders need the module.',
  pharmacy: 'Medicines a doctor has already prescribed can still be given. Counter sales, stock received and purchases need the module.',
  documents: 'Files on record can be opened and corrected, and files can be added for a patient who is here now.',
  insurance: 'Claims already open can be followed through to settlement. New claims need the module.',
  tele: 'Video visits already booked can go ahead.',
  cards: 'Cards already sold keep covering visits until they end. New cards and renewals need the module.',
  tasks: 'Open tasks can be finished. New ones need the module.',
  equipment: 'Jobs already open can be finished. New equipment, plans and fault reports need the module.',
  cssd: 'Loads and sets already out can be finished and taken back. New ones need the module.',
  blood_bank: 'Blood already issued can be given, watched and returned, and open requests closed. New requests, donors and bags need the module.',
  diet: 'Diet orders already running can be served and stopped. New ones need the module.',
  ambulance: 'Calls already open can be finished. New ones need the module.',
  payroll: 'Payslips and past months can be read. New runs need the module.',
  radiology: 'Scans already ordered can be done, reported and corrected. New orders need the module.',
  records: 'Case files and registers can be read, and copies out can be taken back. New entries need the module.',
  abdm: 'Records already received can be read until their consent ends. Nothing new is asked for, linked or sent.',
  waste: 'The register can be read and exported. New entries need the module.',
}

/** Sits on top of a module the hospital can open but no longer add to. */
export function ModuleNotice({ feature }: { feature?: string }) {
  const { isReadOnly, can } = useAuth()
  if (!feature || !isReadOnly(feature)) return null
  return <Notice tone="amber" icon={<BookOpen size={17} />}><b>Read only: this module is not switched on for your hospital.</b> Everything in it stays open. {HOW[feature]} {PAGES.some((p) => p.feature === feature && p.optional) ? 'Swasthya support can switch it on again.' : can('subscription:manage') && <Link to="/settings?tab=subscription" className="font-semibold underline">Plan and billing</Link>}</Notice>
}
