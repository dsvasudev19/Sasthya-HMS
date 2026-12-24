import { addDaysTo, istDate } from '@hms/contracts'

export type Preset = 'today' | '7' | '30' | 'month' | 'last' | 'year' | 'custom'
const monthStart = (d: string) => `${d.slice(0, 8)}01`
/** Accounts and GST run from 1 April. */
const yearStart = (d: string) => `${Number(d.slice(5, 7)) >= 4 ? d.slice(0, 4) : Number(d.slice(0, 4)) - 1}-04-01`
export const PRESETS: { value: Preset; label: string; range: () => [string, string] }[] = [
  { value: 'today', label: 'Today', range: () => [istDate(), istDate()] },
  { value: '7', label: 'Last 7 days', range: () => [addDaysTo(istDate(), -6), istDate()] },
  { value: '30', label: 'Last 30 days', range: () => [addDaysTo(istDate(), -29), istDate()] },
  { value: 'month', label: 'This month', range: () => [monthStart(istDate()), istDate()] },
  { value: 'last', label: 'Last month', range: () => { const end = addDaysTo(monthStart(istDate()), -1); return [monthStart(end), end] } },
  { value: 'year', label: 'This financial year', range: () => [yearStart(istDate()), istDate()] },
]
export const rangeOf = (p: Preset): [string, string] => (PRESETS.find((x) => x.value === p) ?? PRESETS[3]!).range()
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1
export const everyDay = (from: string, to: string) => Array.from({ length: Math.max(0, daysBetween(from, to)) }, (_, i) => addDaysTo(from, i))
