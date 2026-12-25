import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { inputCls } from '../../components/ui'
import { fmtDate } from '../../lib/format'

/**
 * "08/27", "0827", "8/2027" or "31/08/2027", the way a strip or a bill prints it, as a date. A month on its own means its last day.
 * Null while it is not a date yet.
 */
export function readExpiry(text: string): string | null {
  const t = text.trim()
  const on = (y: number, m: number, d?: number) => {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate(), day = d ?? last
    return m >= 1 && m <= 12 && day >= 1 && day <= last && y >= 2000 && y < 2100 ? `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}` : null
  }
  let m = /^(\d{1,2})[/\-. ](\d{2}|\d{4})$/.exec(t) ?? /^(\d{2})(\d{2}|\d{4})$/.exec(t)
  if (m) return on(m[2]!.length === 2 ? 2000 + Number(m[2]) : Number(m[2]), Number(m[1]))
  m = /^(\d{1,2})[/\-. ](\d{1,2})[/\-. ](\d{2}|\d{4})$/.exec(t)
  if (m) return on(m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]), Number(m[2]), Number(m[1]))
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t)
  return m ? on(Number(m[1]), Number(m[2]), Number(m[3])) : null
}
const written = (iso: string) => { const [y, m, d] = iso.split('-'); return readExpiry(`${m}/${y!.slice(2)}`) === iso ? `${m}/${y!.slice(2)}` : `${d}/${m}/${y}` }

/** Expiry typed as MM/YY. `value` is the date, or empty while what is typed is not one. */
export default function ExpiryInput({ value, onChange, className, ...p }: { value: string; onChange: (iso: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(() => (value ? written(value) : ''))
  useEffect(() => { if (value && readExpiry(text) !== value) setText(written(value)); else if (!value && readExpiry(text)) setText('') }, [value]) // eslint-disable-line react-hooks/exhaustive-deps
  const wrong = text.length >= 4 && !readExpiry(text)
  return <input {...p} className={clsx(inputCls, wrong && '!border-red-400', className)} inputMode="numeric" placeholder="MM/YY" maxLength={10} title={value ? `Good until ${fmtDate(value)}` : 'Month and year from the strip, such as 08/27'} aria-invalid={wrong || undefined} value={text} onChange={(e) => { const v = e.target.value.replace(/[^\d/\-. ]/g, ''); setText(v); onChange(readExpiry(v) ?? '') }} />
}
