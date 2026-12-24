import type { Me, Page, Tenant } from './types'

/** Whether the person holds at least one of these permissions. The server decides again on every request; this only keeps dead buttons off the screen. */
export const holds = (granted: string[], ...wanted: string[]) => wanted.some((w) => granted.some((g) => g === '*' || g === w || (g.endsWith(':*') && w.startsWith(g.slice(0, -1)))))
/** A module the hospital uses. One that its plan no longer includes stays open for the patients who are still in it. */
export const uses = (t: Tenant, feature: string) => t.features.includes(feature) || t.readOnlyFeatures.includes(feature)

export type Area = Extract<Page, { at: 'queue' | 'ward' | 'emergency' | 'lab-alerts' | 'samples' | 'tasks' | 'shifts' }>['at']
const AREAS: { at: Area; needs: string[]; feature?: string }[] = [
  { at: 'emergency', needs: ['er:read'], feature: 'emergency' }, { at: 'lab-alerts', needs: ['clinical:read', 'lab:write', 'lab:verify'] }, { at: 'queue', needs: ['appointments:read'] },
  { at: 'ward', needs: ['ipd:read'], feature: 'ipd' }, { at: 'samples', needs: ['lab:write'], feature: 'lab' }, { at: 'tasks', needs: [], feature: 'tasks' }, { at: 'shifts', needs: [], feature: 'workforce' },
]
/** The places where this person has work, the most urgent kind first. */
export const areasFor = (me: Me): Area[] => AREAS.filter((a) => (!a.needs.length || holds(me.permissions, ...a.needs)) && (!a.feature || uses(me.tenant, a.feature))).map((a) => a.at)

/** Why nothing new can be started at this hospital right now, or null. Care for the people who are already there goes on whatever this says. */
export function closedFor(t: Tenant, now: number): string | null {
  const ended = t.status === 'TRIAL' && !!t.trialEndsAt && Date.parse(t.trialEndsAt) <= now
  if (t.status !== 'SUSPENDED' && t.status !== 'CLOSED' && !ended) return null
  return `${t.status === 'CLOSED' ? 'This hospital account is closed' : t.status === 'SUSPENDED' ? 'This hospital account is on hold' : 'The free trial has ended'}. New visits cannot be started. Vitals, notes and care for patients who are here still work. Please tell your administrator.`
}

/** Notifications and the alert list name places in the web app. These are the ones that exist on the phone. */
export function pageFor(href: string, me: Me): Page | null {
  const path = href.split('?')[0]!, areas = areasFor(me)
  const at: Record<string, Area> = { '/lab': 'lab-alerts', '/tasks': 'tasks', '/consultations': 'queue', '/appointments': 'queue', '/ipd': 'ward', '/emergency': 'emergency', '/workforce': 'shifts', '/roster': 'shifts', 'lab-alerts': 'lab-alerts', tasks: 'tasks', queue: 'queue', ward: 'ward', emergency: 'emergency', shifts: 'shifts' }
  const area = at[path]
  if (area && areas.includes(area)) return { at: area }
  const p = /^\/patients\/([0-9a-f-]{36})$/.exec(path)
  return p && holds(me.permissions, 'patients:read') ? { at: 'patient', id: p[1]! } : null
}

/** The secret part of an invitation, from a pasted link, an opened link, or the bare code. */
export function inviteToken(text: string | null | undefined): string | null {
  const t = text?.trim() ?? ''
  const m = /\/join\/?#([A-Za-z0-9_-]{20,200})$/.exec(t) ?? /^([A-Za-z0-9_-]{20,200})$/.exec(t)
  return m ? m[1]! : null
}
/** How the sign-in ended, for the person who finds themselves outside again. */
export const lostWords = (code: string | undefined) =>
  code === 'SESSION_IDLE' ? 'You were signed out because the app was not used for a while. Work you saved on this phone is still here.'
    : code === 'SESSION_ENDED' ? 'This sign-in was ended, from another device or by your administrator. Work you saved on this phone is still here.'
      : 'Please sign in again. Work you saved on this phone is still here.'
