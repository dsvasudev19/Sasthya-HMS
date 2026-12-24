import type { MedicineTaxIssue, TaxCategory } from '@hms/billing-core/gst'

/** The two boxes "is it taxed" and "at what rate" as one choice, because a rate without a category means nothing. */
export type Treatment = `TAXABLE:${number}` | 'NIL' | 'EXEMPT' | 'UNSPECIFIED' | ''

export const treatmentOf = (t: { taxCategory: TaxCategory; gstPercent: number }): Treatment => (t.taxCategory === 'TAXABLE' ? `TAXABLE:${t.gstPercent}` : t.taxCategory)
export const treatmentInput = (t: Treatment): { taxCategory: TaxCategory; gstPercent: number } | undefined =>
  t === '' ? undefined : t.startsWith('TAXABLE:') ? { taxCategory: 'TAXABLE', gstPercent: Number(t.slice(8)) } : { taxCategory: t as TaxCategory, gstPercent: 0 }

export const taxText = (t: { taxCategory: TaxCategory; gstPercent: number }) =>
  ({ TAXABLE: `${t.gstPercent}% GST`, NIL: 'Nil rated', EXEMPT: 'Exempt', UNSPECIFIED: 'Not decided' })[t.taxCategory]

/** Only rates in force today are offered. A saved rate that has ended is still shown, so nobody thinks it was changed for them. */
export function treatmentOptions(rates: number[], o: { goods: boolean; saved?: Treatment; undecided?: boolean }): { value: Treatment; label: string; hint?: string }[] {
  const list: { value: Treatment; label: string; hint?: string }[] = rates.map((r) => ({ value: `TAXABLE:${r}`, label: `${r}% GST` }))
  if (o.saved?.startsWith('TAXABLE:') && !list.some((x) => x.value === o.saved)) list.unshift({ value: o.saved, label: `${o.saved.slice(8)}% GST`, hint: 'No longer a GST rate' })
  if (o.goods) list.push({ value: 'NIL', label: 'Nil rated', hint: 'Named in the nil list' })
  list.push({ value: 'EXEMPT', label: 'Exempt', hint: o.goods ? undefined : 'Health care' })
  if (o.undecided || o.saved === 'UNSPECIFIED') list.push({ value: 'UNSPECIFIED', label: 'Not decided yet', hint: 'No GST is added' })
  return list
}

export const ISSUE: Record<MedicineTaxIssue, string> = {
  RATE_NOT_CHOSEN: 'No GST rate chosen', RATE_ENDED: 'Rate no longer in force', HSN_MISSING: 'No HSN code', HSN_INVALID: 'HSN code is not valid', HSN_TOO_SHORT: 'HSN code too short',
  MAY_BE_NIL: 'May be nil rated', SCHEDULE_NOT_CHOSEN: 'Schedule not chosen',
}
/** These two change the tax on a sale; the rest are details still to fill in. */
export const RATE_ISSUES: MedicineTaxIssue[] = ['RATE_NOT_CHOSEN', 'RATE_ENDED']

export type ScheduleClass = 'NONE' | 'H' | 'H1' | 'X' | 'UNCLASSIFIED'
export const SCHEDULE_OPTIONS: { value: ScheduleClass; label: string; hint?: string }[] = [
  { value: 'NONE', label: 'Not scheduled' }, { value: 'H', label: 'Schedule H' }, { value: 'H1', label: 'Schedule H1', hint: 'Separate register' }, { value: 'X', label: 'Schedule X', hint: 'Prescription in duplicate' },
]
export const scheduleBadge = (c: ScheduleClass) => (c === 'NONE' ? null : c === 'UNCLASSIFIED' ? 'Scheduled' : `Sch. ${c}`)
