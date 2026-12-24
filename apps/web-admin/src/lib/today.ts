import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from '@hms/ui-web'
import { useEffect, useState } from 'react'
import { useAuth } from '../auth'
import { api, ApiError } from './api'
import type { Work } from './workspace'

/** Everything of today that changes when a visit does. */
export const VISIT_KEYS = ['overview', 'today', 'appointments', 'calendar', 'patient', 'tele-schedule', 'slots', 'inbox', 'desk-patient']

/** Today's work for whoever is signed in, kept fresh. All the first screens and the front desk read this one answer. */
export function useWork() {
  const { branchId } = useAuth()
  return useQuery({ queryKey: ['overview', 'work', branchId], queryFn: () => api<Work>('/workspace'), refetchInterval: 15_000, refetchOnWindowFocus: true })
}

/** The time, for "waiting 12 min": moves twice a minute, by the server's clock, because a desk computer's own is often wrong. */
export function useNow(server?: string) {
  const [ahead, setAhead] = useState(0), [now, setNow] = useState(() => Date.now())
  useEffect(() => { if (server) setAhead(new Date(server).getTime() - Date.now()) }, [server])
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])
  return now + ahead
}

interface Called { id: string; tokenNo: number | null; patient: { id: string; fullName: string } }
/** Calls the next patient, a particular one, or the same one again. */
export function useCalling(done?: (c: Called) => void) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { next: string | true } | { id: string; anyDoctor?: boolean }) => 'next' in v
      ? api<Called>('/desk/call-next', { method: 'POST', body: JSON.stringify(v.next === true ? {} : { doctorId: v.next }) })
      : api<Called>(`/appointments/${v.id}/call`, { method: 'POST', body: JSON.stringify({ anyDoctor: v.anyDoctor }) }),
    onSuccess: (c) => { toast(`Token ${c.tokenNo}, ${c.patient.fullName}, called in`); done?.(c) },
    onError: (e) => { if (!(e instanceof ApiError && e.code === 'OTHER_DOCTOR')) toast((e as Error).message, 'bad') },
    onSettled: () => { for (const k of VISIT_KEYS) void qc.invalidateQueries({ queryKey: [k] }) },
  })
}
