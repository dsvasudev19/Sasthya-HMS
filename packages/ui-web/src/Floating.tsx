import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

interface Pos { top?: number; bottom?: number; left: number; width: number; maxHeight: number }

/**
 * A popover rendered in a portal with fixed positioning, so it is never clipped by a modal or a scrolling container.
 * It opens below the anchor, or above when there is more room there, and closes on outside click, Escape, resize or scroll.
 */
export default function Floating({ anchor, open, onClose, children, maxHeight = 288, minWidth }: {
  anchor: RefObject<HTMLElement | null>
  open: boolean
  onClose: () => void
  children: ReactNode
  maxHeight?: number
  minWidth?: number
}) {
  const [pos, setPos] = useState<Pos | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const seen = useRef<string | null>(null)

  useLayoutEffect(() => {
    if (!open || !anchor.current) return
    const place = () => {
      if (!anchor.current) return
      const r = anchor.current.getBoundingClientRect()
      const below = window.innerHeight - r.bottom - 12
      const above = r.top - 12
      const flip = below < 180 && above > below
      const room = Math.min(maxHeight, flip ? above : below)
      const width = Math.max(r.width, minWidth ?? 0)
      const left = Math.min(r.left, window.innerWidth - width - 8)
      setPos(flip ? { bottom: window.innerHeight - r.top + 6, left, width, maxHeight: room } : { top: r.bottom + 6, left, width, maxHeight: room })
    }
    place()
    // What it hangs from can move without any scrolling, such as a dialog that grows when its content arrives.
    let at = '', frame = requestAnimationFrame(function follow() { const r = anchor.current?.getBoundingClientRect(), now = r ? `${r.top},${r.left},${r.width},${r.height}` : at; if (at && now !== at) place(); at = now; frame = requestAnimationFrame(follow) })
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open, anchor, maxHeight, minWidth])

  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => {
      const t = e.target as Node
      if (box.current?.contains(t) || anchor.current?.contains(t)) return
      onClose()
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    document.addEventListener('mousedown', down)
    // Tabbing on to the next field leaves the list behind as well.
    const away = (e: FocusEvent) => { const t = e.target as Node; if (!box.current?.contains(t) && !anchor.current?.contains(t)) onClose() }
    document.addEventListener('keydown', key, true)
    document.addEventListener('focusin', away)
    return () => { document.removeEventListener('focusin', away); document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key, true) }
  }, [open, onClose, anchor])

  // Moving through a long list with the arrow keys keeps the chosen line in sight.
  useEffect(() => {
    if (!open || !anchor.current) { seen.current = null; return }
    const field = anchor.current.matches('[aria-activedescendant]') ? anchor.current : anchor.current.querySelector('[aria-activedescendant]')
    const at = field?.getAttribute('aria-activedescendant')
    if (at && at !== seen.current) document.getElementById(at)?.scrollIntoView({ block: 'nearest' })
    seen.current = at ?? null
  })

  if (!open || !pos) return null
  return createPortal(
    <div
      ref={box}
      style={{ position: 'fixed', top: pos.top, bottom: pos.bottom, left: pos.left, width: pos.width, maxHeight: pos.maxHeight }}
      className="z-[70] flex flex-col overflow-y-auto rounded-2xl bg-white p-1.5 shadow-xl ring-1 ring-line [&>*]:shrink-0 [&>[role=listbox]]:min-h-16 [&>[role=listbox]]:shrink [&>[role=listbox]]:overflow-y-auto"
    >
      {children}
    </div>,
    document.body,
  )
}
