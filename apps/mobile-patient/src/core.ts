import { createCore } from '@hms/mobile-core'

export const core = createCore({
  app: 'patient', oldKeys: { token: 'hms.patient.token' },
  // Their own records: useful at another hospital or in a village without signal, so kept for a month, always with their date.
  cacheHours: 24 * 30,
  projectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID, channel: { id: 'visits', name: 'Visits and reports', urgent: false },
})
export const api = core.api
export const post = <T,>(path: string, body: object = {}, key?: string) => api<T>(path, { method: 'POST', body: JSON.stringify(body), key })
