// Same session model as the hospital dashboard: access token in memory, refresh token in an httpOnly cookie.
let accessToken: string | null = null
let logoutHandler: (() => void) | null = null
export const session = { setToken: (t: string | null) => { accessToken = t }, onLogout: (fn: () => void) => { logoutHandler = fn } }

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

const CLIENT = { 'x-requested-with': 'hms' }
const H = { 'content-type': 'application/json', ...CLIENT }
let refreshing: Promise<unknown | null> | null = null

export function refreshSession<T = unknown>(): Promise<T | null> {
  refreshing ??= fetch('/api/auth/platform/refresh', { method: 'POST', headers: H, credentials: 'same-origin', body: '{}' })
    .then(async (r) => { if (!r.ok) return null; const b = await r.json(); accessToken = b.token; return b })
    .catch(() => null)
    .finally(() => { refreshing = null })
  return refreshing as Promise<T | null>
}

export async function api<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const res = await fetch(`/api${path}`, { ...init, credentials: 'same-origin', headers: { ...(init.body ? H : CLIENT), ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...init.headers } })
  if (res.status === 401 && retry && !path.startsWith('/auth/')) {
    if (await refreshSession()) return api<T>(path, init, false)
    logoutHandler?.()
  }
  const text = await res.text()
  const body = text ? JSON.parse(text) : undefined
  if (!res.ok) throw new ApiError(res.status, (body?.error === 'ValidationError' && body.issues?.[0]?.message) || body?.error || res.statusText)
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
