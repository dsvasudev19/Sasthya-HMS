import { Pill } from '@hms/ui-web'
import { scheduleBadge, type ScheduleClass } from '../../lib/tax'

export const medName = (m: { name: string; strength: string | null }) => `${m.name}${m.strength ? ` ${m.strength}` : ''}`

/** A cell that a spreadsheet would run as a formula is kept as text. */
const cell = (c: string | number) => `"${(typeof c === 'string' && /^[=+\-@\t\r]/.test(c) ? `'${c}` : String(c)).replace(/"/g, '""')}"`
export function csv(name: string, rows: (string | number)[][]) {
  const a = document.createElement('a')
  // The mark at the front tells Excel that names in Indian scripts are Unicode.
  a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\n')], { type: 'text/csv' }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}

interface Counted { onHand: number; packSize: number; packLabel: string; unitLabel?: string }
/** "12 strips + 3" for a medicine sold in packs; the plain number otherwise. Stock is always counted in single units. */
export function stockText(m: Counted) {
  if (m.packSize <= 1) return m.onHand.toLocaleString('en-IN')
  const packs = Math.floor(m.onHand / m.packSize), loose = m.onHand % m.packSize
  return packs > 0 ? `${packs} ${m.packLabel}${packs === 1 ? '' : 's'}${loose ? ` + ${loose}` : ''}` : `${loose} loose`
}
export const StockPill = ({ m, className }: { m: Counted & { reorderLevel: number }; className?: string }) => <Pill className={`${m.onHand === 0 ? 'bg-red-50 text-red-700' : m.onHand <= m.reorderLevel ? 'bg-amber-50 text-amber-800' : 'bg-surface text-ink'} ${className ?? ''}`}>{m.onHand === 0 ? 'Out' : stockText(m)}</Pill>
export const Schedule = ({ c }: { c: ScheduleClass }) => scheduleBadge(c) ? <span className="ml-2 inline-block whitespace-nowrap rounded bg-red-50 px-1.5 py-0.5 text-xs font-semibold text-red-700">{scheduleBadge(c)}</span> : null

const NEAR = 90 * 86_400_000
export const expiresSoon = (d: string | null | undefined) => !!d && new Date(d).getTime() - Date.now() < NEAR
/** "Aug 27", the way a strip prints it. */
export const monthYear = (d: string) => new Date(d).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })
