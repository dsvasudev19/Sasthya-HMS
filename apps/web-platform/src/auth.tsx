import { IdleWarning, LockScreen, tabChannel, useIdle, type LockReason } from '@hms/ui-web'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, refreshSession, session } from './lib/api'
import { forgetDrafts } from './lib/drafts'

export interface Operator { user: { id: string; name: string | null; signInAs: string | null }; mustChangePassword: boolean; security: { mfaEnabled: boolean; mfaRequired: boolean }; idleMinutes: number }
type Signed = Operator & { token: string }
interface AuthState {
  me: Operator | null
  loading: boolean
  /** Returns a ticket when the second step is still to come. */
  login: (who: string, password: string) => Promise<{ challenge: string } | void>
  completeMfa: (challenge: string, code: string) => Promise<void>
  apply: (r: Signed) => void
  /** The operator has just set up their second step. */
  secondStepReady: () => void
  logout: () => Promise<void>
  lock: () => void
}
const Ctx = createContext<AuthState | null>(null)
const tabs = tabChannel('hms-platform-session')

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Operator | null>(null)
  const [loading, setLoading] = useState(true)
  const [locked, setLocked] = useState<LockReason | null>(null)
  const meRef = useRef<Operator | null>(null)
  const lockedRef = useRef(false)

  const apply = useCallback(({ token, ...r }: Signed) => {
    session.setToken(token); session.show(r.user.id); session.setLocked(false)
    lockedRef.current = false; meRef.current = r
    setLocked(null); setMe(r)
  }, [])
  /** Covers the screen, keeping what is on it, and ends the session on the server unless that has already happened. */
  const cover = useCallback((why: LockReason, tellServer: boolean, tellTabs: boolean) => {
    if (!meRef.current || lockedRef.current) return
    lockedRef.current = true
    if (tellServer) void api('/auth/platform/logout', { method: 'POST', body: '{}' }).catch(() => undefined)
    if (tellTabs) tabs.send({ type: 'locked', why })
    session.setToken(null); session.setLocked(true); setLocked(why)
  }, [])

  useEffect(() => {
    session.onLost((idle) => cover(idle ? 'idle' : 'ended', false, false))
    refreshSession<Signed>().then((r) => { if (r) apply(r) }).finally(() => setLoading(false))
  }, [apply, cover])
  useEffect(() => tabs.listen((m) => {
    if (m.type === 'locked') cover(m.why, false, false)
    if (m.type === 'signed-out' && meRef.current) window.location.assign('/login')
    if (m.type === 'signed-in') {
      if (meRef.current && meRef.current.user.id !== m.who) return window.location.assign('/')
      session.setLocked(false)
      void refreshSession<Signed>().then((r) => { if (r) apply(r); else session.setLocked(lockedRef.current) })
    }
  }), [apply, cover])

  const lock = useCallback(() => cover('locked', true, true), [cover])
  const report = useCallback(() => { void api('/auth/activity', { method: 'POST', body: '{}' }).catch(() => undefined) }, [])
  const { secondsLeft, stay } = useIdle({ on: !!me && !locked, limitMinutes: me?.idleMinutes ?? 15, channel: tabs, report, onIdle: () => cover('idle', true, true) })

  const enter = useCallback((r: Signed) => { apply(r); tabs.send({ type: 'signed-in', who: r.user.id }) }, [apply])
  const login = useCallback(async (who: string, password: string) => {
    const r = await api<Signed | { mfaRequired: true; challenge: string }>('/auth/platform/login', { method: 'POST', body: JSON.stringify({ ...(who.includes('@') ? { email: who.trim().toLowerCase() } : { phone: who.trim() }), password }) })
    if ('mfaRequired' in r) return { challenge: r.challenge }
    enter(r)
  }, [enter])
  const completeMfa = useCallback(async (challenge: string, code: string) => enter(await api<Signed>('/auth/login/mfa', { method: 'POST', body: JSON.stringify({ challenge, code }) })), [enter])
  const secondStepReady = useCallback(() => setMe((m) => (m ? { ...m, security: { ...m.security, mfaEnabled: true } } : m)), [])
  const logout = useCallback(async () => {
    await api('/auth/platform/logout', { method: 'POST', body: '{}' }).catch(() => undefined)
    session.setToken(null); session.show(null); meRef.current = null; forgetDrafts()
    tabs.send({ type: 'signed-out' }); setMe(null)
  }, [])

  return (
    <Ctx.Provider value={{ me, loading, login, completeMfa, apply, secondStepReady, logout, lock }}>
      {children}
      {me && !locked && secondsLeft !== null && <IdleWarning secondsLeft={secondsLeft} onStay={stay} onLock={lock} />}
      {me && locked && <LockScreen name={me.user.name} account={me.user.signInAs ?? ''} reason={locked} second={completeMfa} switchUser={() => window.location.assign('/login')} unlock={(password) => login(me.user.signInAs ?? '', password)} />}
    </Ctx.Provider>
  )
}
export function useAuth() { const v = useContext(Ctx); if (!v) throw new Error('useAuth outside AuthProvider'); return v }
