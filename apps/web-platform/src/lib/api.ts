import { isTokenRefusal, oneTabAtATime } from '@hms/ui-web'

// Same session model as the hospital dashboard: access token in memory, refresh token in an httpOnly cookie.
let accessToken: string | null = null
let lostHandler: ((idle: boolean) => void) | null = null
let locked = false
let showing: string | null = null
export const session = {
  setToken: (t: string | null) => { accessToken = t },
  onLost: (fn: (idle: boolean) => void) => { lostHandler = fn },
  /** While the screen is locked nothing but signing in is sent. */
  setLocked: (v: boolean) => { locked = v },
  /** The operator this tab is showing; the cookie is shared by every tab. */
  show: (id: string | null) => { showing = id },
}

export class ApiError extends Error {
  status: number
  body?: Record<string, unknown>
  constructor(status: number, message: string, body?: Record<string, unknown>) { super(message); this.status = status; this.body = body }
}

const CLIENT = { 'x-requested-with': 'hms' }
const H = { 'content-type': 'application/json', ...CLIENT }
let refreshing: Promise<unknown | null> | null = null
let wasIdle = false

export function refreshSession<T = unknown>(): Promise<T | null> {
  if (locked) return Promise.resolve(null)
  refreshing ??= oneTabAtATime('hms-platform-refresh', () => fetch('/api/auth/platform/refresh', { method: 'POST', headers: H, credentials: 'same-origin', body: '{}' })
    .then(async (r) => {
      const b = await r.json().catch(() => null)
      if (!r.ok) { wasIdle = b?.code === 'SESSION_IDLE'; return null }
      if (showing && b.user.id !== showing) { window.location.assign('/'); return new Promise<null>(() => undefined) }
      accessToken = b.token
      return b
    }))
    .catch(() => null)
    .finally(() => { refreshing = null })
  return refreshing as Promise<T | null>
}

export async function api<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  if (locked && !path.startsWith('/auth/')) throw new ApiError(401, 'The screen is locked')
  const res = await fetch(`/api${path}`, { ...init, credentials: 'same-origin', headers: { ...(init.body ? H : CLIENT), ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...init.headers } })
  const text = await res.text()
  const body = text ? JSON.parse(text) : undefined
  if (res.status === 401 && retry && showing && isTokenRefusal(path, body?.code)) {
    if (await refreshSession()) return api<T>(path, init, false)
    if (!locked) lostHandler?.(wasIdle)
    throw new ApiError(401, 'Your sign-in ended. Sign in again, then repeat this.', body)
  }
  if (!res.ok) throw new ApiError(res.status, (body?.error === 'ValidationError' && body.issues?.[0]?.message) || body?.error || res.statusText, body)
  return body as T
}

/** Fetches a protected PDF with the session token and opens it in a new tab. */
export async function openFile(path: string, retry = true): Promise<void> {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin', headers: { ...CLIENT, ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) } })
  if (res.status === 401 && retry && (await refreshSession())) return openFile(path, false)
  if (!res.ok) throw new ApiError(res.status, 'Could not open the file')
  const url = URL.createObjectURL(await res.blob())
  window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
