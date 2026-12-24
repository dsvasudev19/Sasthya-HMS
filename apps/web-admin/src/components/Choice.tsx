import clsx from 'clsx'
import { useRef, type KeyboardEvent } from 'react'

/** A few choices side by side, one of them chosen. The arrow keys move, and typing the first letter picks it, so a form is filled without the mouse. */
export default function Choice<T extends string>({ value, onChange, options, label, clearable, disabled }: { value: T | ''; onChange: (v: T | '') => void; options: { value: T; label: string }[]; label: string; /** Pressing the chosen one again takes it away. */ clearable?: boolean; disabled?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const pick = (v: T) => { onChange(v); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[aria-checked=true]')?.focus()) }
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const at = options.findIndex((o) => o.value === value), d = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 0
    const hit = d ? options[(Math.max(at, d > 0 ? -1 : 0) + d + options.length) % options.length] : e.key.length === 1 && e.key !== ' ' ? options.find((o) => o.label.toLowerCase().startsWith(e.key.toLowerCase())) : undefined
    if (hit) { e.preventDefault(); pick(hit.value) }
  }
  return (
    <div ref={box} role="radiogroup" aria-label={label} onKeyDown={onKey} className="flex rounded-xl bg-surface p-1 ring-1 ring-line">
      {options.map((o, i) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={disabled} tabIndex={value === o.value || (!value && i === 0) ? 0 : -1} onClick={() => (clearable && value === o.value ? onChange('') : onChange(o.value))}
          className={clsx('flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium pointer-coarse:min-h-10 outline-none transition focus-visible:ring-4 focus-visible:ring-brand-200', value === o.value ? 'bg-white text-brand-700 shadow-sm ring-1 ring-line' : 'text-muted hover:text-ink')}>{o.label}</button>
      ))}
    </div>
  )
}
