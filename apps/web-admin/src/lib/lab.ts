import type { useQueryClient } from '@tanstack/react-query'
import type { LabFlag, LabItem, LabVerification } from './types'

export const FLAG_CLS: Record<LabFlag, string> = {
  NORMAL: 'text-brand-700', LOW: 'text-amber-700', HIGH: 'text-amber-700', CRITICAL_LOW: 'font-bold text-red-600', CRITICAL_HIGH: 'font-bold text-red-600',
}
export const FLAG_LABEL: Record<LabFlag, string> = { NORMAL: 'Normal', LOW: 'Low', HIGH: 'High', CRITICAL_LOW: 'CRITICAL LOW', CRITICAL_HIGH: 'CRITICAL HIGH' }
export const isCritical = (f: LabFlag | null) => f === 'CRITICAL_LOW' || f === 'CRITICAL_HIGH'

/** How a released report was checked, in the same words the printed report uses. */
export const VERIFICATION: Record<LabVerification, string> = {
  SECOND_PERSON: 'Checked by a second person',
  SAME_PERSON: 'Entered and verified by the same person, as this hospital allows',
  AMENDER: 'Corrected value entered and issued by the same person',
  NOT_RECORDED: 'How it was verified was not recorded',
}

export const resultOf = (i: Pick<LabItem, 'resultValue' | 'resultText'>) => i.resultValue ?? i.resultText ?? ''
export const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
export const drName = (n: string) => `Dr ${n.replace(/^Dr\.?\s+/i, '')}`

/** Everything on screen that shows a result, an alert or a count of either. */
export const refreshLab = (qc: ReturnType<typeof useQueryClient>) => {
  for (const k of ['lab-orders', 'lab-stats', 'lab-alerts', 'lab-history', 'consult', 'patient-history', 'inbox', 'task-suggestions', 'invoices', 'collections']) void qc.invalidateQueries({ queryKey: [k] })
}
