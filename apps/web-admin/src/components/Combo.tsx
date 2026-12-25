import clsx from 'clsx'
import { useCallback, useId, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import Floating from './Floating'
import { inputCls } from './ui'

export interface ComboOption { value: string; hint?: string; /** Other spellings that find it. */ also?: string[] }

/**
 * A box to type in, with the usual answers underneath. The list helps, it never decides: what is typed stands, and Enter takes a line from the list
 * only after an arrow key has chosen it. `onDone` runs on Enter, so a row can be filled in without the mouse.
 */
export default function Combo({ value, onChange, options, label, placeholder, tidy, onDone, disabled, className, invalid, maxLength = 60, inputRef, minWidth = 200 }: {
  value: string; onChange: (v: string) => void; options: ComboOption[]; label: string; placeholder?: string; /** Applied when the box is left: "bd" becomes 1-0-1. */ tidy?: (v: string) => string; onDone?: () => void
  disabled?: boolean; className?: string; invalid?: boolean; maxLength?: number; inputRef?: Ref<HTMLInputElement>; minWidth?: number
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  /** Until something is typed the whole list is offered, whatever the box already holds. */
  const [typed, setTyped] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const id = useId()
  const close = useCallback(() => { setOpen(false); setActive(-1) }, [])
  const q = value.trim().toLowerCase()
  const list = !typed || !q ? options : options.filter((o) => [o.value, ...(o.also ?? [])].some((x) => x.toLowerCase().startsWith(q)) || o.hint?.toLowerCase().includes(q))
  const take = (v: string) => { onChange(v); setTyped(false); close() }
  const finish = (v = value) => { const t = tidy ? tidy(v) : v.trim(); if (t !== value) onChange(t) }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!open) { setOpen(true); return } setActive((i) => (list.length ? (i + (e.key === 'ArrowDown' ? 1 : i < 0 ? 0 : -1) + list.length) % list.length : -1)) }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (open && list[active]) take(list[active].value); else { finish(); close(); onDone?.() } }
    else if (e.key === 'Tab') close()
  }
  return (
    <div ref={box} className={className}>
      <input ref={inputRef} role="combobox" aria-label={label} aria-expanded={open && list.length > 0} aria-controls={id} aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined} aria-invalid={invalid} autoComplete="off"
        className={clsx(inputCls, '!px-2.5 !py-2', invalid && '!border-red-400')} value={value} maxLength={maxLength} placeholder={placeholder} disabled={disabled}
        onChange={(e) => { onChange(e.target.value); setTyped(true); setActive(-1); setOpen(true) }} onFocus={(e) => { setTyped(false); setOpen(true); e.target.select() }} onBlur={() => { finish(); close() }} onKeyDown={onKey} />
      <Floating anchor={box} open={open && list.length > 0} onClose={close} minWidth={minWidth}>
        <ul id={id} role="listbox" aria-label={label}>
          {list.map((o, i) => (
            <li key={o.value} id={`${id}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); take(o.value) }}
              className={clsx('flex cursor-pointer items-baseline justify-between gap-3 rounded-lg px-2.5 py-1.5 text-sm', i === active && 'bg-brand-50')}>
              <span className="font-medium">{o.value}</span>{o.hint && <span className="truncate text-xs text-muted">{o.hint}</span>}
            </li>
          ))}
        </ul>
      </Floating>
    </div>
  )
}
