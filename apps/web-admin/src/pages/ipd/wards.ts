import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../../auth'
import { toast } from '../../components/ui'
import { api } from '../../lib/api'
import type { AllergyStatus } from '../../lib/safety'
import { refreshStay, type AlertInfo, type Due, type PlanInfo, type Score } from './care'

export interface Care { plan: PlanInfo | null; latest: { at: string; score: Score | null } | null; due: Due; alert: AlertInfo | null; dosesDue: number; dosesLate: number }
export interface InBed { id: string; admissionNo: string; patientName: string; patientNo: string; admittedAt: string; expectedDischargeOn: string | null; doctorName: string | null; allergies: string[]; allergyStatus: AllergyStatus; leaving: boolean; /** Only for people who may open the clinical record. */ care: Care | null }
export type BedStatus = 'AVAILABLE' | 'OCCUPIED' | 'CLEANING' | 'MAINTENANCE'
export interface Bed { id: string; code: string; status: BedStatus; active: boolean; admission: InBed | null }
export interface Ward { id: string; name: string; kind: string; dailyRatePaise: number; active: boolean; beds: Bed[] }
export interface Overview { wards: Ward[]; totals: { beds: number; occupied: number; available: number; cleaning: number; maintenance: number; occupancyPct: number }; today: { admissions: number; discharges: number } }
export const KINDS = [['GENERAL', 'General'], ['SEMI_PRIVATE', 'Semi-private'], ['PRIVATE', 'Private'], ['ICU', 'ICU, CCU or ICCU'], ['NICU', 'NICU'], ['MATERNITY', 'Maternity'], ['EMERGENCY', 'Emergency'], ['DAY_CARE', 'Day care']] as const

export const useOverview = () => { const { branchId } = useAuth(); return useQuery({ queryKey: ['ipd', 'overview', branchId], queryFn: () => api<Overview>('/ipd/overview'), refetchInterval: 20_000 }) }
export function useBed() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ bed, status }: { bed: Bed; status: 'AVAILABLE' | 'CLEANING' | 'MAINTENANCE' }) => api(`/ipd/beds/${bed.id}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
    onSuccess: (_r, { bed, status }) => { refreshStay(qc); toast(`Bed ${bed.code} is ${status === 'AVAILABLE' ? 'free' : status === 'CLEANING' ? 'waiting to be cleaned' : 'out of service'}`) },
    onError: (e, { bed }) => { refreshStay(qc); toast(`Bed ${bed.code} was not changed. ${e.message}`, 'bad') },
  })
}
/** Who needs someone first: an alert nobody answered, then the level, then the score. */
export const risk = (c: Care | null) => (c ? (c.alert ? 1000 + (c.alert.overdue ? 500 : 0) : 0) + (c.latest?.score?.level ?? 0) * 100 + (c.latest?.score?.total ?? c.latest?.score?.atLeast ?? 0) : 0)
