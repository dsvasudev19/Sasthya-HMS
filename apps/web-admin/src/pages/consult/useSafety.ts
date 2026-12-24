import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api } from '../../lib/api'
import type { SafetyResult } from '../../lib/safety'
import type { RxItem } from '../../lib/types'

/** Compares the medicines on screen with the allergies, each other and what is still running, while they are written. The server checks again, and decides, at signing. */
export function useSafety(appointmentId: string, items: RxItem[], enabled: boolean) {
  // The names and stock links decide what the check says; doses and notes do not, so typing those does not ask again.
  const key = JSON.stringify(items.map((i) => ({ medicineId: i.medicineId ?? undefined, name: i.name.trim() })))
  const [asked, setAsked] = useState(key)
  useEffect(() => { const t = setTimeout(() => setAsked(key), 250); return () => clearTimeout(t) }, [key])
  const q = useQuery({ queryKey: ['safety-check', appointmentId, asked], queryFn: () => api<SafetyResult>(`/appointments/${appointmentId}/safety-check`, { method: 'POST', body: `{"items":${asked}}` }), enabled: enabled && asked !== '[]' })
  const none = items.length === 0
  // Alerts point at lines by position, so they are shown only while they describe the list on screen.
  return { result: !none && asked === key ? q.data : undefined, checking: enabled && !none && !q.error && (asked !== key || q.isFetching), down: !none && !!q.error, retry: () => void q.refetch() }
}
