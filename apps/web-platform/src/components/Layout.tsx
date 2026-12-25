import { Avatar, Button, navGroupCls, navLinkCls, SidebarBrand, sidebarCls, useTheme } from '@hms/ui-web'
import { Activity, BarChart3, Building2, HeartPulse, KeyRound, Landmark, LayoutGrid, Lock, LogOut, Megaphone, Menu, Moon, Receipt, ScrollText, Tag, ShieldCheck, Sun } from 'lucide-react'
import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../auth'

const GROUPS = [
  { title: 'Hospitals', items: [{ to: '/', label: 'Overview', icon: <LayoutGrid size={18} /> }, { to: '/hospitals', label: 'Hospitals', icon: <Building2 size={18} /> }, { to: '/analytics', label: 'Usage', icon: <BarChart3 size={18} /> }, { to: '/announcements', label: 'Announcements', icon: <Megaphone size={18} /> }] },
  { title: 'Money', items: [{ to: '/invoices', label: 'Invoices', icon: <Receipt size={18} /> }, { to: '/offers', label: 'Offers', icon: <Tag size={18} /> }, { to: '/tax', label: 'GST and our details', icon: <Landmark size={18} /> }] },
  { title: 'Running the service', items: [{ to: '/system', label: 'System', icon: <Activity size={18} /> }, { to: '/logs', label: 'System logs', icon: <ScrollText size={18} /> }] },
  { title: 'Access', items: [{ to: '/audit', label: 'Operator audit', icon: <ShieldCheck size={18} /> }, { to: '/security', label: 'Your sign-in', icon: <KeyRound size={18} /> }] },
]

const Sidebar = ({ drawer = false }: { drawer?: boolean }) => (
  <aside aria-label="Main menu" className={drawer ? 'flex h-full w-64 flex-col bg-sidebar px-3 py-5' : sidebarCls}>
    <SidebarBrand icon={<HeartPulse size={19} strokeWidth={2.5} />} sub="Operator console" />
    <nav className="flex flex-1 flex-col gap-5 overflow-y-auto pb-4 [scrollbar-width:thin] [scrollbar-color:#ffffff40_transparent]">
      {GROUPS.map((g) => (
        <div key={g.title}><p className={navGroupCls}>{g.title}</p>
          <ul className="space-y-0.5">{g.items.map((i) => <li key={i.to}><NavLink to={i.to} end={i.to === '/'} className={({ isActive }) => navLinkCls(isActive)}>{i.icon}{i.label}</NavLink></li>)}</ul></div>
      ))}
    </nav>
  </aside>
)
const round = 'grid size-10 place-items-center rounded-xl text-muted outline-none hover:bg-surface hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200'

export default function Layout() {
  const { me, logout, lock } = useAuth(), { pathname } = useLocation(), { isDark, set } = useTheme()
  const [menu, setMenu] = useState(false)
  // Below a laptop's width the menu is a drawer: choosing a page or pressing Escape puts it away.
  useEffect(() => setMenu(false), [pathname])
  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menu])
  return (
    <div className="h-screen overflow-hidden bg-white">
      <a href="#main" className="sr-only z-[90] rounded-xl bg-brand-700 px-4 py-2 font-semibold text-white focus:not-sr-only focus:fixed focus:left-4 focus:top-4">Skip to content</a>
      <div className="flex h-full overflow-hidden bg-white">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col bg-white px-4 pt-3 sm:px-6">
          <header className="flex shrink-0 items-center gap-1.5 border-b border-line pb-3">
            <Button variant="ghost" className="!px-3 lg:hidden" aria-label="Open the menu" onClick={() => setMenu(true)}><Menu size={18} /></Button>
            <div className="ml-auto mr-1 flex min-w-0 items-center gap-2.5"><Avatar name={me?.user.name} /><div className="min-w-0 text-sm leading-tight max-sm:hidden"><p className="truncate font-semibold">{me?.user.name}</p><p className="text-xs text-muted">Swasthya operator</p></div></div>
            <button className={round} onClick={() => set(isDark ? 'light' : 'dark')} aria-label={isDark ? 'Use the light screen' : 'Use the dark screen'} title={isDark ? 'Light screen' : 'Dark screen'}>{isDark ? <Sun size={18} /> : <Moon size={18} />}</button>
            <button className={round} onClick={lock} aria-label="Lock the screen or switch user" title="Lock the screen or switch user"><Lock size={18} /></button>
            <button className={round} onClick={() => void logout()} aria-label="Sign out" title="Sign out"><LogOut size={18} /></button>
          </header>
          <div id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6 pl-px pr-1 pt-6 outline-none"><Outlet /></div>
        </main>
      </div>
      {menu && <div className="fixed inset-0 z-40 flex bg-slate-950/50 lg:hidden" onMouseDown={(e) => { if (e.target === e.currentTarget) setMenu(false) }} onClick={(e) => { if ((e.target as HTMLElement).closest('a')) setMenu(false) }}><Sidebar drawer /></div>}
    </div>
  )
}
