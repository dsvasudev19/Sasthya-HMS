import { NO_SCORE, RESPONSE, type Level, type News2, type NoScore } from '@hms/clinical-safety/news2'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { api } from '../../lib/api'
import type { AllergyStatus } from '../../lib/safety'

// What every ward screen shares: the shapes the server sends, how a score and a due time look, and how times are written.

export interface Vitals { respRate?: number; spo2?: number; oxygen?: boolean; oxygenLitres?: number; systolic?: number; diastolic?: number; pulse?: number; acvpu?: 'A' | 'C' | 'V' | 'P' | 'U'; temperatureC?: number; painScore?: number; glucose?: number }
export type Reading = 'respRate' | 'spo2' | 'systolic' | 'diastolic' | 'pulse' | 'temperatureC'
export interface Score extends Pick<News2, 'scale' | 'points' | 'missing' | 'total' | 'atLeast' | 'level'> { why: NoScore | null; outside: { reading: Reading; side: 'LOW' | 'HIGH' }[] }
export interface Due { dueAt: string; state: 'OK' | 'DUE' | 'LATE'; everyMinutes: number | null; continuous: boolean; planned: boolean; why: 'NEVER' | 'INCOMPLETE' | null }
export interface AlertInfo { id: string; level: Level; score: number; complete: boolean; since: string; raisedAt: string; reminders: number; overdue: boolean; /** LIMIT: a reading outside a limit set in intensive care. */ kind?: 'SCORE' | 'LIMIT'; crossed?: { field: string; side: 'LOW' | 'HIGH'; value: number; limit: number; at: string }[] }
export interface PlanInfo { spo2Scale: 1 | 2; pregnant: boolean | null; intervalMinutes: number | null; reason: string | null; createdAt: string; by?: string | null }
export interface Watch { plan: PlanInfo | null; latest: { at: string; score: Score | null; vitals?: Vitals } | null; due: Due; alert: AlertInfo | null }
export interface WardSettings {
  everyMinutes: { none: number; low: number; urgent: number; high: number; unscored: number }; lateAfterMinutes: number; remindMinutes: number; doseLateMinutes: number
  secondCheck: 'ASKED' | 'LISTED' | 'ALL'; secondCheckMedicines: string[]; fluidDayStartsAt: number
  ranges: { group: 'CHILD' | 'PREGNANCY'; fromMonths?: number; toMonths?: number; reading: Reading; low?: number; high?: number }[]; credit: string
}
export interface Note { id: string; kind: 'NOTE' | 'VITALS' | 'ROUND' | 'ORDER'; text: string | null; vitals: Vitals | null; score: Score | null; corrects: string | null; reason: string | null; /** When it was made; later than that it reached the hospital if it waited on a phone. */ recordedAt: string; sentLate: boolean; createdAt: string; author: string | null }
export interface Replaced extends Note { withdrawn: boolean; why: string | null; replacedAt: string; replacedBy: string | null; byId: string }
export interface Stay { id: string; ward: string; bed: string; dailyRatePaise: number; fromAt: string; toAt: string | null; days: number; amountPaise: number }
export interface Adm {
  id: string; admissionNo: string; status: 'ADMITTED' | 'DISCHARGED' | 'CANCELLED'; admittedAt: string; dischargedAt: string | null; dischargeType: string | null; reason: string; provisionalDiagnosis: string | null; expectedDischargeOn: string | null; billStatus: string
  summary: Record<string, unknown> & { diagnosis: string } | null; invoiceId: string | null; doctorId: string; doctorName: string | null; bed: { id: string; code: string; ward: string } | null; /** In an intensive care bed at some time of this stay. */ intensive: boolean; stays: Stay[]; bedChargesPaise: number; notes: Note[]; replaced: Replaced[]
  emergency: { id: string; arrivalNo: string; arrivedAt: string } | null
  /** What this person may do on this page, from the server. */
  may: { readNotes: boolean; nursingNotes: boolean; doctorNotes: boolean; medicines: boolean; summaryPdf: boolean }
  patient: { id: string; fullName: string; patientNo: string; gender: string | null; dateOfBirth: string | null; dobEstimated?: boolean; phone: string | null; allergies: string[]; allergyStatus: AllergyStatus }
}

