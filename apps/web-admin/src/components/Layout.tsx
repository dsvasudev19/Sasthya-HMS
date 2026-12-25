import clsx from 'clsx'
import { BookOpen, Building2, HeartPulse, KeyRound, Lock, LogOut, Menu, ReceiptIndianRupee, Search, Type } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../auth'
import { AccountBanner, ModuleNotice } from './AccountNotices'
import Announcements from './Announcements'
import { useAsk } from './Ask'
import CommandPalette from './CommandPalette'
import Floating from './Floating'
import { UnconfirmedSends } from './Money'
import NewAppointmentModal from './NewAppointmentModal'
import NewInvoiceModal from './NewInvoiceModal'
import NewPatientModal from './NewPatientModal'
import { OfflineBar } from './OfflineBar'
import NotificationBell from './NotificationBell'
import { ScanButton } from '../lib/scan'
import { useLargeText, ThemeItem } from './ThemeToggle'
import Select from './Select'
import { canOpen } from '../lib/access'
import { moneyUser, useOrphans } from '../lib/money'
import { Waiting } from '../lib/page'
import { featureOf, PHARMACY_PAGES, useMenu } from '../lib/nav'
import { roleName } from '@hms/ui-web'
import { Avatar, navGroupCls, navLinkCls, SidebarBrand, sidebarCls } from './ui'

