import { ScanLine, ShoppingCart } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import ButtonLink from '../components/ButtonLink'
import SetupCard from '../components/SetupCard'
import { Tabs } from '../components/States'
import { PageHeader } from '../components/ui'
import { useMenu } from '../lib/nav'
import { VIEW_LABEL, viewsFor, type View } from '../lib/workspace'
import CheckIn from './CheckIn'
import DoctorToday, { CallNext } from './today/Doctor'
import InsuranceToday from './today/Insurance'
import LabToday from './today/Lab'
import ManageToday from './today/Manage'
import NurseToday from './today/Nurse'
import { Attention, MyTasks } from './today/parts'
import PharmacyToday from './today/Pharmacy'

/** For work that has no screen of its own, such as the kitchen or the scan room: the person's pages, then what waits for them. */
function GeneralToday() {
  const pages = useMenu().flatMap((g) => g.items).filter((i) => i.as === 'open' && i.to !== '/' && i.to !== '/tasks')
  return (
    <div className="space-y-5">
      {pages.length > 0 && <nav aria-label="Your pages" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {pages.map((i) => <Link key={i.to} to={i.to} className="flex items-center gap-3 rounded-2xl border border-line bg-white p-4 text-sm font-semibold shadow-sm outline-none transition hover:border-brand-300 focus-visible:ring-4 focus-visible:ring-brand-200"><span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">{i.icon}</span>{i.label}</Link>)}
      </nav>}
      <div className="grid gap-5 lg:grid-cols-2"><Attention /><MyTasks /></div>
    </div>
  )
}

const SCREEN: Record<View, () => React.JSX.Element> = { doctor: DoctorToday, manage: ManageToday, desk: () => <CheckIn part />, nurse: NurseToday, lab: LabToday, pharmacy: PharmacyToday, insurance: InsuranceToday, general: GeneralToday }

/** The first page after signing in. It is the page of the person's own work, so nobody starts the day by looking for it. */
export default function Workspace() {
  const { me, can, branch, branchId, hasFeature } = useAuth()
  const views = viewsFor({ roles: me?.user.roles ?? [], can, has: hasFeature })
  const [picked, setPicked] = useState<View | null>(null), view = picked && views.includes(picked) ? picked : views[0]!
  // The front desk is a page of its own, with its own heading.
  if (views.length === 1 && view === 'desk') return <CheckIn />
  const hour = Number(new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })), first = me?.user.name?.replace(/^Dr\.?\s+/i, '').split(' ')[0]
  const Screen = SCREEN[view]
  return (
    <div className="pb-6">
      <PageHeader title={`${hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}${first ? `, ${first}` : ''}`} sub={`${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })} · ${branchId === 'all' ? 'All branches' : branch?.name ?? me?.tenant.name}`}>
        {view === 'doctor' && <CallNext />}
        {view === 'manage' && can('appointments:write') && <ButtonLink to="/checkin" variant="ghost"><ScanLine size={16} /> Front desk</ButtonLink>}
        {view === 'pharmacy' && can('pharmacy:pos') && <ButtonLink to="/pharmacy/pos"><ShoppingCart size={16} /> Open the counter</ButtonLink>}
      </PageHeader>
      <div className="mb-5 empty:hidden"><SetupCard /></div>
      {views.length > 1 && <div className="mb-5"><Tabs value={view} onChange={setPicked} tabs={views.map((v) => ({ key: v, label: VIEW_LABEL[v] }))} /></div>}
      <Screen />
    </div>
  )
}
