import { Empty, PageHeader } from '@hms/ui-web'
import clsx from 'clsx'
import type { ComponentType } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import Select from '../components/Select'
import Abdm from './settings/Abdm'
import Branches from './settings/Branches'
import CardPlans from './settings/CardPlans'
import Doctors from './settings/Doctors'
import InternetCuts from './settings/InternetCuts'
import MoneyLimits from './settings/MoneyLimits'
import Plan from './settings/Plan'
import PriceList from './settings/PriceList'
import { Details, PharmacyDetails, Tax } from './settings/Profile'
import Records from './settings/Records'
import SafetyRules from './settings/SafetyRules'
import SignInRules from './settings/SignInRules'
import VisitFields from './settings/VisitFields'

interface Page { k: string; label: string; perm: string; sub: string; view: ComponentType; /** Nothing a shop without doctors needs. */ hospital?: boolean; /** Only where Swasthya has switched it on. */ feature?: string }
const GROUPS: { title: string; pages: Page[] }[] = [
  { title: 'Your hospital', pages: [
    { k: 'profile', label: 'Name and address', perm: 'settings:write', sub: 'Printed at the top of bills, receipts, prescriptions and reports.', view: Details },
    { k: 'branches', label: 'Branches', perm: 'branches:manage', sub: 'Each branch has its own appointments, bills, stock and daily closing.', view: Branches },
    { k: 'doctors', label: 'Doctors and hours', perm: 'doctors:manage', sub: 'Fees, weekly hours and leave. Patients can book only the free times that remain.', view: Doctors, hospital: true },
    { k: 'fields', label: 'Visit note fields', perm: 'doctors:manage', sub: 'Your own fields in the visit note for each speciality: a number, a choice, words or a date.', view: VisitFields, hospital: true },
  ] },
  { title: 'Money', pages: [
    { k: 'card-plans', label: 'Health card plans', perm: 'billing:close', sub: 'What patients can buy: the price, how long it lasts and how many visits are free.', view: CardPlans, feature: 'cards' },
      { k: 'prices', label: 'Price list', perm: 'billing:close', sub: 'What the desk, doctors and nurses pick from, each with its price and its GST.', view: PriceList },
    { k: 'tax', label: 'GST', perm: 'settings:write', sub: 'Decides whether a bill is a tax invoice, a bill of supply or a receipt, and what it must show.', view: Tax },
    { k: 'money', label: 'Money limits', perm: 'billing:close', sub: 'The largest discount each role may give, how much cash may be taken, and what you aim to collect.', view: MoneyLimits },
  ] },
  { title: 'Medicines', pages: [
    { k: 'licence', label: 'Pharmacy licence', perm: 'settings:write', sub: 'The law asks for these on every medicine bill.', view: PharmacyDetails },
    { k: 'safety', label: 'Medicine safety', perm: 'clinical:safety', sub: 'Interactions your hospital wants doctors and pharmacists warned about.', view: SafetyRules },
  ] },
  { title: 'Access and records', pages: [
    { k: 'signin', label: 'Sign-in rules', perm: 'security:manage', sub: 'When an unused screen locks, and whether everyone needs two-step sign-in.', view: SignInRules },
    { k: 'offline', label: 'Internet cuts', perm: 'offline:manage', sub: 'Which computers can go on with arrivals, vitals and medicine sales when there is no connection.', view: InternetCuts },
    { k: 'records', label: 'Download records', perm: 'patients:export', sub: 'Everything the hospital holds, as spreadsheets.', view: Records },
    { k: 'abdm', label: 'ABDM', perm: 'abdm:read', sub: 'Your registration with the national health record network.', view: Abdm, hospital: true, feature: 'abdm' },
  ] },
  { title: 'Swasthya', pages: [{ k: 'subscription', label: 'Plan and invoices', perm: 'team:manage', sub: 'What you use, what it costs and what is due.', view: Plan }] },
]
/** Where the parts that used to be here have gone. */
const MOVED: Record<string, string> = { team: '/staff', roles: '/staff?tab=roles', policies: '/staff?tab=policies' }

/** How the hospital is set up. People and what they may do are under Staff. */
export default function Settings() {
  const [params] = useSearchParams()
  const nav = useNavigate()
  const { can, me, hasFeature } = useAuth()
  const asked = params.get('tab') ?? ''
  if (MOVED[asked]) return <Navigate to={MOVED[asked]} replace />
  const shop = me?.tenant.kind === 'PHARMACY'
  const groups = GROUPS.map((g) => ({ ...g, pages: g.pages.filter((p) => can(p.perm) && !(shop && p.hospital) && (!p.feature || hasFeature(p.feature))) })).filter((g) => g.pages.length > 0)
  const pages = groups.flatMap((g) => g.pages)
  const page = pages.find((p) => p.k === asked) ?? pages[0]
  if (!page) return <Empty>You do not have access to any settings.</Empty>
  const View = page.view
  return (
    <div className="gap-8 pb-6 xl:flex">
      <nav aria-label="Settings" className="hidden w-52 shrink-0 space-y-5 xl:block">
        {groups.map((g) => (
          <div key={g.title}><p className="mb-1 px-3 text-xs font-semibold text-muted">{g.title}</p>
            <ul className="space-y-0.5">{g.pages.map((p) => <li key={p.k}><Link to={`/settings?tab=${p.k}`} aria-current={p === page ? 'page' : undefined} className={clsx('block rounded-lg px-3 py-2 text-sm font-medium outline-none focus-visible:ring-4 focus-visible:ring-brand-200', p === page ? 'bg-brand-50 text-brand-800' : 'text-muted hover:bg-surface hover:text-ink')}>{p.label}</Link></li>)}</ul></div>
        ))}
      </nav>
      <div className="min-w-0 flex-1">
        <div className="mb-4 max-w-xs xl:hidden"><Select ariaLabel="Settings page" value={page.k} onChange={(k) => nav(`/settings?tab=${k}`)} options={pages.map((p) => ({ value: p.k, label: p.label }))} /></div>
        <PageHeader title={page.label} sub={page.sub} />
        <View key={page.k} />
      </div>
    </div>
  )
}
