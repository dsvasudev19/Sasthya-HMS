import type { useQueryClient } from '@tanstack/react-query'

export interface CodeHit { system: string; version: string; code: string; title: string; billable?: boolean }
export interface Dx { id?: string; stage: 'PROVISIONAL' | 'FINAL'; role: 'PRINCIPAL' | 'SECONDARY'; certainty: 'SUSPECTED' | 'CONFIRMED' | 'RULED_OUT'; system: string | null; version: string | null; code: string | null; text: string; recordedByName?: string | null }
export interface Person { id: string; fullName: string; patientNo: string; gender: string | null; dateOfBirth: string | null; dobEstimated: boolean }
export interface CaseFile { id: string; patient: Person; admissionId: string; admissionNo: string; admittedAt: string; dischargedAt: string | null; dischargeType: string | null; doctorId: string; doctorName: string | null; ward: string | null; missing: number; coded: boolean; receivedAt: string | null; location: string | null; heldBy: string | null; dueBack: string | null; lockedAt: string | null; holdReason: string | null; holdAt: string | null; keepUntil: string | null; openDeficiencies: number; medicoLegal: boolean | null }
export interface FileItem { key: string; label: string; auto: string | null; state: 'PRESENT' | 'MISSING' | 'NOT_NEEDED'; by: 'SYSTEM' | 'PERSON' | null; note: string | null; markedByName: string | null; markedAt: string | null; mayTick: boolean }
export interface FileDetail extends CaseFile {
  lockedByName: string | null; holdByName: string | null; summary: Record<string, string> | null; reason: string | null; surgeries: { id: string; procedure: string; status: string; on: string; surgeonName: string | null }[]; items: FileItem[]
  deficiencies: { id: string; itemKey: string; label: string; doctorId: string; doctorName: string | null; dueAt: string; reminders: number; remindedAt: string | null; raisedAt: string; resolvedAt: string | null }[]
  movements: { id: string; kind: string; toWhom: string | null; purpose: string | null; location: string | null; dueBack: string | null; movedAt: string; movedByName: string | null }[]
  amendments: { id: string; text: string; reason: string; createdAt: string; writtenByName: string | null }[]; may: { manage: boolean; code: boolean; amend: boolean }
}
export interface Change { id: string; before: Record<string, unknown>; after: Record<string, unknown>; reason: string; changedAt: string; changedByName: string | null }
export const CERTAINTY = { SUSPECTED: 'Suspected', CONFIRMED: 'Confirmed', RULED_OUT: 'Ruled out' } as const
export const DISCHARGE: Record<string, string> = { RECOVERED: 'Recovered', REFERRED: 'Referred elsewhere', LAMA: 'Left against advice', ABSCONDED: 'Absconded', DEATH: 'Death' }
export const refreshRecords = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['records', 'diagnoses', 'procedures', 'patient-history', 'tasks', 'inbox']) void qc.invalidateQueries({ queryKey: [k] }) }
/** A stored calendar day, whatever the time zone of this computer. */
export const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '-')
