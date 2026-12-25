import type { DoseUnit, Limit, LineKind, VentKind } from '@hms/clinical-safety/icu'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../lib/api'
import { post, refreshStay, when, type AlertInfo } from '../ipd/care'
import type { AllergyStatus } from '../../lib/safety'

// The shapes the server sends for intensive care. Everything is kept under the wards' own key, so that a change made on either screen shows on both.
export { post, refreshStay, when }

export interface Person { id: string; fullName: string; patientNo: string; dateOfBirth: string | null; dobEstimated?: boolean; gender: string | null; allergies: string[]; allergyStatus: AllergyStatus }
export interface Corrected { was: string; by: string | null; reason: string }
export interface Cell { id: string; source: 'ICU' | 'WARD'; field: string; value: number | null; choice: string | null; at: string; writtenAt: string | null; by: string | null; device: string | null; corrected: Corrected | null; limit: 'LOW' | 'HIGH' | null }
export interface FluidRow { id: string; direction: 'IN' | 'OUT'; kind: string; ml: number; at: string; note: string | null; by: string | null; writtenAt: string | null; corrected: Corrected | null }
export interface Rate { id: string; at: string; rateMlH: number; dose: number | null; ended: boolean; note: string | null; by: string | null; writtenAt: string | null; corrected: Corrected | null }
export interface Run { id: string; name: string; orderId: string; orderDose: string; instructions: string | null; orderStopped: { at: string; reason: string | null } | null; amount: number | null; amountUnit: string | null; volumeMl: number; doseUnit: DoseUnit; weightKg: number | null; agent: string | null; startedAt: string; ended: string | null; rateMlH: number; dose: number | null; formula: string | null; givenMl: number }
export interface Waiting { id: string; field: string; value: number; at: string; device: string; bed: string }
export interface LineRow { id: string; kind: LineKind; label: string; site: string; detail: string | null; insertedAt: string; elsewhere: boolean; removedAt: string | null; removedWhy: string | null; day: number }
export interface VentRow { id: string; kind: VentKind; label: string; startedAt: string; endedAt: string | null; endNote: string | null; day: number }
export interface Sheet {
  day: string; today: string; from: string; to: string; startsAt: number; now: string; cells: Cell[]; cuff: { at: string; map: number }[]; limits: Limit[]; limitsBy: { by: string | null; at: string; reason: string } | null
  infusions: (Run & { rates: Rate[]; perHour: number[] })[]; lines: LineRow[]; vent: VentRow[]; fluids: FluidRow[]; perHour: { inMl: number; pumpMl: number; outMl: number; balanceMl: number; stayMl: number }[]
  totals: { inMl: number; pumpedMl: number; outMl: number; balanceMl: number; stayMl: number }; waiting: Waiting[]; settings: { everyMinutes: number; lateMinutes: number; sedation: Scale | null }; credit: string; may: { chart: boolean }
}
export interface Scale { name: string; low: number; high: number }
export interface Part { system: string; points: number | null; atLeast: number; used: string; missing: string | null; note?: string; assumed?: { reason: string } }
export interface Score { from: string; to: string; parts: Part[]; total: number | null; atLeast: number; missing: string[]; credit: string }
export interface Answer { item: string; answer: 'DONE' | 'NOT_DONE' | 'NOT_NEEDED'; note?: string }
export interface Stay {
  id: string; admissionNo: string; status: string; admittedAt: string; dischargedAt: string | null; patient: Person; doctorId: string; doctorName: string | null; bed: { code: string; ward: string } | null; here: boolean
  times: { from: string; to: string | null; beds: string[]; cameFrom: string | null; wentTo: string | null }[]; weightKg: number | null; settings: { sedation: Scale | null; againMinutes: number }
  limits: { inForce: Limit[]; own: { limits: Limit[]; by: string | null; at: string; reason: string } | null; hospital: Limit[] }; alerts: (AlertInfo & { status: string; by: string | null; at: string | null; action: string | null })[]
  infusionOrders: { id: string; name: string; dose: string; route: string; instructions: string | null; secondCheck: boolean; agent: string | null; running: boolean }[]; infusions: (Run & { startedBy: string | null; secondBy: string | null })[]
  lines: (LineRow & { by: string | null; removedBy: string | null; withdrawn: { by: string | null; reason: string } | null })[]; ventilation: (VentRow & { by: string | null; endedBy: string | null; withdrawn: { by: string | null; reason: string } | null })[]; ventCharge: { description: string; quantity: number; unitPaise: number; status: string }[]
  goals: { id: string; day: string; text: string; by: string | null; outcome: 'MET' | 'NOT_MET' | 'DROPPED' | null; note: string | null; closedBy: string | null; closedAt: string | null }[]; rounds: { id: string; text: string | null; at: string; by: string | null }[]
  bundles: { id: string; name: string; items: string[]; applies: boolean; onlyWith: string[] }[]; checks: { id: string; bundleId: string; name: string; shift: string; shiftDate: string; answers: Answer[]; by: string | null; at: string; corrected: string | null }[]
  scores: { id: string; from: string; to: string; total: number | null; atLeast: number; by: string | null; at: string; parts: Part[] }[]; may: { chart: boolean; pump: boolean; decide: boolean }
}
export const FLUID = { IN: [['ORAL', 'By mouth'], ['IV', 'IV fluid'], ['BLOOD', 'Blood, plasma'], ['TUBE_FEED', 'Tube feed'], ['OTHER', 'Other, in']], OUT: [['URINE', 'Urine'], ['DRAIN', 'Drains'], ['ASPIRATE', 'Aspirate'], ['VOMIT', 'Vomit'], ['STOOL', 'Loose stool'], ['OTHER', 'Other, out']] } as const
export const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('en-IN')}`
export const shiftDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
export const hourName = (d: Date) => d.toLocaleTimeString('en-IN', { hour: 'numeric' }).replace(/\s/, ' ')
export const useStay = (id: string) => useQuery({ queryKey: ['ipd', 'icu', id], queryFn: () => api<Stay>(`/icu/admissions/${id}`), refetchInterval: 60_000 })
export const useSheet = (id: string, day: string | null) => useQuery({ queryKey: ['ipd', 'icu-sheet', id, day], queryFn: () => api<Sheet>(`/icu/admissions/${id}/flowsheet${day ? `?day=${day}` : ''}`), refetchInterval: 60_000, placeholderData: (d) => d })
/** Digits, one point and a leading minus: what a reading can be typed as. */
export const numeric = (s: string) => s.replace(',', '.').replace(/[^\d.-]/g, '').replace(/(?!^)-/g, '').replace(/(\..*)\./g, '$1').slice(0, 8)
