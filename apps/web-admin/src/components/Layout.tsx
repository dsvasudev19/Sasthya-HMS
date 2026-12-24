import clsx from 'clsx'
import {
  Ambulance, BarChart3, BedDouble, Droplet, Download, Gauge, Landmark, Scissors, Siren, Star, UserCog, CalendarCheck, CheckSquare, ClipboardList, Clock, FileText, FlaskConical, HeartPulse, Inbox, LayoutGrid,
  MessageCircle, BookOpen, Building2, ScanLine, Search, Shield, Pill, Receipt, ReceiptIndianRupee, Settings as SettingsIcon, Users, UtensilsCrossed, Video, WalletCards, LogOut, Lock, Menu, Package,
} from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { Navigate, NavLink, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../auth'
import { AccountBanner, ModuleNotice } from './AccountNotices'
import Announcements from './Announcements'
import CommandPalette from './CommandPalette'
import { UnconfirmedSends } from './Money'
import NewAppointmentModal from './NewAppointmentModal'
import NewInvoiceModal from './NewInvoiceModal'
import NewPatientModal from './NewPatientModal'
import NotificationBell from './NotificationBell'
import { ScanButton } from '../lib/scan'
import ThemeToggle from './ThemeToggle'
import Select from './Select'
import { canOpen, PAGE_NEEDS, pageOf } from '../lib/access'
import { Avatar, navGroupCls, navLinkCls, SidebarBrand, sidebarCls } from './ui'

const groups: { title: string; items: { to: string; label: string; icon: ReactNode; feature?: string; /** Not part of any plan: hidden, not offered, where it is off. */ optional?: true }[] }[] = [
  {
    title: 'Front office',
    items: [
      { to: '/', label: 'Workspace', icon: <LayoutGrid size={18} /> },
      { to: '/checkin', label: 'Front desk', icon: <ScanLine size={18} />, feature: 'scan' },
      { to: '/appointments', label: 'Appointments', icon: <CalendarCheck size={18} /> },
      { to: '/patients', label: 'Patients', icon: <Users size={18} /> },
      { to: '/consultations', label: 'Video visits', icon: <Video size={18} />, feature: 'tele' },
      { to: '/patient-requests', label: 'Patient requests', icon: <Inbox size={18} /> },
      { to: '/tasks', label: 'Tasks', icon: <CheckSquare size={18} />, feature: 'tasks' },
    ],
  },
  {
    title: 'Care',
    items: [
      { to: '/emergency', label: 'Emergency', icon: <Siren size={18} />, feature: 'emergency' },
      { to: '/ipd', label: 'Inpatients', icon: <BedDouble size={18} />, feature: 'ipd' },
      { to: '/theatre', label: 'Operation theatre', icon: <Scissors size={18} />, feature: 'ot' },
      { to: '/lab', label: 'Laboratory', icon: <FlaskConical size={18} />, feature: 'lab' },
      { to: '/blood', label: 'Blood bank', icon: <Droplet size={18} />, feature: 'blood_bank', optional: true },
      { to: '/diet', label: 'Diet', icon: <UtensilsCrossed size={18} />, feature: 'diet', optional: true },
      { to: '/ambulance', label: 'Ambulance', icon: <Ambulance size={18} />, feature: 'ambulance', optional: true },
      { to: '/pharmacy', label: 'Pharmacy', icon: <Pill size={18} />, feature: 'pharmacy' },
      { to: '/documents', label: 'Documents', icon: <FileText size={18} />, feature: 'documents' },
    ],
  },
  {
    title: 'Money',
    items: [
      { to: '/billing', label: 'Billing', icon: <Receipt size={18} /> },
      { to: '/packages', label: 'Packages', icon: <Package size={18} /> },
      { to: '/cards', label: 'Health cards', icon: <ClipboardList size={18} /> },
      { to: '/insurance', label: 'Insurance', icon: <Landmark size={18} />, feature: 'insurance' },
    ],
  },
  {
    title: 'Management',
    items: [
      { to: '/executive', label: 'Overview', icon: <Gauge size={18} />, feature: 'reports' },
      { to: '/reports', label: 'Reports', icon: <BarChart3 size={18} />, feature: 'reports' },
      { to: '/exports', label: 'Exports', icon: <Download size={18} />, feature: 'reports' },
      { to: '/staff', label: 'Staff', icon: <UserCog size={18} />, feature: 'workforce' },
      { to: '/payroll', label: 'Payroll', icon: <WalletCards size={18} />, feature: 'payroll', optional: true },
      { to: '/payslips', label: 'My payslips', icon: <ReceiptIndianRupee size={18} />, feature: 'payroll', optional: true },
      { to: '/messages', label: 'Messages', icon: <MessageCircle size={18} />, feature: 'messaging' },
      { to: '/feedback', label: 'Feedback', icon: <Star size={18} />, feature: 'feedback' },
      { to: '/organization', label: 'Organization', icon: <Building2 size={18} /> },
      { to: '/audit', label: 'Audit trail', icon: <Shield size={18} /> },
      { to: '/security', label: 'Security', icon: <Lock size={18} /> },
      { to: '/settings', label: 'Settings', icon: <SettingsIcon size={18} /> },
    ],
  },
]

function Sidebar({ drawer = false }: { drawer?: boolean }) {
  const { can, hasFeature, isReadOnly, me } = useAuth()
  const pharmacyOnly = me?.tenant.kind === 'PHARMACY'
  return (
    <aside aria-label="Main menu" className={drawer ? 'flex h-full w-64 flex-col bg-sidebar px-3 py-5' : sidebarCls}>
      <SidebarBrand icon={<HeartPulse size={19} strokeWidth={2.5} />} sub={pharmacyOnly ? 'Pharmacy' : me?.tenant.name} />
      <nav className="flex flex-1 flex-col gap-5 overflow-y-auto pb-4 [scrollbar-width:thin]">
        {groups.map((g) => {
          const items = g.items.filter((i) => (!pharmacyOnly || i.to === '/settings') && canOpen(i.to, can) && (!i.optional || hasFeature(i.feature!) || isReadOnly(i.feature!)))
          if (items.length === 0) return null
          return (
          <div key={g.title}>
            <p className={navGroupCls}>{g.title}</p>
            <ul className="space-y-0.5">
              {items.map((i) => {
                // A module that holds records is always opened, never replaced by an offer to upgrade.
                const readOnly = !!i.feature && isReadOnly(i.feature)
                const locked = !!i.feature && !hasFeature(i.feature) && !readOnly
                return (
                  <li key={i.to}>
                    <NavLink to={locked ? '/settings?tab=subscription' : i.to} end={i.to === '/'} className={({ isActive }) => navLinkCls(isActive && !locked)}>
                      {i.icon}
                      <span className="flex-1">{i.label}</span>
                      {locked && <span className="inline-flex items-center gap-1 rounded-md bg-amber-400/15 px-1.5 py-0.5 text-xs font-semibold text-amber-300"><Lock size={9} />Upgrade</span>}
                      {readOnly && <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-1.5 py-0.5 text-xs font-semibold text-slate-200"><BookOpen size={9} />Read only</span>}
                    </NavLink>
                  </li>
                )
              })}
            </ul>
          </div>
          )
        })}
      </nav>
    </aside>
  )
}

/** Only appears when the person can work in more than one branch. "All branches" is a combined, read-friendly view. */
export function BranchSwitcher({ className }: { className?: string }) {
  const { me, branchId, setBranchId, can } = useAuth()
  const qc = useQueryClient()
  const list = me?.branches ?? []
  if (list.length < 2) return null
  const options = [...list.map((b) => ({ value: b.id, label: b.name, hint: b.code })), ...(can('branches:all') && list.length > 1 ? [{ value: 'all', label: 'All branches', hint: 'Combined view' }] : [])]
  return (
    <div className={clsx('flex items-center gap-2 rounded-full bg-surface px-3 ring-1 ring-line', className)}>
      <Building2 size={16} className="shrink-0 text-brand-700" />
      <div className="w-44"><Select value={branchId} onChange={(id) => { setBranchId(id); void qc.invalidateQueries() }} options={options} ariaLabel="Branch" className="!border-0 !bg-transparent !px-1 !py-2.5 font-semibold" /></div>
    </div>
  )
}

function Topbar({ onSearch, onMenu }: { onSearch: () => void; onMenu: () => void }) {
  const { me, logout, lock } = useAuth()
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(t)
  }, [])

  return (
    <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-line pb-3">
      <button onClick={onMenu} className="rounded-xl p-2.5 text-ink outline-none ring-1 ring-line hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200 lg:hidden" aria-label="Open the menu"><Menu size={18} /></button>
      <button onClick={onSearch} className="flex min-w-48 flex-1 items-center gap-3 rounded-xl border border-line bg-surface px-4 py-2.5 text-left text-sm text-muted transition hover:border-brand-300 hover:bg-white" aria-label="Search or scan (Ctrl K)">
        <Search size={16} /><span className="flex-1 truncate">Search patients, bills, lab… or scan a code</span><kbd className="hidden rounded-md bg-white px-1.5 py-0.5 text-xs font-semibold ring-1 ring-line sm:block">Ctrl K</kbd>
      </button>
      <BranchSwitcher />
      <div className="hidden items-center gap-2 text-sm text-muted xl:flex">
        <Clock size={15} />
        <span className="font-medium text-ink">{now.toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
      </div>
      <ScanButton />
      <ThemeToggle />
      <NotificationBell />
      <div className="flex items-center gap-3">
        <Avatar name={me?.user.name} />
        <div className="text-sm leading-tight">
          <p className="font-semibold">{me?.user.name}</p>
          <p className="text-xs capitalize text-muted">{me?.user.roles.map((r) => r.toLowerCase().replace(/_/g, ' ')).join(', ')}</p>
        </div>
        <button onClick={lock} className="rounded-xl p-2 text-muted hover:bg-surface hover:text-ink" aria-label="Lock screen or switch user" title="Lock screen or switch user">
          <Lock size={18} />
        </button>
        <button onClick={() => void logout()} className="rounded-xl p-2 text-muted hover:bg-surface hover:text-ink" aria-label="Sign out" title="Sign out">
          <LogOut size={18} />
        </button>
      </div>
    </header>
  )
}

/** The module a page belongs to, from the same list the sidebar is built from. */
const featureOf = (pathname: string) => groups.flatMap((g) => g.items).find((i) => i.feature && (pathname === i.to || pathname.startsWith(`${i.to}/`)))?.feature

/** A page typed in or bookmarked that this person's role does not include. */
function NoAccess() {
  const { pathname } = useLocation()
  const { can } = useAuth()
  const first = Object.keys(PAGE_NEEDS).find((p) => p !== pageOf(pathname) && p !== '/consult' && canOpen(p, can)) ?? '/'
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <Lock className="mx-auto mb-3 text-muted" size={26} />
      <h1 className="text-lg font-semibold">This page is not part of your role</h1>
      <p className="mt-2 text-sm text-muted">If your work needs it, ask your administrator. They can change what your role includes under Settings, Roles.</p>
      <NavLink to={first} className="mt-5 inline-block rounded-xl bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-800">Go to your workspace</NavLink>
    </div>
  )
}

