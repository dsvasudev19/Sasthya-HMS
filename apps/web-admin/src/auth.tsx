import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { IdleWarning, LockScreen, tabChannel, toast, useIdle, type LockReason } from '@hms/ui-web'
import { api, ApiError, refreshSession, session, whoKey } from './lib/api'
import { forgetDrafts } from './lib/drafts'
import { moneyUser } from './lib/money'
import { offlineNow, signedOut } from './offline/engine'
import { draftUser, flushDrafts, resumeDrafts } from './lib/visitDraft'

export interface Tenant {
  id: string
  name: string
  kind: 'HOSPITAL' | 'CLINIC' | 'PHARMACY'
  plan: 'PAY_PER_PATIENT' | 'STARTER' | 'UNLIMITED'
  status: 'TRIAL' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED'
  trialEndsAt: string | null
  suspendedReason: string | null
  /** Set on a closed account: until when its records can still be read and downloaded. */
  handoverUntil: string | null
  features: string[]
  /** Modules that are off but hold records: they can be opened, and care under way in them finished. */
  readOnlyFeatures: string[]
  /** Made-up data for showing the product: every screen says so. */
  demo?: boolean
}
export interface Branch { id: string; code: string; name: string }
export interface Me {
  user: { id: string; name: string | null; role: string; roles: string[]; /** The number or email this person signs in with. */ signInAs?: string | null }
  tenant: Tenant
  /** What this installation is connected to. Something that needs a missing one says so instead of being offered. */
  services?: { messages: boolean; whatsapp: boolean; email: boolean; push: boolean; payments: boolean; video: boolean; freeText: boolean }
  permissions: string[]
  branches: Branch[]
  mustChangePassword: boolean
  security?: { mfaEnabled: boolean; mfaRequired: boolean }
  /** How long the hospital lets a screen sit unused. The server ends the session by itself after this. */
  idleMinutes?: number
}
export interface HospitalChoice { tenantId: string; name: string; roles: string[] }

/** Same matching rule as the server: '*' is everything, 'group:*' is a whole area, otherwise an exact key. */
export const grants = (granted: string[], wanted: string) =>
  granted.some((g) => g === '*' || g === wanted || (g.endsWith(':*') && wanted.startsWith(g.slice(0, -1))))

interface AuthState {
  me: Me | null
  loading: boolean
  /** Returns the hospitals to choose from when the account belongs to several. */
  login: (email: string, password: string, tenantId?: string) => Promise<HospitalChoice[] | { challenge: string } | null>
  completeMfa: (challenge: string, code: string) => Promise<void>
  apply: (r: Me & { token: string }) => void
  logout: () => Promise<void>
  /** Covers the screen and ends the session, keeping what is on it for the same person to come back to. */
  lock: () => void
  /** True when the signed-in user holds at least one of these permissions. Hiding a button is a courtesy; the server enforces it. */
  can: (...permissions: string[]) => boolean
  hasFeature: (f: string) => boolean
  isReadOnly: (f: string) => boolean
  /** Whether new, planned work can be started now: the account is in good standing and the module is on. The server decides; this only spares people a refused form. */
  canStart: (f?: string) => boolean
  branch: Branch | null
  /** 'all' means a combined view across every branch the user may see. */
  branchId: string
  setBranchId: (id: string) => void
}

const Ctx = createContext<AuthState | null>(null)
const tabs = tabChannel('hms-session')
const contactOf = (v: string) => (v.includes('@') ? { email: v.trim().toLowerCase() } : { phone: v.trim() })
const KEY = 'hms.branch'
const read = () => { try { return localStorage.getItem(KEY) } catch { return null } }
const write = (v: string) => { try { localStorage.setItem(KEY, v) } catch { /* private mode */ } }

