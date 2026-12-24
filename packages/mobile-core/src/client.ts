import { ApiError, sayIssues } from './errors'

/** Small values kept by the phone itself: the keychain on iOS, the keystore on Android. */
export interface Secrets { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void>; remove(key: string): Promise<void> }
export interface Tokens { token: string; refreshToken?: string }

export interface ClientOptions {
  baseUrl: string
  secrets: Secrets
  /** Where the pair of tokens is kept. One entry for both, so that a phone that dies while saving never holds half of a pair. */
  sessionKey: string
  /** Where earlier versions of the app kept them, one entry each. */
  oldKeys?: { token: string; refresh?: string }
  /** For apps with short access tokens: where to trade the refresh token for the next pair. */
  refreshPath?: string
  fetch?: typeof fetch
  now?: () => number
  headers?: () => Record<string, string>
  /** The server said, in so many words, that this sign-in is over. Never called for a missing connection. */
  onSessionLost?: (code: string | undefined) => void
  /** Told after every request whether the server could be reached. */
  onReach?: (reached: boolean) => void
  timeoutMs?: number
}
export interface Init { method?: string; body?: BodyInit | null; headers?: Record<string, string>; timeoutMs?: number; /** Sent as Idempotency-Key: the server does the same key once. */ key?: string }

const OFFLINE = 'Cannot reach the server. Check your internet connection.'
/** Refusals about the sign-in itself, as opposed to a wrong password or code on the sign-in routes. */
const ABOUT_TOKEN = new Set(['TOKEN_EXPIRED', 'TOKEN_STALE', 'SESSION_ENDED', 'SESSION_IDLE'])

/**
 * One client per app, so that the staff and patient apps never share a sign-in.
 * What it promises: a person stays signed in through dead spots, slow networks, wrong clocks and an app killed half-way; only the server ends a sign-in.
 */
