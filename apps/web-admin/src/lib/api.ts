import { isTokenRefusal, oneTabAtATime } from '@hms/ui-web'

// The access token lives in memory only. The refresh token is an httpOnly cookie the page cannot read, so an XSS bug
// cannot steal a long-lived session. A reload gets a new access token from /auth/refresh.
let accessToken: string | null = null
let branchHeader: string | null = null
let lostHandler: ((idle: boolean) => void) | null = null
let locked = false
/** Who this tab is showing. The cookie is shared by every tab, so another tab may have signed in as someone else since. */
let showing: string | null = null
let wasIdle = false

export const whoKey = (r: { user: { id: string }; tenant: { id: string } }) => `${r.user.id}@${r.tenant.id}`
export const session = {
  setToken: (t: string | null) => { accessToken = t },
  /** A branch id, or 'all' for a combined view. Sent with every request so the server scopes the data. */
  setBranch: (b: string | null) => { branchHeader = b },
  /** Runs when the server says this session is over. */
  onLost: (fn: (idle: boolean) => void) => { lostHandler = fn },
  /** While the screen is locked nothing but signing in is sent, so lists that refresh by themselves stay quiet. */
  setLocked: (v: boolean) => { locked = v },
  show: (who: string | null) => { showing = who },
  /** True when the last attempt to carry on a session was refused because the screen had been left unused. */
  wasIdle: () => { try { return wasIdle || sessionStorage.getItem('hms.idle') === '1' } catch { return wasIdle } },
  noteIdle: (v: boolean) => { wasIdle = v; try { if (v) sessionStorage.setItem('hms.idle', '1'); else sessionStorage.removeItem('hms.idle') } catch { /* private mode */ } },
  branch: () => branchHeader,
}

export class ApiError extends Error {
  status: number
  body?: Record<string, unknown>
  constructor(status: number, message: string, body?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.body = body
  }
  get code() { return this.body?.code as string | undefined }
}

const BASE = '/api'
const CLIENT_HEADERS = { 'x-requested-with': 'hms' }
const JSON_HEADERS = { 'content-type': 'application/json', ...CLIENT_HEADERS }

let refreshing: Promise<unknown | null> | null = null

/** One refresh at a time, however many requests hit a 401 together and however many tabs are open. */
export function refreshSession<T = unknown>(): Promise<T | null> {
  if (locked) return Promise.resolve(null)
  refreshing ??= oneTabAtATime('hms-refresh', () => fetch(`${BASE}/auth/refresh`, { method: 'POST', headers: JSON_HEADERS, credentials: 'same-origin', body: '{}' })
    .then(async (r) => {
      const body = await r.json().catch(() => null)
      if (!r.ok) { wasIdle = body?.code === 'SESSION_IDLE'; return null }
      if (showing && whoKey(body) !== showing) { window.location.assign('/'); return new Promise<null>(() => undefined) } // somebody else signed in from another tab: start clean
      accessToken = body.token
      return body
    }))
    .catch(() => null)
    .finally(() => { refreshing = null })
  return refreshing as Promise<T | null>
}

/** After a 401: a new token if the session is still good. If it is over, the screen is told, so it can lock without losing what is on it. */
async function renew(): Promise<boolean> {
  if (await refreshSession()) return true
  if (showing && !locked) lostHandler?.(wasIdle)
  return false
}

export async function api<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  if (locked && !path.startsWith('/auth/')) throw new ApiError(401, 'The screen is locked')
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    credentials: 'same-origin',
    // Only a request that carries a body says it is JSON; the server refuses an empty "JSON" one.
    headers: { ...(init.body ? JSON_HEADERS : CLIENT_HEADERS), ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...(branchHeader ? { 'x-branch-id': branchHeader } : {}), ...init.headers },
  })
  const text = await res.text()
  const body = text ? JSON.parse(text) : undefined
  if (res.status === 401 && retry && showing && isTokenRefusal(path, body?.code)) {
    if (await renew()) return api<T>(path, init, false)
    throw new ApiError(401, 'Your sign-in ended. Sign in again, then repeat this.', body)
  }
  if (res.status === 403 && body?.code === 'PASSWORD_CHANGE_REQUIRED') window.dispatchEvent(new Event('hms:refresh-me'))
  if (res.status === 403 && body?.code === 'MFA_SETUP_REQUIRED' && !window.location.pathname.startsWith('/security')) window.location.assign('/security?required=1')
  // A refused form names the field's problem in words; "ValidationError" on its own helps nobody.
  if (!res.ok) throw new ApiError(res.status, (body?.error === 'ValidationError' && body.issues?.[0]?.message) || body?.error || res.statusText, body)
  return body as T
}

/** Why a file was not sent, in the server's own words when it gave any (a missing permission names who can help). */
async function refused(res: Response, fallback: string): Promise<ApiError> {
  const body = await res.json().catch(() => undefined) as Record<string, unknown> | undefined
  return new ApiError(res.status, res.status < 500 && res.status !== 404 && typeof body?.error === 'string' ? body.error : fallback, body)
}

