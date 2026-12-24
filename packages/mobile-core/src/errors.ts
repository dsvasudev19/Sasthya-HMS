/** What a failed request means for the person: `status` 0 is "nobody answered", which is never a reason to sign anyone out or throw their work away. */
export class ApiError extends Error {
  status: number
  code?: string
  body?: Record<string, unknown>
  constructor(status: number, message: string, body?: Record<string, unknown>) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
    this.code = typeof body?.['code'] === 'string' ? body['code'] : undefined
  }
  /** The server was not reached, or something in between answered for it. The same request may work in a minute. */
  get unreachable(): boolean { return this.status === 0 || this.status === 502 || this.status === 504 || (this.status === 503 && !this.code) }
  /** Worth sending again by itself later: nothing was decided about the request. */
  get temporary(): boolean { return this.unreachable || this.status === 503 || this.status === 429 || this.status === 408 || this.status === 500 }
}

const FIELD: Record<string, string> = {
  bpSystolic: 'Upper blood pressure', bpDiastolic: 'Lower blood pressure', systolic: 'Upper blood pressure', diastolic: 'Lower blood pressure', pulse: 'Pulse', tempC: 'Temperature', temperatureC: 'Temperature',
  spo2: 'Oxygen (SpO₂)', weightKg: 'Weight', heightCm: 'Height', respRate: 'Breathing rate', painScore: 'Pain score', gcs: 'GCS', phone: 'Mobile number', fullName: 'Name', dateOfBirth: 'Date of birth', birthYear: 'Year of birth', scheduledAt: 'Time', text: 'Note',
}
interface Issue { path?: (string | number)[]; message?: string; code?: string; minimum?: number; maximum?: number }
/** The server lists what is wrong field by field; a nurse needs one plain sentence. */
export function sayIssues(issues: unknown): string | null {
  if (!Array.isArray(issues) || issues.length === 0) return null
  return (issues as Issue[]).slice(0, 3).map((i) => {
    const key = String(i.path?.[i.path.length - 1] ?? ''), field = FIELD[key]
    const what = i.code === 'too_big' && i.maximum !== undefined ? `must be ${i.maximum} or less` : i.code === 'too_small' && i.minimum !== undefined ? `must be ${i.minimum} or more` : null
    return field && what ? `${field} ${what}` : field && /^(Invalid|Expected|Required)/i.test(i.message ?? '') ? `${field} is not right` : i.message ?? 'Something on this form is not right'
  }).join('. ')
}
