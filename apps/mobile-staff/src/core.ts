import { createCore } from '@hms/mobile-core'

export const core = createCore({
  app: 'staff', oldKeys: { token: 'hms.staff.token', refresh: 'hms.staff.token.refresh' }, refreshPath: '/auth/refresh',
  // A night and a day: longer than a dead spot, shorter than it takes for a ward list to become somebody else's ward.
  cacheHours: 24,
  projectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID, channels: { urgent: 'Urgent: critical results', other: 'Work alerts' },
})
export const api = core.api
export const post = <T,>(path: string, body: object = {}, key?: string) => api<T>(path, { method: 'POST', body: JSON.stringify(body), key })
export const patch = <T,>(path: string, body: object) => api<T>(path, { method: 'PATCH', body: JSON.stringify(body) })
