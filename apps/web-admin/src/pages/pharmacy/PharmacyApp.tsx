import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowRightLeft, BarChart3, ClipboardList, HandCoins, IndianRupee, LayoutDashboard, Lock, LogOut, Menu, Package, Settings as SettingsIcon, Pill, RotateCcw, ShoppingCart, Truck, Wallet } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom'
import { useAuth } from '../../auth'
import { AccountBanner, ModuleNotice } from '../../components/AccountNotices'
import { BranchSwitcher } from '../../components/Layout'
import { UnconfirmedSends } from '../../components/Money'
import SetupCard from '../../components/SetupCard'
import ThemeToggle from '../../components/ThemeToggle'
import { Avatar, navLinkCls, SidebarBrand, sidebarCls } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import Billing from '../Billing'
import { useAsks } from '../billing/Discounts'
import Credit from './Credit'
import Dashboard from './Dashboard'
import Inventory from './Inventory'
import Pos, { ShiftModal, type ShiftState } from './Pos'
import Purchases from './Purchases'
import Reports from './Reports'
import Receive from './Receive'
import Returns from './Returns'
import Suppliers from './Suppliers'
import Transfers from './Transfers'

/** `trade` pages buy, move or report on stock, so they need the module itself. The others stay open for patients and records. */
const NAV: { to: string; label: string; icon: ReactNode; perm: string; trade?: boolean; /** Only in a pharmacy on its own: a hospital has these under Billing. */ alone?: boolean }[] = [
  { to: '', label: 'Today', icon: <LayoutDashboard size={18} />, perm: 'pharmacy:read' },
  { to: 'pos', label: 'Counter', icon: <ShoppingCart size={18} />, perm: 'pharmacy:pos' },
  { to: 'credit', label: 'Credit', icon: <HandCoins size={18} />, perm: 'pharmacy:pos' },
  { to: 'inventory', label: 'Inventory', icon: <Package size={18} />, perm: 'pharmacy:read' },
  { to: 'purchases', label: 'Purchases', icon: <ClipboardList size={18} />, perm: 'pharmacy:purchase', trade: true },
  { to: 'suppliers', label: 'Suppliers', icon: <Truck size={18} />, perm: 'pharmacy:purchase', trade: true },
  { to: 'returns', label: 'Returns', icon: <RotateCcw size={18} />, perm: 'pharmacy:returns' },
  { to: 'transfers', label: 'Transfers', icon: <ArrowRightLeft size={18} />, perm: 'pharmacy:transfer', trade: true },
  { to: 'money', label: 'Money', icon: <IndianRupee size={18} />, perm: 'billing:close', alone: true },
  { to: 'reports', label: 'Reports', icon: <BarChart3 size={18} />, perm: 'pharmacy:reports', trade: true },
]