export default function Layout() {
  const { me } = useAuth()
  const { pathname } = useLocation()
  const { can } = useAuth()
  const [palette, setPalette] = useState(false)
  const [menu, setMenu] = useState(false)
  const [creating, setCreating] = useState<null | 'appointment' | 'patient' | 'bill'>(null)

  // On a tablet the menu is a drawer: choosing a page or pressing Escape puts it away.
  useEffect(() => setMenu(false), [pathname])
  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menu])

  // Ctrl or Cmd+K, or "/" outside a text field, opens search from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((p) => !p) }
      else if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setPalette(true) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A standalone pharmacy lives in the pharmacy workspace; only settings are reached from here.
  if (me?.tenant.kind === 'PHARMACY' && !pathname.startsWith('/settings')) return <Navigate to="/pharmacy" replace />
  return (
    <div className="h-screen overflow-hidden bg-white">
      <a href="#main" className="sr-only z-[90] rounded-xl bg-brand-700 px-4 py-2 font-semibold text-white focus:not-sr-only focus:fixed focus:left-4 focus:top-4">Skip to content</a>
      <div className="flex h-full overflow-hidden bg-white">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col bg-white px-4 pb-0 pt-3 sm:px-6">
          <AccountBanner />
          <Announcements />
          <UnconfirmedSends />
          <Topbar onSearch={() => setPalette(true)} onMenu={() => setMenu(true)} />
          <div id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2 pl-px pr-1 pt-6 outline-none">
            <ModuleNotice feature={featureOf(pathname)} />
            {canOpen(pathname, can) ? <Outlet /> : <NoAccess />}
          </div>
        </main>
      </div>
      {menu && <div className="fixed inset-0 z-40 flex bg-slate-950/50 lg:hidden" onMouseDown={(e) => { if (e.target === e.currentTarget) setMenu(false) }} onClick={(e) => { if ((e.target as HTMLElement).closest('a')) setMenu(false) }}><Sidebar drawer /></div>}
      <CommandPalette open={palette} onClose={() => setPalette(false)} onNew={setCreating} />
      {creating === 'appointment' && <NewAppointmentModal onClose={() => setCreating(null)} />}
      {creating === 'patient' && <NewPatientModal onClose={() => setCreating(null)} />}
      {creating === 'bill' && <NewInvoiceModal onClose={() => setCreating(null)} onCreated={() => setCreating(null)} />}
    </div>
  )
}
