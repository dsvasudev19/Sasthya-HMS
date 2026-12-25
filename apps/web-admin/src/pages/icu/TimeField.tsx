import { useState } from 'react'
import { Field, inputCls } from '../../components/ui'
import { localInput } from '../ipd/care'

/** "Now", unless somebody says otherwise. The answer is a date-and-time box's value, or null for now. */
export default function TimeField({ value, onChange, label = 'Time' }: { value: string | null; onChange: (v: string | null) => void; label?: string }) {
  const [touched, setTouched] = useState(value !== null)
  return <Field label={label} group>{touched ? <input type="datetime-local" aria-label={label} className={inputCls} value={value ?? localInput()} max={localInput()} onChange={(e) => onChange(e.target.value)} /> : <button type="button" className="min-h-11 text-sm font-semibold text-brand-700 hover:underline" onClick={() => { setTouched(true); onChange(localInput()) }}>Now. Change it</button>}</Field>
}
export const timeBody = (key: string, v: string | null) => (v ? { [key]: new Date(v).toISOString() } : {})