/** Downloads a protected file (a spreadsheet) with the session token. */
export async function downloadFile(path: string, name: string, retry = true, init: { method?: string; body?: string } = {}): Promise<void> {
  const res = await fetch(`${BASE}${path}`, { ...init, credentials: 'same-origin', headers: { 'x-requested-with': 'hms', ...(init.body ? { 'content-type': 'application/json' } : {}), ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...(branchHeader ? { 'x-branch-id': branchHeader } : {}) } })
  if (res.status === 401 && retry && (await renew())) return downloadFile(path, name, false, init)
  if (!res.ok) throw await refused(res, 'Could not download the file')
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** Fetches a protected file (a PDF) with the session token and opens it in a new tab. */
export async function openFile(path: string, retry = true): Promise<void> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: 'same-origin',
    headers: { 'x-requested-with': 'hms', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...(branchHeader ? { 'x-branch-id': branchHeader } : {}) },
  })
  if (res.status === 401 && retry && (await renew())) return openFile(path, false)
  if (!res.ok) throw await refused(res, 'Could not open the file')
  const url = URL.createObjectURL(await res.blob())
  window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Sends a file (multipart). The browser sets the content type, so the JSON headers must not. */
export async function uploadFile<T>(path: string, form: FormData, retry = true): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    body: form,
    headers: { 'x-requested-with': 'hms', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...(branchHeader ? { 'x-branch-id': branchHeader } : {}) },
  })
  if (res.status === 401 && retry && (await renew())) return uploadFile<T>(path, form, false)
  const text = await res.text()
  const body = text ? JSON.parse(text) : undefined
  if (!res.ok) throw new ApiError(res.status, body?.error ?? res.statusText, body)
  return body as T
}

/** The same, telling how much has gone out, for a slow line. The browser's fetch cannot say that, so this uses the older request object. */
export async function uploadWithProgress<T>(path: string, form: FormData, onProgress: (share: number) => void, retry = true): Promise<T> {
  const r = await new Promise<{ status: number; text: string }>((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('POST', `${BASE}${path}`)
    x.setRequestHeader('x-requested-with', 'hms')
    if (accessToken) x.setRequestHeader('authorization', `Bearer ${accessToken}`)
    if (branchHeader) x.setRequestHeader('x-branch-id', branchHeader)
    x.timeout = 180_000
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total) }
    x.onload = () => resolve({ status: x.status, text: x.responseText })
    x.onerror = x.ontimeout = () => reject(new ApiError(0, 'The connection broke off. Nothing is lost: try again.'))
    x.send(form)
  })
  if (r.status === 401 && retry && (await renew())) return uploadWithProgress<T>(path, form, onProgress, false)
  let body: Record<string, unknown> | undefined
  try { body = r.text ? JSON.parse(r.text) : undefined } catch { body = undefined }
  if (r.status < 200 || r.status > 299) throw new ApiError(r.status, typeof body?.['error'] === 'string' && r.status < 500 ? body['error'] : 'The server could not take the file. Try again.', body)
  return body as T
}

/** A protected file as an object URL, for showing inside the page. The caller revokes it. */
export async function fetchBlobUrl(path: string, retry = true): Promise<{ url: string; type: string }> {
  const res = await fetch(`${BASE}${path}`, { credentials: 'same-origin', headers: { 'x-requested-with': 'hms', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...(branchHeader ? { 'x-branch-id': branchHeader } : {}) } })
  if (res.status === 401 && retry && (await renew())) return fetchBlobUrl(path, false)
  if (!res.ok) throw await refused(res, res.status === 404 ? 'This file is no longer available' : 'Could not open the file')
  const blob = await res.blob()
  return { url: URL.createObjectURL(blob), type: blob.type }
}

/** Hands a protected PDF to another app on this device, such as WhatsApp or mail. Where the browser cannot do that, it is downloaded. */
export async function shareFile(path: string, name: string): Promise<void> {
  const { url } = await fetchBlobUrl(path)
  const file = new File([await (await fetch(url)).blob()], name, { type: 'application/pdf' })
  URL.revokeObjectURL(url)
  // Not all of these exist on every browser.
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean }
  if (nav.canShare?.({ files: [file] })) {
    try { await nav.share({ files: [file], title: name }); return } catch (e) { if ((e as Error).name === 'AbortError') return }
  }
  const save = URL.createObjectURL(file), a = document.createElement('a')
  a.href = save; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(save), 10_000)
}

/** Sends a protected PDF straight to the printer through a hidden frame, so the cashier never sees a download or a new tab. */
export async function printPdf(path: string): Promise<void> {
  const { url } = await fetchBlobUrl(path)
  const frame = document.createElement('iframe')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  frame.src = url
  frame.onload = () => {
    frame.contentWindow?.focus()
    frame.contentWindow?.print()
    setTimeout(() => { frame.remove(); URL.revokeObjectURL(url) }, 60_000)
  }
  document.body.appendChild(frame)
}