export function createClient(o: ClientOptions) {
  const doFetch = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a))
  const deviceNow = o.now ?? Date.now
  let held: Tokens | null | undefined
  let clockOffset = 0
  let refreshing: Promise<'renewed' | 'refused'> | null = null
  /** Why the last renewal was refused: left unused for too long, ended by the hospital, and so on. */
  let why: string | undefined
  /** Counts sign-ins and sign-outs, so that an answer to an older question cannot undo a newer one. */
  let era = 0

  async function tokens(): Promise<Tokens | null> {
    if (held !== undefined) return held
    const raw = await o.secrets.get(o.sessionKey)
    let found: Tokens | null = null
    if (raw) { try { const t = JSON.parse(raw) as Tokens; if (typeof t.token === 'string') found = t } catch { /* not ours */ } }
    if (!found && o.oldKeys) {
      const token = await o.secrets.get(o.oldKeys.token), refreshToken = o.oldKeys.refresh ? await o.secrets.get(o.oldKeys.refresh) : null
      if (token) { found = { token, ...(refreshToken ? { refreshToken } : {}) }; await o.secrets.set(o.sessionKey, JSON.stringify(found)); await Promise.all([o.secrets.remove(o.oldKeys.token), ...(o.oldKeys.refresh ? [o.secrets.remove(o.oldKeys.refresh)] : [])]) }
    }
    if (held === undefined) held = found // signed out meanwhile stays signed out
    return held
  }
  async function keep(t: Tokens) { era++; held = t; await o.secrets.set(o.sessionKey, JSON.stringify(t)) }
  async function forget() { era++; held = null; await o.secrets.remove(o.sessionKey) }

  async function raw(path: string, init: Init, token: string | null): Promise<{ res: Response; body: any }> {
    const stop = new AbortController()
    const timer = setTimeout(() => stop.abort(), init.timeoutMs ?? o.timeoutMs ?? 20_000)
    const isForm = typeof FormData !== 'undefined' && init.body instanceof FormData
    try {
      const res = await doFetch(`${o.baseUrl}${path}`, {
        method: init.method ?? 'GET', body: init.body, signal: stop.signal,
        headers: { ...(init.body && !isForm ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...o.headers?.(), ...(init.key ? { 'idempotency-key': init.key } : {}), ...init.headers },
      })
      const text = await res.text()
      const served = Date.parse(res.headers?.get?.('date') ?? '')
      if (!Number.isNaN(served)) clockOffset = served - deviceNow()
      let body: any
      // A hotel or hospital Wi-Fi that wants a sign-in page, or a proxy, answers with HTML in the server's place. That is not an answer.
      if (text) { try { body = JSON.parse(text) } catch { throw new ApiError(res.ok ? 0 : res.status === 401 ? 0 : res.status, res.ok ? 'This network did not let the app through. Open a web page to sign in to the Wi-Fi, or use mobile data.' : 'The server is not available right now. Please try again.') } }
      if (res.status === 401 && typeof body?.error !== 'string') throw new ApiError(0, OFFLINE)
      o.onReach?.(true)
      return { res, body }
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, stop.signal.aborted ? 'The connection is too slow right now. Please try again.' : OFFLINE)
      if (err.unreachable) o.onReach?.(false)
      throw err
    } finally { clearTimeout(timer) }
  }

  const renew = (): Promise<'renewed' | 'refused'> => {
    refreshing ??= (async () => {
      why = undefined
      const mine = await tokens(), started = era
      if (!mine?.refreshToken || !o.refreshPath) return 'refused' as const
      const { res, body } = await raw(o.refreshPath, { method: 'POST', body: JSON.stringify({ refreshToken: mine.refreshToken }) }, null)
      if (res.status === 401) { why = body?.code; return 'refused' as const }
      // A busy server is not the end of a sign-in: the tokens stay and the person tries again.
      if (!res.ok || typeof body?.token !== 'string') throw new ApiError(res.ok ? 0 : res.status, 'The server is busy. Please try again.', body)
      if (started === era) await keep({ token: body.token, refreshToken: body.refreshToken ?? mine.refreshToken })
      return 'renewed' as const
    })().finally(() => { refreshing = null })
    return refreshing
  }

  async function api<T>(path: string, init: Init = {}): Promise<T> {
    let used = (await tokens())?.token ?? null
    const started = era
    let { res, body } = await raw(path, init, used)
    const about = !path.startsWith('/auth/') || ABOUT_TOKEN.has(body?.code)
    if (res.status === 401 && used && about) {
      const now = (await tokens())?.token ?? null
      // Another request may have renewed the sign-in while this one was on its way.
      const again = now && now !== used ? 'renewed' : await renew()
      if (again === 'renewed') { used = (await tokens())?.token ?? null; ({ res, body } = await raw(path, init, used)) }
      if (res.status === 401 && (again === 'refused' || ABOUT_TOKEN.has(body?.code)) && (era === started || again === 'renewed') && held?.token === used) {
        await forget()
        o.onSessionLost?.(why ?? body?.code)
      }
    }
    if (!res.ok) throw new ApiError(res.status, (body?.error === 'ValidationError' ? sayIssues(body.issues) : body?.error) || 'Something went wrong. Please try again.', body)
    return body as T
  }

  /** A picture or a PDF, which needs the same sign-in as everything else and so cannot be opened by its address. */
  async function file(path: string): Promise<{ type: string; bytes: Uint8Array }> {
    const get = async () => {
      const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 60_000), token = (await tokens())?.token
      try {
        const res = await doFetch(`${o.baseUrl}${path}`, { signal: stop.signal, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...o.headers?.() } })
        return { status: res.status, type: res.headers.get('content-type') ?? '', bytes: new Uint8Array(await res.arrayBuffer()) }
      } catch { o.onReach?.(false); throw new ApiError(0, OFFLINE) } finally { clearTimeout(timer) }
    }
    let r = await get()
    if (r.status === 401 && (await renew()) === 'renewed') r = await get()
    if (r.status !== 200) { let said: any; try { said = JSON.parse(new TextDecoder().decode(r.bytes)) } catch { /* not ours */ } throw new ApiError(r.status, said?.error ?? 'This file cannot be opened right now.', said) }
    return { type: r.type.split(';')[0]!.trim(), bytes: r.bytes }
  }

  return {
    api, file, keep, forget, tokens,
    /** The time by the server's clock, for entries that must carry the right time from a phone whose clock is wrong. */
    now: () => deviceNow() + clockOffset,
    setClockOffset: (ms: number) => { clockOffset = ms }, clockOffset: () => clockOffset,
  }
}
export type Client = ReturnType<typeof createClient>

/** The address the app talks to. A release build without a proper one must say so on its first screen, not fail later as "no connection". */
export function resolveApiUrl(env: string | undefined, dev: boolean, os: string): { url: string; problem: string | null } {
  const url = env?.trim().replace(/\/+$/, '')
  if (url) return !dev && !url.startsWith('https://') ? { url, problem: 'This build points to an address without encryption. It cannot be used with patient data.' } : { url, problem: null }
  // The iOS simulator and the web reach the development machine at localhost; the Android emulator uses 10.0.2.2.
  return { url: os === 'android' ? 'http://10.0.2.2:4000' : 'http://localhost:4000', problem: dev ? null : 'This build has no server address. Build it again with EXPO_PUBLIC_API_URL set.' }
}
