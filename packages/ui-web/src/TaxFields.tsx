import { GST_STATES, gstinProblem, isHsn } from '@hms/billing-core/gst'
import { inputCls } from './ui'
import Select from './Select'

const STATES = Object.entries(GST_STATES).map(([value, label]) => ({ value, label: `${label} (${value})` })).sort((a, b) => a.label.localeCompare(b.label))

/** Says what is wrong while the number is still in front of the person, and names the State when it is right. */
export function GstinInput({ value, onChange, placeholder, disabled, ariaLabel }: { value: string; onChange: (v: string) => void; placeholder?: string; disabled?: boolean; ariaLabel?: string }) {
  const problem = value.length === 15 ? gstinProblem(value) : value ? `${value.length} of 15 characters` : null
  return (
    <>
      <input className={`${inputCls} font-mono uppercase placeholder:font-sans placeholder:normal-case`} maxLength={15} spellCheck={false} autoComplete="off" value={value} disabled={disabled} placeholder={placeholder} aria-label={ariaLabel} aria-invalid={value.length === 15 && !!problem}
        onChange={(e) => onChange(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, ''))} />
      {value && <span role="status" className={`mt-1 block text-xs font-normal ${problem ? (value.length === 15 ? 'text-red-600' : 'text-muted') : 'text-brand-700'}`}>{problem ?? `${GST_STATES[value.slice(0, 2)]}, correct format`}</span>}
    </>
  )
}
export const gstinReady = (v: string) => v === '' || gstinProblem(v) === null

export function StateSelect({ value, onChange, placeholder = 'Choose the State', disabled }: { value: string; onChange: (v: string) => void; placeholder?: string; disabled?: boolean }) {
  return <Select value={value} onChange={onChange} options={STATES} placeholder={placeholder} disabled={disabled} ariaLabel="State" />
}

export function HsnInput({ value, onChange, list, placeholder, ariaLabel, className = '' }: { value: string; onChange: (v: string) => void; list?: string; placeholder?: string; ariaLabel?: string; className?: string }) {
  return <input className={`${inputCls} ${className} ${value && !isHsn(value) ? '!border-red-300' : ''}`} inputMode="numeric" maxLength={8} list={list} value={value} placeholder={placeholder} aria-label={ariaLabel} aria-invalid={!!value && !isHsn(value)} onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} />
}
export const hsnReady = (v: string) => v === '' || isHsn(v)
export const HSN_HINT = 'An HSN or SAC code has 4, 6 or 8 digits.'
