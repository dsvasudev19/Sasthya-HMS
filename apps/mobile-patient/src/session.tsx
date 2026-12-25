import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiError } from '@hms/mobile-core'
import { api, core, post } from './core'
import { say, sayError, type Key, type Lang } from './strings'
import { useTheme, type Theme } from './theme'
import type { Me } from './types'

interface Session {
  state: 'starting' | 'stuck' | 'out' | 'in'
  me: Me | null
  notice: Key | null
  lang: Lang
  t: (key: Key, vars?: Record<string, string | number>) => string
  /** An error in the person's language. */
  err: (e: ApiError) => string
  setLang: (l: Lang) => void
  theme: Theme
  setTheme: (t: Theme) => void
  signIn: (token: string) => Promise<void>
  refresh: () => Promise<void>
  signOut: () => Promise<void>
  /** The account is gone from the server: nothing is left to sign out of, and nothing of it stays on this phone. */
  accountDeleted: () => Promise<void>
}
const Ctx = createContext<Session | null>(null)
const SELF = 'self'

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Session['state']>('starting'), [me, setMe] = useState<Me | null>(null), [notice, setNotice] = useState<Key | null>(null), [lang, putLang] = useState<Lang>('en')
  const [theme, putTheme] = useState<Theme>('system')
  useTheme(theme)
  const inside = useRef(false), turn = useRef(0), chosen = useRef(false)

  const show = useCallback((m: Me) => {
    core.setUser(m.identity.id); inside.current = true
    setMe(m); setState('in'); setNotice(null)
    if (!chosen.current && m.language) putLang(m.language) // what the hospital knows, until the person chooses here
  }, [])
  const leave = useCallback(async (why: Key | null) => {
    inside.current = false; turn.current++; core.setUser(null)
    setMe(null); setState('out'); setNotice(why)
    await core.cache.clear().catch(() => undefined)
  }, [])
  const refresh = useCallback(async () => {
    const mine = turn.current
    try {
      const m = await api<Me>('/patient/me')
      if (mine !== turn.current) return
      show(m)
      void core.cache.put(SELF, '/patient/me', m).catch(() => undefined)
      void core.flush()
      // Whoever opens the app now and then never has to type a code again on this phone; one that lies in a drawer is signed out by itself.
      if (m.renewSession) void post<{ token: string }>('/patient/session/renew').then((r) => { if (mine === turn.current) return core.client.keep({ token: r.token }) }).catch(() => undefined)
    } catch (e) {
      if (mine !== turn.current) return
      if (!inside.current && (await core.client.tokens())) setState('stuck')
    }
  }, [show])

  useEffect(() => {
    const off = core.onLost(() => void leave('lostSession'))
    void (async () => {
      await core.prepare().catch(() => undefined)
      const l = await core.choice.get('language')
      if (l === 'en' || l === 'hi' || l === 'te') { chosen.current = true; putLang(l) }
      const th = await core.choice.get('theme')
      if (th === 'light' || th === 'dark') putTheme(th)
      if (!(await core.client.tokens())) return setState('out')
      const saved = await core.cache.get<Me>(SELF, '/patient/me').catch(() => null)
      if (saved) show(saved.data)
      await refresh()
      if (inside.current) void core.push.register(false) // the phone's address may have changed since the last time
    })()
    const back = core.onNet((v) => { if (v && inside.current) void refresh() })
    return () => { off(); back() }
  }, [show, leave, refresh])

  const signIn = useCallback(async (token: string) => {
    turn.current++
    await core.client.keep({ token }); await core.cache.clear().catch(() => undefined)
    const m = await api<Me>('/patient/me').catch((e) => { setState('stuck'); throw e })
    show(m)
    void core.cache.put(SELF, '/patient/me', m).catch(() => undefined)
    void core.flush(); void core.push.register(false)
  }, [show])
  const setLang = useCallback((l: Lang) => {
    chosen.current = true; putLang(l)
    void core.choice.set('language', l)
    if (inside.current) void api('/patient/preferences', { method: 'PATCH', body: JSON.stringify({ language: l }) }).catch(() => undefined) // for the hospital's messages; the app itself has it already
  }, [])
  const setTheme = useCallback((t: Theme) => { putTheme(t); void core.choice.set('theme', t) }, [])
  const signOut = useCallback(async () => {
    await core.push.unregister()
    const told = await api('/patient/sign-out', { method: 'POST', timeoutMs: 8000 }).then(() => true, () => false)
    await core.client.forget()
    await leave(told ? null : 'signOutNotTold')
  }, [leave])

  const accountDeleted = useCallback(async () => { await core.client.forget(); await leave('accountGone') }, [leave])

  const value = useMemo<Session>(() => ({ state, me, notice, lang, theme, setTheme, t: (k, v) => say(lang, k, v), err: (e) => sayError(lang, e), setLang, signIn, refresh, signOut, accountDeleted }), [state, me, notice, lang, theme, setTheme, setLang, signIn, refresh, signOut, accountDeleted])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
export function useSession() { const v = useContext(Ctx); if (!v) throw new Error('useSession outside SessionProvider'); return v }
export function useMe() { const s = useSession(); return { ...s, me: s.me! } }
