import clsx from 'clsx'
import { ChevronDown, ChevronUp, Contrast, Download, Hand, Maximize, Ruler, SunMedium, X, ZoomIn, ZoomOut } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { downloadFile, fetchBlobUrl } from '../lib/api'
import { CannotShow, paint, readPicture, type Picture } from '../lib/dicomImage'
import type { ImageRow } from '../lib/imaging'

type Tool = 'window' | 'pan' | 'measure'
/** Usual windows for a CT, in Hounsfield units: centre and width. */
const PRESETS: [string, number, number][] = [['Soft tissue', 40, 400], ['Lung', -600, 1500], ['Bone', 400, 1800], ['Brain', 40, 80]]
interface Line { x1: number; y1: number; x2: number; y2: number }
const isDicom = (i: ImageRow) => i.kind === 'DICOM'
const MAX_KEPT = 24

/**
 * Looks at the pictures of a scan on this screen. It is not a reporting workstation: the monitor is not calibrated, and it says so on every picture.
 */
export default function ScanViewer({ images, start, title, onClose }: { images: ImageRow[]; start: string; title: string; onClose: () => void }) {
  const first = images.find((i) => i.id === start) ?? images[0]!
  const series = useMemo(() => {
    const m = new Map<string, ImageRow[]>()
    for (const i of images) { const k = i.seriesUid ?? i.id; m.set(k, [...(m.get(k) ?? []), i]) }
    return [...m.entries()].map(([key, rows]) => ({ key, rows, label: rows[0]!.seriesText || rows[0]!.fileName }))
  }, [images])
  const [key, setKey] = useState(first.seriesUid ?? first.id)
  const stack = useMemo(() => (series.find((s) => s.key === key)?.rows ?? []).flatMap((r) => Array.from({ length: isDicom(r) ? Math.max(1, r.frames ?? 1) : 1 }, (_, frame) => ({ row: r, frame }))), [series, key])
  const [at, setAt] = useState(() => Math.max(0, stack.findIndex((s) => s.row.id === start)))
  const now = stack[Math.min(at, stack.length - 1)]
  const [pic, setPic] = useState<Picture | null>(null)
  const [plain, setPlain] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [win, setWin] = useState<{ c: number; w: number } | null>(null)
  const [flip, setFlip] = useState(false)
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 })
  const [tool, setTool] = useState<Tool>('window')
  const [line, setLine] = useState<Line | null>(null)
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), dialog = useRef<HTMLDivElement>(null)
  const files = useRef(new Map<string, Uint8Array>()), drag = useRef<{ x: number; y: number; c: number; w: number; vx: number; vy: number } | null>(null)
  const [size, setSize] = useState({ w: 800, h: 600 })

  useEffect(() => { const el = box.current; if (!el) return; const o = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight })); o.observe(el); return () => o.disconnect() }, [])
  useEffect(() => { const before = document.activeElement as HTMLElement | null; dialog.current?.focus(); return () => before?.focus?.() }, [])

  // The window, the zoom and the inversion stay as they are while moving through one series. Another series starts afresh.
  const openSeries = (k: string) => { setKey(k); setAt(0); setWin(null); setFlip(false); setView({ zoom: 1, x: 0, y: 0 }); setLine(null) }
  const id = now?.row.id, frame = now?.frame ?? 0, dicom = now ? isDicom(now.row) : false
  useEffect(() => {
    if (!id) return
    let gone = false, shown: string | null = null
    setError(''); setLine(null)
    void (async () => {
      try {
        if (!dicom) { const f = await fetchBlobUrl(`/radiology/files/${id}/content`); shown = f.url; if (gone) URL.revokeObjectURL(f.url); else { setPic(null); setPlain(f.url) } return }
        let bytes = files.current.get(id)
        if (!bytes) {
          const f = await fetchBlobUrl(`/radiology/files/${id}/content`); bytes = new Uint8Array(await (await fetch(f.url)).arrayBuffer()); URL.revokeObjectURL(f.url)
          if (files.current.size >= MAX_KEPT) files.current.delete(files.current.keys().next().value!)
          files.current.set(id, bytes)
        }
        const p = await readPicture(bytes, frame)
        if (!gone) { setPlain(null); setPic(p) }
      } catch (e) { if (!gone) { setPic(null); setPlain(null); setError(e instanceof CannotShow || e instanceof Error ? e.message : 'This picture could not be opened.') } }
    })()
    return () => { gone = true; if (shown) URL.revokeObjectURL(shown) }
  }, [id, frame, dicom])

  const c = win?.c ?? pic?.center ?? 0, w = win?.w ?? pic?.width ?? 1
  const fit = pic ? Math.min(size.w / (pic.columns * (pic.spacing?.[1] ?? 1)), size.h / (pic.rows * (pic.spacing?.[0] ?? 1))) : 1
  // Pixels that are not square are drawn in their true proportion.
  const sx = fit * view.zoom * (pic?.spacing?.[1] ?? 1), sy = fit * view.zoom * (pic?.spacing?.[0] ?? 1)
  const ox = pic ? (size.w - pic.columns * sx) / 2 + view.x : 0, oy = pic ? (size.h - pic.rows * sy) / 2 + view.y : 0
  const painted = useMemo(() => { if (!pic) return null; const s = document.createElement('canvas'); s.width = pic.columns; s.height = pic.rows; s.getContext('2d')!.putImageData(paint(pic, c, w, flip), 0, 0); return s }, [pic, c, w, flip])
  useEffect(() => {
    const el = canvas.current; if (!el) return
    const dpr = window.devicePixelRatio || 1; el.width = size.w * dpr; el.height = size.h * dpr
    const g = el.getContext('2d')!; g.scale(dpr, dpr); g.fillStyle = '#000'; g.fillRect(0, 0, size.w, size.h)
    if (!painted || !pic) return
    g.imageSmoothingEnabled = sx < 3; g.drawImage(painted, ox, oy, pic.columns * sx, pic.rows * sy)
    if (line) { g.strokeStyle = '#facc15'; g.lineWidth = 2; g.beginPath(); g.moveTo(ox + line.x1 * sx, oy + line.y1 * sy); g.lineTo(ox + line.x2 * sx, oy + line.y2 * sy); g.stroke() }
  }, [painted, pic, size, sx, sy, ox, oy, line])
  const mm = line && pic?.spacing ? Math.hypot((line.x2 - line.x1) * pic.spacing[1], (line.y2 - line.y1) * pic.spacing[0]) : null

  const step = useCallback((n: number) => setAt((i) => Math.max(0, Math.min(stack.length - 1, i + n))), [stack.length])
  const zoom = (k: number) => setView((v) => ({ ...v, zoom: Math.max(0.2, Math.min(20, v.zoom * k)) }))
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!pic) return
    e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, c, w, vx: view.x, vy: view.y }
    if (tool === 'measure') { const r = e.currentTarget.getBoundingClientRect(), x = (e.clientX - r.left - ox) / sx, y = (e.clientY - r.top - oy) / sy; setLine({ x1: x, y1: y, x2: x, y2: y }) }
  }
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current; if (!d || !pic) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (tool === 'pan') setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }))
    else if (tool === 'measure') { const r = e.currentTarget.getBoundingClientRect(); setLine((l) => l && { ...l, x2: (e.clientX - r.left - ox) / sx, y2: (e.clientY - r.top - oy) / sy }) }
    else if (!pic.colour) { const k = Math.max(1, (pic.high - pic.low) / 600); setWin({ c: d.c + dy * k, w: Math.max(1, d.w + dx * k) }) }
  }
  // The wheel goes through the pictures; with only one, or with Ctrl held, it zooms.
  useEffect(() => {
    const el = canvas.current; if (!el) return
    const onWheel = (e: WheelEvent) => { e.preventDefault(); if (e.ctrlKey || stack.length < 2) zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15); else step(e.deltaY > 0 ? 1 : -1) }
    el.addEventListener('wheel', onWheel, { passive: false }); return () => el.removeEventListener('wheel', onWheel)
  }, [stack.length, step])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); return }
      if (e.key === 'Tab') { const f = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input') ?? []); if (!f.length) return; const [a, z] = [f[0]!, f[f.length - 1]!]; if (e.shiftKey && (document.activeElement === a || document.activeElement === dialog.current)) { e.preventDefault(); z.focus() } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus() } return }
      if ((e.target as HTMLElement).tagName === 'INPUT') return
      if (e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); step(1) } else if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); step(-1) } else if (e.key === '+' || e.key === '=') zoom(1.25); else if (e.key === '-') zoom(0.8)
    }
    document.addEventListener('keydown', onKey, true); return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose, step])

  const btn = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-slate-100 outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40'
  const tools: [Tool, string, typeof Hand, string?][] = [['window', 'Brightness', SunMedium], ['pan', 'Move', Hand], ['measure', 'Measure', Ruler, pic && !pic.spacing ? 'This file gives no calibrated distance, so nothing can be measured' : undefined]]
  const who = now?.row.header
  return createPortal(
    <div ref={dialog} role="dialog" aria-modal="true" aria-label={`Images: ${title}`} tabIndex={-1} className="fixed inset-0 z-[60] flex flex-col bg-[#0b1220] text-slate-100 outline-none">
      <header className="flex flex-wrap items-center gap-2 border-b border-white/15 px-3 py-2">
        <div className="mr-auto min-w-0"><p className="truncate text-sm font-semibold">{title}</p>{who && <p className="truncate text-xs text-slate-300">In the image: {[who.name, who.patientId].filter(Boolean).join(', ') || 'no name'}</p>}</div>
        <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label="Tools">
          {tools.map(([k, label, Icon, why]) => <button key={k} type="button" title={why} disabled={!pic || (k === 'measure' && !pic.spacing)} aria-pressed={tool === k} onClick={() => setTool(k)} className={clsx(btn, tool === k && 'bg-white/20')}><Icon size={15} />{label}</button>)}
          <button type="button" className={btn} disabled={!pic} onClick={() => zoom(1.25)} aria-label="Larger"><ZoomIn size={15} /></button><button type="button" className={btn} disabled={!pic} onClick={() => zoom(0.8)} aria-label="Smaller"><ZoomOut size={15} /></button>
          <button type="button" className={btn} disabled={!pic} onClick={() => setFlip(!flip)} aria-pressed={flip}><Contrast size={15} />Invert</button>
          <button type="button" className={btn} disabled={!pic} onClick={() => { setView({ zoom: 1, x: 0, y: 0 }); setWin(null); setFlip(false); setLine(null) }}><Maximize size={15} />Reset</button>
          {now && <button type="button" className={btn} onClick={() => void downloadFile(`/radiology/files/${now.row.id}/content`, now.row.fileName).catch((e: Error) => setError(e.message))}><Download size={15} />Download</button>}
          <button type="button" className={btn} onClick={onClose} aria-label="Close the images"><X size={17} /></button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {series.length > 1 && <nav aria-label="Series" className="flex shrink-0 gap-1 overflow-auto border-white/15 p-2 md:w-44 md:flex-col md:border-r">{series.map((s) => <button key={s.key} type="button" aria-current={s.key === key} onClick={() => openSeries(s.key)} className={clsx('shrink-0 rounded-lg px-3 py-2 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-white', s.key === key ? 'bg-white/20' : 'hover:bg-white/10')}><span className="block max-w-36 truncate font-semibold">{s.label}</span><span className="text-slate-300">{s.rows.length} image{s.rows.length > 1 ? 's' : ''}</span></button>)}</nav>}
        <div ref={box} className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-black">
          <canvas ref={canvas} aria-label={`Picture ${at + 1} of ${stack.length}`} role="img" className={clsx('absolute inset-0 size-full touch-none', !pic && 'invisible', tool === 'pan' ? 'cursor-grab' : 'cursor-crosshair')} onPointerDown={down} onPointerMove={move} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }} />
          {plain && (now?.row.kind === 'PDF' ? <iframe title={now.row.fileName} src={plain} className="absolute inset-0 size-full bg-white" /> : <img src={plain} alt={now?.row.fileName} className="absolute inset-0 size-full object-contain" />)}
          {error ? <p role="alert" className="absolute inset-0 grid place-items-center p-8 text-center text-sm">{error}</p> : !pic && !plain && <p role="status" className="absolute inset-0 grid place-items-center text-sm text-slate-300">Loading the image…</p>}
          {mm !== null && <p role="status" className="absolute left-3 top-3 rounded-lg bg-black/70 px-3 py-1.5 text-sm font-semibold text-yellow-300">{mm.toFixed(1)} mm</p>}
          <p className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-amber-400 px-3 py-1 text-xs font-bold text-amber-950">Not for primary diagnosis</p>
        </div>
      </div>
      <footer className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-white/15 px-3 py-2 text-xs">
        {stack.length > 1 && <div className="flex items-center gap-1"><button type="button" className={btn} onClick={() => step(-1)} disabled={at === 0} aria-label="Previous picture"><ChevronUp size={15} /></button><span className="tabular-nums">{at + 1} of {stack.length}</span><button type="button" className={btn} onClick={() => step(1)} disabled={at >= stack.length - 1} aria-label="Next picture"><ChevronDown size={15} /></button><input type="range" aria-label="Picture" min={0} max={stack.length - 1} value={at} onChange={(e) => setAt(Number(e.target.value))} className="w-36 accent-teal-400" /></div>}
        {pic && !pic.colour && <>
          <label className="flex items-center gap-2">Level<input type="range" min={Math.floor(pic.low)} max={Math.ceil(pic.high)} value={c} onChange={(e) => setWin({ c: Number(e.target.value), w })} className="w-28 accent-teal-400" /><span className="w-12 tabular-nums">{Math.round(c)}</span></label>
          <label className="flex items-center gap-2">Width<input type="range" min={1} max={Math.max(2, Math.ceil((pic.high - pic.low) * 1.5))} value={w} onChange={(e) => setWin({ c, w: Number(e.target.value) })} className="w-28 accent-teal-400" /><span className="w-12 tabular-nums">{Math.round(w)}</span></label>
          {pic.modality === 'CT' && PRESETS.map(([n, pc, pw]) => <button key={n} type="button" className={btn} onClick={() => setWin({ c: pc, w: pw })}>{n}</button>)}
        </>}
        <span className="ml-auto text-slate-300">{pic?.spacing ? 'Measured from the spacing in the file' : 'No calibrated distance in this file'}</span>
      </footer>
    </div>, document.body)
}