function Sidebar({ drawer = false }: { drawer?: boolean }) {
  const { me } = useAuth()
  const menu = useMenu().map((g) => ({ ...g, items: g.items.filter((i) => !i.aside) })).filter((g) => g.items.length > 0)
  return (
    <aside aria-label="Main menu" className={drawer ? 'flex h-full w-72 max-w-[85vw] flex-col bg-sidebar px-3 py-5' : sidebarCls}>
      <SidebarBrand icon={<HeartPulse size={19} strokeWidth={2.5} />} sub={me?.tenant.kind === 'PHARMACY' ? 'Pharmacy' : me?.tenant.name} />
      <nav className="flex flex-1 flex-col gap-5 overflow-y-auto pb-4 [scrollbar-width:thin] [scrollbar-color:#ffffff40_transparent]">
        {menu.map((g) => (
          <div key={g.title}>
            <p className={navGroupCls}>{g.title}</p>
            <ul className="space-y-0.5">
              {g.items.map((i) => (
                <li key={i.to}>
                  {/* A module that holds records is always opened, never replaced by an offer to upgrade. */}
                  <NavLink to={i.as === 'upgrade' ? '/settings?tab=subscription' : i.to} end={i.to === '/'} className={({ isActive }) => navLinkCls(isActive && i.as !== 'upgrade')}>
                    {i.icon}
                    <span className="flex-1">{i.label}</span>
                    {i.as === 'upgrade' && <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-1.5 py-0.5 text-xs font-medium text-sidebar-text">Not in plan</span>}
                    {i.as === 'read-only' && <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-1.5 py-0.5 text-xs font-medium text-sidebar-text"><BookOpen size={10} />Read only</span>}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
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
    <div className={clsx('flex items-center gap-2 rounded-xl bg-surface px-3 ring-1 ring-line', className)}>
      <Building2 size={16} className="shrink-0 text-brand-700" />
      <div className="min-w-0 flex-1 md:w-44"><Select value={branchId} onChange={(id) => { setBranchId(id); void qc.invalidateQueries() }} options={options} ariaLabel="Branch" className="!border-0 !bg-transparent !px-1 !py-2.5 font-semibold" /></div>
    </div>
  )
}

const itemCls = 'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm outline-none hover:bg-surface focus-visible:bg-surface'
/** The person who is signed in, and what is about them rather than about the hospital: their sign-in, how the screen looks, locking and leaving. */
export function PersonMenu() {
  const { me, logout, lock, hasFeature, isReadOnly } = useAuth(), ask = useAsk(), unsure = useOrphans()
  // A payment that got no answer can only be settled by the person who sent it, on this screen.
  const signOut = async () => { if (unsure.length === 0 || (await ask({ title: 'Sign out now?', body: 'Something you saved was not confirmed yet. Settle it first with the notice at the top of the page, or check the bill after you sign in again.', yes: 'Sign out', danger: true })) !== null) { moneyUser(''); await logout() } }
  const [open, setOpen] = useState(false)
  const [large, setLarge] = useLargeText()
  const btn = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useEffect(() => { if (open) requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[role^=menuitem]')?.focus()) }, [open])
  const roles = me?.user.roles.map(roleName).join(', ')
  const move = (d: number) => { const all = Array.from(box.current?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? []); all[(all.indexOf(document.activeElement as HTMLElement) + d + all.length) % all.length]?.focus() }
  return (
    <>
      <button ref={btn} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center gap-2.5 rounded-xl p-1 outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200 xl:pr-3">
        <Avatar name={me?.user.name} className="size-9" /><span className="sr-only">Your menu:</span><span className="sr-only xl:hidden">{me?.user.name}, {roles}</span>
        <span className="hidden max-w-44 text-left text-sm leading-tight xl:block"><span className="block truncate font-semibold">{me?.user.name}</span><span className="block truncate text-xs text-muted">{roles}</span></span>
      </button>
      <Floating anchor={btn} open={open} onClose={close} minWidth={260} maxHeight={420}>
        <div ref={box} role="menu" aria-label="Your menu" onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); move(1) } else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) } else if (e.key === 'Tab') { close(); btn.current?.focus() } }}>
          <div className="px-3 pb-2 pt-1.5"><p className="truncate text-sm font-semibold">{me?.user.name}</p><p className="truncate text-xs text-muted">{roles}</p>{me?.user.signInAs && <p className="truncate text-xs text-muted">Signs in as {me.user.signInAs}</p>}</div>
          <div className="border-t border-line pt-1">
            <Link role="menuitem" to="/security" onClick={close} className={itemCls}><KeyRound size={17} className="text-muted" />My sign-in and password</Link>
            {(hasFeature('payroll') || isReadOnly('payroll')) && <Link role="menuitem" to="/payslips" onClick={close} className={itemCls}><ReceiptIndianRupee size={17} className="text-muted" />My payslips</Link>}
            <ThemeItem className={itemCls} />
            <button type="button" role="menuitemcheckbox" aria-checked={large} onClick={() => setLarge(!large)} className={itemCls}><Type size={17} className="text-muted" /><span className="flex-1">Larger text</span><span className="text-xs text-muted">{large ? 'On' : 'Off'}</span></button>
          </div>
          <div className="mt-1 border-t border-line pt-1">
            <button type="button" role="menuitem" onClick={() => { close(); lock() }} className={itemCls}><Lock size={17} className="text-muted" /><span><span className="block">Lock screen or switch user</span><span className="block text-xs text-muted">What is on the screen stays</span></span></button>
            <button type="button" role="menuitem" onClick={() => { close(); void signOut() }} className={itemCls}><LogOut size={17} className="text-muted" />Sign out</button>
          </div>
        </div>
      </Floating>
    </>
  )
}

function Topbar({ onSearch, onMenu }: { onSearch: () => void; onMenu: () => void }) {
  return (
    <header className="flex shrink-0 items-center gap-2 border-b border-line pb-3 sm:gap-3">
      <button onClick={onMenu} className="rounded-xl p-2.5 text-ink outline-none ring-1 ring-line hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200 lg:hidden" aria-label="Open the menu"><Menu size={18} /></button>
      <button onClick={onSearch} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-left text-sm text-muted outline-none transition hover:border-brand-300 hover:bg-white focus-visible:ring-4 focus-visible:ring-brand-200 lg:max-w-2xl" aria-keyshortcuts="Control+K /">
        <Search size={16} className="shrink-0" /><span className="flex-1 truncate">Find a patient, bill or page</span><kbd aria-hidden className="hidden rounded-md bg-white px-1.5 py-0.5 text-xs font-semibold ring-1 ring-line md:block">Ctrl K</kbd>
      </button>
      <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
        <BranchSwitcher className="hidden md:flex" />
        <ScanButton />
        <NotificationBell />
        <PersonMenu />
      </div>
    </header>
  )
}

/** A page typed in or bookmarked that this person's role does not include. */
function NoAccess() {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <Lock className="mx-auto mb-3 text-muted" size={26} />
      <h1 className="text-lg font-semibold">This page is not part of your role</h1>
      <p className="mt-2 text-sm text-muted">If your work needs it, ask your administrator. They can change what your role includes under Staff, Roles.</p>
      <Link to="/" className="mt-5 inline-block rounded-xl bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-800">Go to your first page</Link>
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

  // A standalone pharmacy lives in the pharmacy workspace; only staff, sign-in and settings are reached from here.
  if (me?.tenant.kind === 'PHARMACY' && !PHARMACY_PAGES.some((p) => pathname.startsWith(p))) return <Navigate to="/pharmacy" replace />
  return (
    <div className="h-screen overflow-hidden bg-white">
      <a href="#main" className="sr-only z-[90] rounded-xl bg-brand-700 px-4 py-2 font-semibold text-white focus:not-sr-only focus:fixed focus:left-4 focus:top-4">Skip to content</a>
      <div className="flex h-full overflow-hidden bg-white">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col bg-white px-3 pb-0 pt-3 sm:px-6">
          <AccountBanner />
          <Announcements />
          <UnconfirmedSends />
          <OfflineBar />
          <Topbar onSearch={() => setPalette(true)} onMenu={() => setMenu(true)} />
          <div id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2 pl-px pr-1 pt-6 outline-none">
            <BranchSwitcher className="mb-4 md:hidden" />
            <ModuleNotice feature={featureOf(pathname)} />
            {canOpen(pathname, can) ? <Waiting at={pathname}><Outlet /></Waiting> : <NoAccess />}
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
