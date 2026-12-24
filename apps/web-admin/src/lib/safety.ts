import type { OverrideReason } from '@hms/contracts'
import type { QueryClient } from '@tanstack/react-query'
import { ApiError } from './api'

export type AllergyStatus = 'NOT_RECORDED' | 'NONE_KNOWN' | 'RECORDED'
export type AllergySeverity = 'MILD' | 'MODERATE' | 'SEVERE'
export interface AllergyItem { text: string; reaction: string | null; severity: AllergySeverity | null; recognised: boolean; note?: string }
export interface AllergyInfo { status: AllergyStatus; allergies: AllergyItem[]; confirmedAt: string | null; confirmedBy: string | null }
/** STOP needs a written reason, CHECK an acknowledgement, INFO is only shown. */
export interface SafetyAlert { key: string; kind: string; level: 'STOP' | 'CHECK' | 'INFO'; title: string; detail: string; lines: number[]; medicine: string | null; allergy: string | null; source: string | null }
export interface PrescriberReason { key: string; level: string; title: string; reason: string | null; by: string | null; at: string }
export interface SafetyResult { allergy: AllergyInfo | null; alerts: SafetyAlert[]; rules: number; reference: string; prescriber?: PrescriberReason[] }
/** What was answered so far, by alert. A CHECK that was ticked holds an empty string. */
export type Answers = Record<string, string>
/** With the reasons from the list: the code chosen, and the person's own words. */
export interface Reasoned { code?: OverrideReason; words?: string; ticked?: boolean }
export type ReasonedAnswers = Record<string, Reasoned>

/** Mirrors the server's rule so the button can say what is missing. The server decides. */
export const reasonOk = (text: string | undefined) => {
  const chars = [...(text ?? '').toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c))
  return chars.length >= 10 && new Set(chars).size >= 5
}
export const unanswered = (alerts: SafetyAlert[], answers: Answers) => alerts.filter((a) => a.level === 'STOP' ? !reasonOk(answers[a.key]) : a.level === 'CHECK' && answers[a.key] === undefined)
export const toAcknowledgements = (alerts: SafetyAlert[], answers: Answers) => alerts.filter((a) => a.level !== 'INFO' && answers[a.key] !== undefined).map((a) => ({ key: a.key, reason: answers[a.key]?.trim() || undefined }))

/** Red ones first, then amber; within a level the order the check gave. */
export const ranked = (alerts: SafetyAlert[]) => [...alerts].sort((a, b) => LEVEL[a.level] - LEVEL[b.level])
const LEVEL = { STOP: 0, CHECK: 1, INFO: 2 }
/** Nobody is asked for a reason the list already gives; "another reason" needs words. */
export const openAlerts = (alerts: SafetyAlert[], answers: ReasonedAnswers) => alerts.filter((a) => { const r = answers[a.key]; return a.level === 'STOP' ? !r?.code || (r.code === 'OTHER' && !reasonOk(r.words)) : a.level === 'CHECK' && !r?.ticked })
export const toOverrides = (alerts: SafetyAlert[], answers: ReasonedAnswers) => alerts.filter((a) => a.level !== 'INFO' && answers[a.key]).map((a) => ({ key: a.key, code: answers[a.key]!.code, reason: answers[a.key]!.words?.trim() || undefined }))

/** The alerts a refused signature or sale came back with, if that is why it was refused. */
export const alertsIn = (e: unknown): SafetyResult | null => (e instanceof ApiError && e.code === 'SAFETY_ALERTS' && e.body && Array.isArray(e.body['alerts']) ? (e.body as unknown as SafetyResult) : null)

/** Everything on screen that shows or depends on a patient's allergies. */
export const refreshAllergies = (qc: QueryClient) => { for (const k of ['allergies', 'patient-history', 'patient', 'safety-check', 'pos-safety', 'pharmacy-rx', 'ipd', 'er', 'consult']) void qc.invalidateQueries({ queryKey: [k] }) }
