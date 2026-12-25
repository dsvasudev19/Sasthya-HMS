import { AppState, Platform } from 'react-native'
import { createClient, resolveApiUrl, type Init } from './client'
import { createOutbox, type Draft, type Entry } from './outbox'
import { deviceName, forgetAfterReinstall, formFile, privateFiles, random, secrets, uuid } from './platform'
import { createPush } from './push'
import { createCache, createVault } from './vault'

const at = resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__, Platform.OS)
export const API_URL = at.url
/** Set when this build must not be used: shown instead of the sign-in screen. */
export const BUILD_PROBLEM = at.problem

export interface CoreConfig {
  app: 'staff' | 'patient'
  oldKeys?: { token: string; refresh?: string }
  refreshPath?: string
  /** How old saved lists may be and still be shown without a connection. */
  cacheHours: number
  projectId?: string
  /** What the two kinds of notification are called in the phone's settings. */
  channels: { urgent: string; other: string }
}

/** Everything one app keeps and does outside its screens: the sign-in, saved answers, work waiting to be sent, and whether the server can be reached. */
export function createCore(cfg: CoreConfig) {
  const k = `hms.${cfg.app}`
  // ── is anyone there? ──
  let online = true
  const netWatchers = new Set<(online: boolean) => void>()
  const setOnline = (v: boolean) => { if (v !== online) { online = v; netWatchers.forEach((w) => w(v)) } }

  let branchId: string | null = null, owner: string | null = null
  const lostWatchers = new Set<(code: string | undefined) => void>()
  const client = createClient({
    baseUrl: API_URL, secrets, sessionKey: `${k}.session`, oldKeys: cfg.oldKeys, refreshPath: cfg.refreshPath, onReach: setOnline,
    headers: (): Record<string, string> => (branchId ? { 'x-branch-id': branchId } : {}), onSessionLost: (code) => lostWatchers.forEach((w) => w(code)),
  })

  const cache = createCache({ vault: createVault({ files: privateFiles(`${cfg.app}-saved`, false), secrets, keyName: `${k}.cachekey`, random }), now: client.now, maxAgeMs: cfg.cacheHours * 3_600_000 })
  const outbox = createOutbox({
    vault: createVault({ files: privateFiles(`${cfg.app}-waiting`, true), secrets, keyName: `${k}.waitkey`, random }), now: client.now, uuid,
    send: (e: Entry, file: Uint8Array | null) => {
      const init: Init = { method: e.method, key: e.id, headers: e.branchId ? { 'x-branch-id': e.branchId } : {} }
      if (e.file && file) {
        const f = new FormData()
        for (const [name, v] of Object.entries(e.body)) f.append(name, String(v))
        f.append('file', formFile(file, e.file.name, e.file.type))
        return client.api(e.path, { ...init, body: f, timeoutMs: 120_000 })
      }
      return client.api(e.path, { ...init, body: JSON.stringify({ ...e.body, recordedAt: new Date(e.at).toISOString() }) })
    },
  })
  const deviceId = async () => { const have = await secrets.get(`${k}.device`); if (have) return have; const id = uuid(); await secrets.set(`${k}.device`, id); return id }
  const push = createPush({ client, app: cfg.app, deviceId, projectId: cfg.projectId, channels: cfg.channels })

  const flush = async () => { if (owner && online) await outbox.flush(owner) }
  // While nobody answers, knock every quarter of a minute; when someone does, send what is waiting.
  let knock: ReturnType<typeof setInterval> | null = null
  const ping = () => client.api('/health', { timeoutMs: 8000 }).catch(() => undefined)
  netWatchers.add((v) => {
    if (v) { if (knock) clearInterval(knock); knock = null; void flush() }
    else knock ??= setInterval(() => { if (AppState.currentState !== 'background') void ping() }, 15_000)
  })
  AppState.addEventListener('change', (s) => { if (s === 'active') void (online ? flush() : ping()) })

  return {
    app: cfg.app, client, api: client.api, cache, outbox, push, deviceName,
    isOnline: () => online, onNet: (fn: (online: boolean) => void) => { netWatchers.add(fn); return () => { netWatchers.delete(fn) } },
    onLost: (fn: (code: string | undefined) => void) => { lostWatchers.add(fn); return () => { lostWatchers.delete(fn) } },
    ping, flush,
    prepare: () => forgetAfterReinstall(async () => { await client.forget(); await cache.clear(); await secrets.remove(`${k}.waitkey`) }),
    /** Who is using the app and where. Saved lists and waiting work belong to them. */
    setUser: (who: string | null, branch: string | null = null) => { owner = who; branchId = branch },
    owner: () => owner, branch: () => branchId, cacheOwner: () => `${owner ?? '-'}|${branchId ?? '-'}`,
    submit: (d: Draft) => { if (!owner) throw new Error('nobody is signed in'); return outbox.submit(d, { owner, branchId: branchId ?? undefined }) },
    /** A small choice kept on this phone, not about anybody's health: the last branch, the language, the app lock. */
    choice: { get: (name: string) => secrets.get(`${k}.choice.${name}`), set: (name: string, v: string | null) => (v === null ? secrets.remove(`${k}.choice.${name}`) : secrets.set(`${k}.choice.${name}`, v)) },
  }
}
export type Core = ReturnType<typeof createCore>