export const dr = (n: string | null | undefined) => (n ? `Dr ${n.replace(/^Dr\.?\s+/i, '')}` : 'no doctor')
export const dayNo = (admittedAt: string, end?: string | null) => Math.max(1, Math.ceil(((end ? new Date(end) : new Date()).getTime() - new Date(admittedAt).getTime()) / 86_400_000))
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()
/** "2:30 pm" today, "23 Dec, 2:30 pm" otherwise. */
export const when = (iso: string) => { const d = new Date(iso), t = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }); return sameDay(d, new Date()) ? t : `${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${t}` }
export const inWords = (minutes: number) => { const m = Math.abs(Math.round(minutes)); return m < 1 ? 'now' : m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} h${m % 60 && m < 600 ? ` ${m % 60} min` : ''}` : `${Math.round(m / 1440)} days` }
export const minutesFrom = (iso: string) => (Date.now() - new Date(iso).getTime()) / 60_000
export const every = (minutes: number) => (minutes % 60 ? `every ${minutes} min` : minutes === 60 ? 'every hour' : `every ${minutes / 60} hours`)
/** For a date-and-time box, in the clock on the wall. */
export const localInput = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)

export const post = <T = unknown>(path: string, body: unknown, key?: string) => api<T>(path, { method: 'POST', body: JSON.stringify(body), ...(key ? { headers: { 'idempotency-key': key } } : {}) })
export const put = <T = unknown>(path: string, body: unknown) => api<T>(path, { method: 'PUT', body: JSON.stringify(body) })
export const refreshStay = (qc: QueryClient) => { for (const k of ['ipd', 'inbox']) void qc.invalidateQueries({ queryKey: [k] }) }

/** Red only for a score that asks for an emergency response, amber for an urgent one. */
const SCORE_TONE: Record<Level, string> = { 0: 'bg-slate-100 text-ink ring-line', 1: 'bg-slate-100 text-ink ring-line', 2: 'bg-amber-100 text-amber-900 ring-amber-300', 3: 'bg-amber-400 text-amber-950 ring-amber-500 dark:text-black', 4: 'bg-[#b91c1c] text-white ring-[#b91c1c]' }
export const scoreText = (s: Score | null | undefined) => (!s ? null : s.why === 'UNDER_16' || s.why === 'PREGNANT' ? null : s.total !== null ? String(s.total) : s.atLeast > 0 ? `${s.atLeast}+` : null)
/** The score in a box. "5+" means that something was not measured, so the real score is 5 or more. */
export function ScoreBox({ score, size = 'md' }: { score: Score | null | undefined; size?: 'sm' | 'md' | 'lg' }) {
  const t = scoreText(score), box = { sm: 'h-6 min-w-6 rounded-md px-1 text-xs', md: 'h-8 min-w-8 rounded-lg px-1.5 text-sm', lg: 'h-14 min-w-14 rounded-xl px-2 text-2xl' }[size]
  const say = !score ? 'No observations yet' : t === null ? (score.why ? NO_SCORE[score.why] : 'No score: readings are missing') : `Early-warning score ${score.total ?? `${score.atLeast} or more, not complete`}`
  return <span title={say} aria-label={say} className={clsx('inline-grid shrink-0 place-items-center font-bold tabular-nums ring-1', box, t === null ? 'bg-surface text-muted ring-line' : SCORE_TONE[score!.level])}>{t ?? '–'}</span>
}
/** What a level means, as a line on its own. */
export const LEVEL: Record<Level, string> = { 0: 'Score 0, routine', 1: 'Low score', 2: 'One reading scores 3', 3: 'Medium score', 4: 'High score' }
export const respond = (l: Level) => RESPONSE[l].who

/** The name of a reading inside a sentence: "breathing rate", "upper BP", but "SpO₂". */
export const inside = (label: string) => (/^[A-Z]([A-Z]| |pO)/.test(label) ? label : label[0]!.toLowerCase() + label.slice(1))
/** How a medicine is given, inside a sentence. */
export const how = (route: string) => (/^I[VM]$/.test(route) ? route : route.toLowerCase())
/** How long an alert has been waiting for someone. */
export const unansweredFor = (since: string) => (minutesFrom(since) < 1 ? 'Raised just now, not answered yet' : `Not answered for ${inWords(minutesFrom(since))}`)

/** When the next set is due, in one short phrase, and whether it is late. */
export function dueText(d: Due): string {
  const m = minutesFrom(d.dueAt)
  if (d.why === 'NEVER') return m > 1 ? `No observations for ${inWords(m)}` : 'First observations due now'
  if (d.why === 'INCOMPLETE' && d.state !== 'OK') return 'Last set is not complete'
  return d.state === 'OK' ? `Observations in ${inWords(m)}` : d.state === 'DUE' ? 'Observations due now' : `Observations ${inWords(m)} late`
}
export const DUE_TONE = { OK: 'text-muted', DUE: 'text-amber-800', LATE: 'font-semibold text-red-700' } as const

export const ACVPU: { value: NonNullable<Vitals['acvpu']>; label: string }[] = [{ value: 'A', label: 'Alert' }, { value: 'C', label: 'New confusion' }, { value: 'V', label: 'Responds to voice' }, { value: 'P', label: 'Responds to pain' }, { value: 'U', label: 'Unresponsive' }]
export const acvpuLabel = (v?: string) => ACVPU.find((x) => x.value === v)?.label ?? '-'
export const READING: Record<Reading, string> = { respRate: 'Breathing rate', spo2: 'SpO₂', systolic: 'Upper BP', diastolic: 'Lower BP', pulse: 'Pulse', temperatureC: 'Temperature' }

/** One set of readings in a line: "BP 120/80 · Pulse 88 · SpO₂ 97% on 2 L". */
export function vitalsLine(v: Vitals | null | undefined): string {
  if (!v) return ''
  return [
    v.systolic !== undefined || v.diastolic !== undefined ? `BP ${v.systolic ?? '-'}/${v.diastolic ?? '-'}` : '', v.pulse !== undefined ? `Pulse ${v.pulse}` : '', v.respRate !== undefined ? `Breathing ${v.respRate}` : '',
    v.spo2 !== undefined ? `SpO₂ ${v.spo2}%${v.oxygen === undefined ? '' : v.oxygen ? ` on oxygen${v.oxygenLitres ? ` ${v.oxygenLitres} L` : ''}` : ' on air'}` : v.oxygen ? 'On oxygen' : '',
    v.temperatureC !== undefined ? `${v.temperatureC} °C` : '', v.acvpu ? acvpuLabel(v.acvpu) : '', v.painScore !== undefined ? `Pain ${v.painScore}/10` : '', v.glucose !== undefined ? `Sugar ${v.glucose} mg/dl` : '',
  ].filter(Boolean).join(' · ')
}

/** The doctors a patient can be put under. An owner or administrator is one only when they have a doctor's profile. */
export const useDoctors = (enabled = true) => {
  const q = useQuery({ queryKey: ['doctors'], queryFn: () => api<{ id: string; name: string | null; isDoctor: boolean; hasProfile: boolean }[]>('/doctors'), enabled })
  return { error: q.error, options: (q.data ?? []).filter((d) => d.isDoctor || d.hasProfile).map((d) => ({ value: d.id, label: d.name ? dr(d.name) : 'Doctor' })) }
}
