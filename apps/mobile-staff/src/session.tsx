import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiError } from '@hms/mobile-core'
import { holds, lostWords, uses } from './access'
import { api, core, post } from './core'
import type { Branch, HospitalChoice, Me } from './types'

type Auth = Me & { token: string; refreshToken?: string }
export type Step = { choose: HospitalChoice[] } | { challenge: string } | null

interface Session {
  /** 'starting': nothing is known yet. 'stuck': signed in, but nothing saved to show and the server cannot be reached. */
  state: 'starting' | 'stuck' | 'out' | 'in'
  me: Me | null
  branch: Branch | null
  /** Said once on the sign-in screen: why the person is outside. */
  notice: string | null
  can: (...permissions: string[]) => boolean
  has: (feature: string) => boolean
  signIn: (who: string, password: string, tenantId?: string) => Promise<Step>
  secondStep: (challenge: string, code: string) => Promise<void>
  /** For the steps that sign in by themselves: an invitation, a new password. */
  enter: (r: unknown) => Promise<void>
  switchBranch: (id: string) => Promise<void>
  refresh: () => Promise<void>
  signOut: () => Promise<void>
}
const Ctx = createContext<Session | null>(null)
export const contact = (who: string) => (who.includes('@') ? { email: who.trim().toLowerCase() } : { phone: who.replace(/[\s-]/g, '').replace(/^(\+91|0)(?=\d{10}$)/, '') })
/** `/me` as it was last seen, sealed like every other saved answer, so that the app opens in a dead spot. */
const SELF = 'self'

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Session['state']>('starting')
  const [me, setMe] = useState<Me | null>(null)
  const [branchId, setBranchId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const inside = useRef(false)
  /** Counts the times somebody came in or left, so that a slow answer about one person can never bring them back over the next. */
  const turn = useRef(0)

  const show = useCallback(async (m: Me) => {
    const kept = await core.choice.get(`branch.${m.tenant.id}`)
    const at = m.branches.find((b) => b.id === kept) ?? m.branches[0] ?? null
    core.setUser(`${m.user.id}@${m.tenant.id}`, at?.id ?? null)
    inside.current = true
    setBranchId(at?.id ?? null); setMe(m); setState('in'); setNotice(null)
  }, [])
  const leave = useCallback(async (why: string | null) => {
    inside.current = false; turn.current++
    core.setUser(null)
    setMe(null); setState('out'); setNotice(why)
    await core.cache.clear().catch(() => undefined)
  }, [])

  const refresh = useCallback(async () => {
    const mine = turn.current
    try {
      const m = await api<Me>('/me')
      if (mine !== turn.current) return
      await show(m)
      void core.cache.put(SELF, '/me', m).catch(() => undefined)
      void core.flush()
    } catch (e) {
      if (mine !== turn.current) return
      // Only the server's own word ends a sign-in, and the client has acted on it already. Anything else leaves the person where they were.
      if (e instanceof ApiError && !e.temporary && e.status !== 401 && !inside.current) await leave(e.message)
      else if (!inside.current && (await core.client.tokens())) setState('stuck')
    }
  }, [show, leave])

  useEffect(() => {
    const off = core.onLost((code) => void leave(lostWords(code)))
    void (async () => {
      await core.prepare().catch(() => undefined)
      if (!(await core.client.tokens())) return setState('out')
      const saved = await core.cache.get<Me>(SELF, '/me').catch(() => null)
      if (saved) await show(saved.data)
      await refresh()
      if (inside.current) void core.push.register(false) // the phone's address may have changed since the last time
    })()
    return off
  }, [show, leave, refresh])
  // Permissions, modules and the hospital's state change during a shift.
  useEffect(() => { const t = setInterval(() => { if (inside.current && core.isOnline()) void refresh() }, 5 * 60_000); const off = core.onNet((v) => { if (v) void refresh() }); return () => { clearInterval(t); off() } }, [refresh])

  const enter = useCallback(async (raw: unknown) => {
    const { token, refreshToken, ...m } = raw as Auth
    turn.current++
    await core.client.keep({ token, refreshToken })
    await core.cache.clear().catch(() => undefined) // whoever was here before
    await show(m)
    void core.cache.put(SELF, '/me', m).catch(() => undefined)
    void core.flush()
    void core.push.register(false)
  }, [show])

  const signIn = useCallback(async (who: string, password: string, tenantId?: string): Promise<Step> => {
    try {
      const r = await post<Auth | { mfaRequired: true; challenge: string }>('/auth/login', { ...contact(who), password, tenantId, client: 'mobile' })
      if ('mfaRequired' in r) return { challenge: r.challenge }
      await enter(r)
      return null
    } catch (e) {
      if (e instanceof ApiError && e.status === 300) return { choose: (e.body?.['choose'] as HospitalChoice[]) ?? [] }
      throw e
    }
  }, [enter])
  const secondStep = useCallback(async (challenge: string, code: string) => enter(await post('/auth/login/mfa', { challenge, code: code.trim() })), [enter])

  const switchBranch = useCallback(async (id: string) => {
    if (!me) return
    await core.choice.set(`branch.${me.tenant.id}`, id)
    await show(me)
  }, [me, show])

  const signOut = useCallback(async () => {
    const t = await core.client.tokens()
    await core.push.unregister()
    const told = t?.refreshToken ? await api('/auth/logout', { method: 'POST', body: JSON.stringify({ refreshToken: t.refreshToken }), timeoutMs: 8000 }).then(() => true, () => false) : true
    await core.client.forget()
    await leave(told ? null : 'You are signed out on this phone. The server could not be told, so if this phone is lost, sign in elsewhere and end the sign-in under Me, Signed-in phones.')
  }, [leave])

  const value = useMemo<Session>(() => ({
    state, me, notice, branch: me?.branches.find((b) => b.id === branchId) ?? null, can: (...p) => !!me && holds(me.permissions, ...p), has: (f) => !!me && uses(me.tenant, f),
    signIn, secondStep, enter, switchBranch, refresh, signOut,
  }), [state, me, notice, branchId, signIn, secondStep, enter, switchBranch, refresh, signOut])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
export function useSession() { const v = useContext(Ctx); if (!v) throw new Error('useSession outside SessionProvider'); return v }
/** Inside the app there is always somebody. */
export function useMe() { const s = useSession(); return { ...s, me: s.me! } }