/** Leaves nothing of this person behind for the next one at the same computer: kept drafts go, and loading the app afresh empties everything it had in memory. */
function leave(to = '/login') {
  forgetDrafts(); draftUser(null)
  // What was stored for an internet cut goes too, before the page does.
  void Promise.race([signedOut(), new Promise((r) => setTimeout(r, 1500))]).finally(() => window.location.assign(to))
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null)
  const [loading, setLoading] = useState(true)
  const [branchId, setBranch] = useState<string>('')
  const [locked, setLocked] = useState<LockReason | null>(null)
  const meRef = useRef<Me | null>(null)
  meRef.current = me
  const lockedRef = useRef(false)

  const choose = useCallback((branches: Branch[], perms: string[], preferred: string | null) => {
    const all = grants(perms, 'branches:all') && branches.length > 1
    const next = preferred === 'all' && all ? 'all' : branches.find((b) => b.id === preferred)?.id ?? branches[0]?.id ?? ''
    session.setBranch(next || null)
    setBranch(next)
  }, [])

  const apply = useCallback((r: Me & { token: string }) => {
    session.setToken(r.token)
    moneyUser(r.user.id)
    draftUser(r.user.id)
    const next: Me = { user: r.user, tenant: r.tenant, services: r.services, permissions: r.permissions ?? [], branches: r.branches ?? [], mustChangePassword: r.mustChangePassword, security: r.security, idleMinutes: r.idleMinutes }
    if (meRef.current && whoKey(meRef.current) !== whoKey(next)) forgetDrafts()
    session.show(whoKey(next))
    session.setLocked(false)
    session.noteIdle(false)
    lockedRef.current = false
    setLocked(null)
    resumeDrafts()
    setMe(next)
    choose(next.branches, next.permissions, read())
  }, [choose])

  /** Puts the cover on. The page underneath stays as it was; the token is dropped here and, unless the server already did it, the session is ended there. */
  const cover = useCallback((why: LockReason, tellServer: boolean, tellTabs: boolean) => {
    if (!meRef.current || lockedRef.current) return
    lockedRef.current = true
    if (tellServer) void api('/auth/logout', { method: 'POST', body: '{}' }).catch(() => undefined)
    if (tellTabs) tabs.send({ type: 'locked', why })
    session.setToken(null)
    session.setLocked(true)
    session.noteIdle(why === 'idle')
    setLocked(why)
  }, [])

  useEffect(() => {
    session.onLost((idle) => cover(idle ? 'idle' : 'ended', false, false))
    refreshSession<Me & { token: string }>().then((r) => { if (r) apply(r) }).finally(() => setLoading(false))
  }, [apply, cover])

  // A computer kept ready that finds its connection again carries on with the session it had, so that what waits is sent without anybody pressing anything.
  useEffect(() => {
    const back = () => { if (!meRef.current) void refreshSession<Me & { token: string }>().then((r) => { if (r) apply(r) }) }
    window.addEventListener('hms:online', back)
    return () => window.removeEventListener('hms:online', back)
  }, [apply])
  // The cover needs the server to take it off. In a cut, a computer kept ready goes to its own PIN instead.
  useEffect(() => { if (locked && offlineNow().ready && offlineNow().reach === 'offline') window.location.assign('/offline') }, [locked])

  // Tabs share one sign-in: locking, signing out or signing in on one of them applies to all.
  useEffect(() => tabs.listen((m) => {
    if (m.type === 'locked') cover(m.why, false, false)
    if (m.type === 'signed-out' && meRef.current) leave()
    if (m.type === 'signed-in') {
      if (meRef.current && whoKey(meRef.current) !== m.who) return leave('/')
      session.setLocked(false)
      void refreshSession<Me & { token: string }>().then((r) => { if (r) apply(r); else session.setLocked(lockedRef.current) })
    }
  }), [apply, cover])

  // Settings pages dispatch this after changing branches or roles, so the switcher and menus stay current.
  useEffect(() => {
    const reload = () => { api<Omit<Me, never>>('/me').then((r) => { setMe(r); choose(r.branches, r.permissions, read()) }).catch(() => undefined) }
    window.addEventListener('hms:refresh-me', reload)
    return () => window.removeEventListener('hms:refresh-me', reload)
  }, [choose])

  const report = useCallback(() => { void api('/auth/activity', { method: 'POST', body: '{}' }).catch(() => undefined) }, []) // a session that is over locks the screen by itself (see onLost)
  const lock = useCallback(() => cover('locked', true, true), [cover])
  const { secondsLeft, stay } = useIdle({ on: !!me && !locked, limitMinutes: me?.idleMinutes ?? 15, channel: tabs, report, onIdle: () => cover('idle', true, true) })

  const login = useCallback(async (email: string, password: string, tenantId?: string) => {
    try {
      const payload = { ...contactOf(email), password, tenantId }
      const r = await api<(Me & { token: string }) | { mfaRequired: true; challenge: string }>('/auth/login', { method: 'POST', body: JSON.stringify(payload) })
      if ('mfaRequired' in r) return { challenge: r.challenge }
      apply(r)
      tabs.send({ type: 'signed-in', who: whoKey(r) })
      return null
    } catch (e) {
      if (e instanceof ApiError && e.status === 300) return (e.body?.['choose'] as HospitalChoice[]) ?? []
      throw e
    }
  }, [apply])

  const completeMfa = useCallback(async (challenge: string, code: string) => {
    const r = await api<Me & { token: string }>('/auth/login/mfa', { method: 'POST', body: JSON.stringify({ challenge, code }) })
    apply(r)
    tabs.send({ type: 'signed-in', who: whoKey(r) })
  }, [apply])

  const askedAt = useRef(0)
  const logout = useCallback(async () => {
    // Visit notes that could not be saved are lost with the sign-in, so the first press says so and the second one means it.
    if (!(await flushDrafts()) && Date.now() - askedAt.current > 15_000) { askedAt.current = Date.now(); toast('Notes of a visit are not saved yet, because the connection is down or they need your answer. Open the visit to finish, or press Sign out again to lose them.', 'bad'); return }
    draftUser(null)
    await api('/auth/logout', { method: 'POST', body: '{}' }).catch(() => undefined)
    session.setToken(null)
    session.setBranch(null)
    session.show(null)
    tabs.send({ type: 'signed-out' })
    leave()
  }, [])

  const value = useMemo<AuthState>(() => ({
    me, loading, login, completeMfa, apply, logout, lock,
    can: (...permissions) => !!me && permissions.some((p) => grants(me.permissions, p)),
    hasFeature: (f) => !!me?.tenant.features.includes(f),
    isReadOnly: (f) => !!me && !me.tenant.features.includes(f) && me.tenant.readOnlyFeatures.includes(f),
    canStart: (f) => !!me && me.tenant.status !== 'SUSPENDED' && me.tenant.status !== 'CLOSED' && !(me.tenant.status === 'TRIAL' && !!me.tenant.trialEndsAt && new Date(me.tenant.trialEndsAt) < new Date()) && (!f || me.tenant.features.includes(f)),
    branch: me?.branches.find((b) => b.id === branchId) ?? null,
    branchId,
    setBranchId: (id) => { write(id); session.setBranch(id); setBranch(id) },
  }), [me, loading, login, completeMfa, apply, logout, lock, branchId])

  return (
    <Ctx.Provider value={value}>
      {children}
      {me && !locked && secondsLeft !== null && <IdleWarning secondsLeft={secondsLeft} onStay={stay} onLock={lock} />}
      {me && locked && (
        <LockScreen
          name={me.user.name} account={me.user.signInAs ?? ''} reason={locked} second={completeMfa} switchUser={() => leave()}
          unlock={async (password) => { const r = await login(me.user.signInAs ?? '', password, me.tenant.id); if (r && 'challenge' in r) return r }}
        />
      )}
    </Ctx.Provider>
  )
}

export function useAuth() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAuth outside AuthProvider')
  return v
}
