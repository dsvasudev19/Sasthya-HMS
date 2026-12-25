import { useQuery } from '@tanstack/react-query'
import { useAuth } from '../auth'
import { api } from './api'

export interface DoctorOption { id: string; name: string | null; isDoctor: boolean; hasProfile: boolean; specialty: string | null; branchIds: string[] }
export const drName = (name: string | null | undefined) => (name ? `Dr ${name.replace(/^Dr\.?\s+/i, '')}` : 'Doctor')

/** The doctors a visit can be booked with here. An owner or administrator who holds a doctor's permissions without seeing patients is left out, unless there is nobody else. */
export function useDoctors() {
  const { branchId } = useAuth()
  const q = useQuery({ queryKey: ['doctors', branchId], queryFn: () => api<DoctorOption[]>('/doctors'), staleTime: 60_000 })
  const seeing = q.data?.filter((d) => d.isDoctor || d.hasProfile)
  return { ...q, doctors: seeing?.length ? seeing : q.data ?? [] }
}
