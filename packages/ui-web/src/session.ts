import { useCallback, useEffect, useRef, useState } from 'react'

/** Runs one at a time across every tab of this browser, so two tabs waking together do not race with the same sign-in cookie. */
export async function oneTabAtATime<T>(name: string, fn: () => Promise<T>): Promise<T> {
  // Web Locks need a secure page; without them the server still gives both tabs the same answer.
  return navigator.locks ? navigator.locks.request(name, fn) as Promise<T> : fn()
}

/** What tabs of the same app tell each other. Never carries a token. */
export type TabMessage = { type: 'active' } | { type: 'locked'; why: LockReason } | { type: 'signed-in'; who: string } | { type: 'signed-out' }
export type LockReason = 'idle' | 'locked' | 'ended'
export interface TabChannel { send: (m: TabMessage) => void; listen: (fn: (m: TabMessage) => void) => () => void }
export function tabChannel(name: string): TabChannel {
  const ch = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(name)
  return {
    send: (m) => ch?.postMessage(m),
    listen: (fn) => { const on = (e: MessageEvent<TabMessage>) => fn(e.data); ch?.addEventListener('message', on); return () => ch?.removeEventListener('message', on) },
  }
}

const WARN_SECONDS = 60
/** `hms:activity` is sent by a page that knows someone is there without touching anything, such as a video visit under way. */
const INPUTS = ['mousedown', 'keydown', 'touchstart', 'wheel', 'hms:activity'] as const

/** A film or a call with sound is running: somebody is listening, even if they touch nothing. The silent picture of a scanner's camera does not count. */
const inCall = () => [...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended && !v.muted && v.readyState > 2)

/**
 * Watches for a person at the desk. Real input (in any tab) is passed on to the server now and then, a warning shows for the last minute, and at the
 * limit `onIdle` runs. The server counts for itself as well, so closing the lid or stopping this script does not keep a session open.
 */
export function useIdle(o: { on: boolean; limitMinutes: number; channel: TabChannel; report: () => void; onIdle: () => void }): { secondsLeft: number | null; stay: () => void } {
  const [secondsLeft, setLeft] = useState<number | null>(null)
  const last = useRef(0), told = useRef(0), shared = useRef(0)
  const ref = useRef(o)
  useEffect(() => { ref.current = o })
  const limit = o.limitMinutes * 60_000

  const used = useCallback((now = Date.now()) => {
    if (now - last.current >= limit) return ref.current.onIdle() // the first key after a long sleep does not count as having been here
    last.current = now
    setLeft(null)
    if (now - told.current > 30_000) { told.current = now; ref.current.report() } // at once after a pause, so a click on the warning reaches the server even as the warning goes away
    if (now - shared.current > 5_000) { shared.current = now; ref.current.channel.send({ type: 'active' }) }
  }, [limit])
  const stay = useCallback(() => { used(); told.current = Date.now(); ref.current.report() }, [used])

  useEffect(() => {
    if (!o.on) { setLeft(null); return }
    last.current = told.current = Date.now()
    const onInput = () => used()
    const stop = ref.current.channel.listen((m) => { if (m.type === 'active') { last.current = Math.max(last.current, Date.now()); setLeft(null) } })
    for (const e of INPUTS) window.addEventListener(e, onInput, { capture: true, passive: true })
    // A press inside an embedded page (a PDF, a video) never reaches this one; all it sees is that the frame took the focus.
    const onFrame = () => { if (document.activeElement?.tagName === 'IFRAME') used() }
    window.addEventListener('blur', onFrame)
    const timer = setInterval(() => {
      if (inCall()) used()
      const now = Date.now(), left = Math.ceil((limit - (now - last.current)) / 1000)
      if (left <= 0) return ref.current.onIdle()
      if (last.current > told.current && now - told.current > 30_000) { told.current = now; ref.current.report() }
      setLeft(left <= WARN_SECONDS ? left : null)
    }, 1000)
    return () => { clearInterval(timer); stop(); window.removeEventListener('blur', onFrame); for (const e of INPUTS) window.removeEventListener(e, onInput, { capture: true }) }
  }, [o.on, limit, used])
  return { secondsLeft: o.on ? secondsLeft : null, stay }
}

/** A 401 that is about the token itself, and so may be cured by renewing it. Any other 401 (a wrong code, a wrong password) must not be sent again. */
export const isTokenRefusal = (path: string, code: unknown) => (path.startsWith('/auth/') ? ['TOKEN_EXPIRED', 'TOKEN_STALE', 'SESSION_IDLE', 'SESSION_ENDED'].includes(String(code)) && !/^\/auth\/(platform\/)?(login|refresh|logout)/.test(path) : true)