/** The pharmacy has its own full-screen workspace: counter, stock, buying, returns and reports in one place. */
export default function PharmacyApp() {
  const { me, can, logout, lock, hasFeature, isReadOnly } = useAuth()
  const [closing, setClosing] = useState(false)
  const [menu, setMenu] = useState(false)
  const shift = useQuery({ queryKey: ['pos-shift'], queryFn: () => api<ShiftState>('/pos/shift'), enabled: can('pharmacy:pos') })
  const alone = me?.tenant.kind === 'PHARMACY'
  const asks = useAsks(can('billing:discount_approve'))
  const waiting = asks.data?.filter((a) => !a.mine).length ?? 0
  const items = NAV.filter((n) => can(n.perm) && (!n.trade || hasFeature('pharmacy')) && (!n.alone || alone))
  const allowed = (to: string) => items.some((n) => n.to === to)
  const { pathname } = useLocation()
  useEffect(() => setMenu(false), [pathname])
  if (!hasFeature('pharmacy') && !isReadOnly('pharmacy')) return <Navigate to="/settings?tab=subscription" replace />
  if (items.length === 0) return <Navigate to="/" replace />

  const side = (drawer: boolean) => (
    <aside aria-label="Pharmacy menu" className={drawer ? 'flex h-full w-64 flex-col bg-sidebar px-3 py-5' : sidebarCls}>
      <SidebarBrand icon={<Pill size={19} strokeWidth={2.5} />} sub="Pharmacy" />
      <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto">
        {items.map((n) => (
          <NavLink key={n.to} to={n.to === '' ? '/pharmacy' : `/pharmacy/${n.to}`} end={n.to === ''} className={({ isActive }) => navLinkCls(isActive)}>
            {n.icon}<span>{n.label}</span>
          </NavLink>
        ))}
      </nav>
      {me?.tenant.kind === 'PHARMACY'
        ? can('team:manage', 'settings:write') && <NavLink to={can('settings:write') ? '/settings' : '/staff'} className={() => navLinkCls(false)}><SettingsIcon size={18} /> Staff and settings</NavLink>
        : <NavLink to="/" className={() => navLinkCls(false)}><ArrowLeft size={18} /> Back to hospital</NavLink>}
    </aside>
  )

  return (
    <div className="h-screen overflow-hidden bg-white">
      <div className="flex h-full overflow-hidden">
        {side(false)}
        <main id="main" tabIndex={-1} className="flex min-w-0 flex-1 flex-col bg-white px-4 pb-0 pt-3 sm:px-6">
          <AccountBanner />
          <ModuleNotice feature="pharmacy" />
          <UnconfirmedSends />
          <header className="mb-4 flex shrink-0 flex-wrap items-center gap-2 border-b border-line pb-3">
            <button onClick={() => setMenu(true)} className="rounded-xl p-2.5 text-ink outline-none ring-1 ring-line hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200 lg:hidden" aria-label="Open the menu"><Menu size={18} /></button>
            <div className="mr-auto min-w-0"><p className="truncate text-sm font-semibold">{me?.tenant.name}</p><p className="text-xs text-muted">Pharmacy workspace</p></div>
            <BranchSwitcher />
            <ThemeToggle />
            {waiting > 0 && <NavLink to={alone ? '/pharmacy/money?tab=discounts' : '/billing?tab=discounts'} className="rounded-xl bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-800 ring-1 ring-amber-300 hover:bg-amber-100">{waiting} discount{waiting > 1 ? 's' : ''} to approve</NavLink>}
            {can('pharmacy:pos') && shift.data && (
              shift.data.shift
                ? <button onClick={() => setClosing(true)} className="flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold outline-none ring-1 ring-line hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200" title={`${shift.data.sales} sales in this shift`}><Wallet size={14} className="text-brand-700" />Drawer {rupees(shift.data.expectedCashPaise)}<span className="text-brand-700">Close shift</span></button>
                : <span className="rounded-xl bg-surface px-3.5 py-2 text-xs font-medium text-muted ring-1 ring-line">No shift open</span>
            )}
            <div className="flex items-center gap-2"><Avatar name={me?.user.name} className="size-9 text-xs" /><span className="hidden text-sm font-semibold xl:block">{me?.user.name}</span>
              <button onClick={lock} className="rounded-full p-2 text-muted hover:bg-surface hover:text-ink" aria-label="Lock screen or switch user" title="Lock screen or switch user"><Lock size={17} /></button>
              <button onClick={() => void logout()} className="rounded-full p-2 text-muted hover:bg-surface hover:text-ink" aria-label="Sign out"><LogOut size={17} /></button></div>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2 pr-1">
            <Routes>
              <Route index element={can('pharmacy:read') ? <>{alone && <div className="mb-5 empty:hidden"><SetupCard /></div>}<Dashboard /></> : <Navigate to="pos" replace />} />
              <Route path="pos" element={<Pos />} />
              <Route path="credit" element={allowed('credit') ? <Credit /> : <Navigate to="/pharmacy" replace />} />
              <Route path="inventory" element={allowed('inventory') ? <Inventory /> : <Navigate to="/pharmacy" replace />} />
              <Route path="purchases" element={allowed('purchases') ? <Purchases /> : <Navigate to="/pharmacy" replace />} />
              <Route path="purchases/receive" element={allowed('purchases') ? <Receive /> : <Navigate to="/pharmacy" replace />} />
              <Route path="suppliers" element={allowed('suppliers') ? <Suppliers /> : <Navigate to="/pharmacy" replace />} />
              <Route path="returns" element={allowed('returns') ? <Returns /> : <Navigate to="/pharmacy" replace />} />
              <Route path="transfers" element={allowed('transfers') ? <Transfers /> : <Navigate to="/pharmacy" replace />} />
              <Route path="money" element={allowed('money') ? <Billing pharmacy /> : <Navigate to="/pharmacy" replace />} />
              <Route path="reports" element={allowed('reports') ? <Reports /> : <Navigate to="/pharmacy" replace />} />
              <Route path="*" element={<Navigate to="/pharmacy" replace />} />
            </Routes>
          </div>
        </main>
      </div>
      {menu && <div className="fixed inset-0 z-40 flex bg-slate-950/50 lg:hidden" onMouseDown={(e) => { if (e.target === e.currentTarget) setMenu(false) }} onClick={(e) => { if ((e.target as HTMLElement).closest('a')) setMenu(false) }} onKeyDown={(e) => { if (e.key === 'Escape') setMenu(false) }}>{side(true)}</div>}
      {closing && shift.data?.shift && <ShiftModal mode="close" state={shift.data} onClose={() => setClosing(false)} />}
    </div>
  )
}
