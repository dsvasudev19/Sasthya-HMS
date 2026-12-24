export { ApiError } from './errors'
export { API_URL, BUILD_PROBLEM, createCore, type Core } from './core'
export { OnScreen, useAction, useAppLock, useData, useOnline, useWaiting, type Loaded } from './hooks'
export type { Draft, Entry, EntryKind, Submitted } from './outbox'
export { deletePhoto, pickFile, readPhoto, uuid, type Picked } from './platform'
export { lockAvailable, unlock } from './lock'
export { readVitals, TRIAGE_VITALS, VISIT_VITALS, WARD_VITALS, type VitalField } from './vitals'
export { addDays, ago, clock, day, istToday, longDate, MONTH, stamp, WEEKDAY, ymd, type Lang } from './when'
/** A picture that came through the sign-in, for an <Image>. */
export const dataUri = (type: string, b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return `data:${type};base64,${btoa(s)}` }
