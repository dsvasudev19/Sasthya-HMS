import { useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Camera, Check, FileText, FileUp, Loader2, RotateCcw, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { uploadWithProgress } from '../lib/api'
import { KIND_LABEL, KIND_OPTIONS } from './DocumentViewer'
import Select from './Select'
import { Button, Field, inputCls, Modal, toast, useLeaveWarning } from './ui'

interface Page { id: string; blob: Blob; name: string; preview: string; state: 'ready' | 'sending' | 'done' | 'failed'; share: number; problem?: string }

const MAX_SIDE = 2200, MAX_BYTES = 10 * 1024 * 1024
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']

/** Shrinks big phone photos before upload: still legible for a prescription, a fraction of the size. PDFs are left alone. */
async function prepare(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/') || file.type === 'image/webp') return file
  try {
    const bmp = await createImageBitmap(file)
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height))
    if (scale === 1 && file.size < 1_500_000) return file
    const c = document.createElement('canvas')
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale)
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    return await new Promise<Blob>((res) => c.toBlob((b) => res(b ?? file), 'image/jpeg', 0.86))
  } catch { return file }
}

/**
 * Add pages to a patient's record: scan with the device camera (several pages in a row) or pick files and photos.
 * Each page is sent on its own. One that fails stays here with its reason and is sent again; the ones that arrived are not sent twice.
 */
export default function ScanModal({ patientId, patientName, appointmentId, defaultKind = 'PRESCRIPTION_SCAN', onClose }: { patientId: string; /** Repeated in the title, so that a paper does not go into the wrong record. */ patientName?: string; appointmentId?: string; defaultKind?: string; onClose: () => void }) {
  const qc = useQueryClient()
  const [pages, setPages] = useState<Page[]>([])
  const [kind, setKind] = useState(defaultKind)
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [visible, setVisible] = useState(true)
  const [camera, setCamera] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const video = useRef<HTMLVideoElement>(null), stream = useRef<MediaStream | null>(null), pick = useRef<HTMLInputElement>(null)
  const shown = useRef(pages)
  shown.current = pages

  const stop = useCallback(() => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null }, [])
  useEffect(() => () => { stop(); shown.current.forEach((p) => p.preview && URL.revokeObjectURL(p.preview)) }, [stop])
  const left = pages.filter((p) => p.state !== 'done')
  useLeaveWarning(left.length > 0)

  const add = (blob: Blob, name: string) => setPages((ps) => [...ps, { id: crypto.randomUUID(), blob, name, preview: blob.type.startsWith('image/') ? URL.createObjectURL(blob) : '', state: 'ready', share: 0 }])
  const change = (id: string, p: Partial<Page>) => setPages((ps) => ps.map((x) => (x.id === id ? { ...x, ...p } : x)))

  const startCamera = async () => {
    setProblem(null)
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } }, audio: false })
      setCamera(true)
      requestAnimationFrame(() => { if (video.current && stream.current) { video.current.srcObject = stream.current; void video.current.play() } })
    } catch { setProblem('The camera could not be opened. Allow this site to use the camera, or choose a photo instead.') }
  }
  const capture = async () => {
    const v = video.current
    if (!v || !v.videoWidth) return
    const c = document.createElement('canvas'), scale = Math.min(1, MAX_SIDE / Math.max(v.videoWidth, v.videoHeight))
    c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale)
    c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height)
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', 0.88))
    if (blob) add(blob, `scan-${pages.length + 1}.jpg`)
  }
  const onFiles = async (list: FileList | null) => {
    const bad: string[] = []
    for (const f of Array.from(list ?? [])) {
      if (!TYPES.includes(f.type)) { bad.push(`${f.name} is not a PDF or a photo (JPEG, PNG or WebP).`); continue }
      const b = await prepare(f)
      if (b.size > MAX_BYTES) bad.push(`${f.name} is larger than 10 MB. Scan it at a lower quality, or in parts.`)
      else add(b, f.name)
    }
    setProblem(bad.length ? bad.join(' ') : null)
    if (pick.current) pick.current.value = ''
  }

  const upload = async () => {
    setBusy(true); setProblem(null)
    const all = shown.current, base = title.trim() || KIND_LABEL[kind] || 'Document'
    let failed = 0, there = 0, sent = 0
    for (const [i, p] of all.entries()) {
      if (p.state === 'done') continue
      change(p.id, { state: 'sending', share: 0, problem: undefined })
      const f = new FormData()
      f.append('kind', kind)
      f.append('title', all.length > 1 ? `${base} (page ${i + 1} of ${all.length})` : title.trim())
      if (note.trim()) f.append('note', note.trim())
      if (appointmentId) f.append('appointmentId', appointmentId)
      f.append('visibleToPatient', String(visible))
      f.append('file', p.blob, p.name)
      try {
        const r = await uploadWithProgress<{ duplicate: boolean }>(`/patients/${patientId}/documents`, f, (share) => change(p.id, { share }))
        change(p.id, { state: 'done', share: 1 }); sent++
        if (r.duplicate) there++
      } catch (e) { failed++; change(p.id, { state: 'failed', problem: (e as Error).message }) }
    }
    for (const k of ['patient-docs', 'patient-history', 'documents']) void qc.invalidateQueries({ queryKey: [k] })
    setBusy(false)
    if (!failed) { toast(there === sent ? (sent === 1 ? 'This file was already in the record' : 'These files were already in the record') : `${sent} ${sent === 1 ? 'file' : 'files'} added to the record`); stop(); onClose() }
  }
  const failed = pages.filter((p) => p.state === 'failed').length

  return (
    <Modal title={patientName ? `Add to ${patientName}'s record` : 'Add to the record'} onClose={() => { stop(); onClose() }} size="lg" dirty={left.length > 0}>
      <div className="space-y-4">
        {camera ? (
          <div className="space-y-3">
            <div className="relative overflow-hidden rounded-2xl bg-black"><video ref={video} playsInline muted className="aspect-[4/3] w-full object-cover" /><div className="pointer-events-none absolute inset-6 rounded-xl border-2 border-dashed border-white/60" /></div>
            <div className="flex items-center justify-center gap-3"><Button onClick={() => void capture()}><Camera size={18} /> Capture page {pages.length + 1}</Button><Button variant="ghost" onClick={() => { stop(); setCamera(false) }}>Done scanning</Button></div>
            <p className="text-center text-sm text-muted">Lay the paper flat and fill the frame.</p>
          </div>
        ) : (
          <div onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) void onFiles(e.dataTransfer.files) }} className={clsx('flex flex-wrap items-center gap-3 rounded-2xl border border-dashed p-4', over ? 'border-brand-600 bg-brand-50' : 'border-line')}>
            <Button type="button" variant={pages.length ? 'ghost' : 'primary'} disabled={busy} onClick={() => void startCamera()}><Camera size={17} /> Scan with the camera</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => pick.current?.click()}><FileUp size={17} /> Choose files</Button>
            <span className="text-sm text-muted">or drop them here. PDF or photo, up to 10 MB each.</span>
            <input ref={pick} type="file" multiple accept={TYPES.join(',')} aria-label="Choose files" className="hidden" onChange={(e) => void onFiles(e.target.files)} />
          </div>
        )}
        {problem && <p role="alert" className="text-sm text-red-600">{problem}</p>}

        {pages.length > 0 && (
          <>
            <ul className="divide-y divide-line rounded-xl ring-1 ring-line" aria-label="Pages">
              {pages.map((p, i) => (
                <li key={p.id} className="flex items-center gap-3 px-3 py-2">
                  {p.preview ? <img src={p.preview} alt={`Page ${i + 1}`} className="size-12 rounded-lg object-cover ring-1 ring-line" /> : <span className="grid size-12 place-items-center rounded-lg bg-surface text-muted ring-1 ring-line"><FileText size={18} /></span>}
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="truncate font-medium">{pages.length > 1 && <span className="text-muted">Page {i + 1} · </span>}{p.name}</p>
                    {p.state === 'sending' ? <div role="progressbar" aria-label={`Sending ${p.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p.share * 100)} className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface ring-1 ring-line"><div className="h-full bg-brand-600 transition-[width]" style={{ width: `${Math.max(4, p.share * 100)}%` }} /></div>
                      : <p className={clsx('text-xs', p.state === 'failed' ? 'text-red-600' : 'text-muted')} role={p.state === 'failed' ? 'alert' : undefined}>{p.state === 'failed' ? `Not sent. ${p.problem}` : p.state === 'done' ? 'In the record' : p.blob.size < 1_000_000 ? `${Math.max(1, Math.round(p.blob.size / 1000))} KB` : `${(p.blob.size / 1_000_000).toFixed(1)} MB`}</p>}
                  </div>
                  {p.state === 'done' ? <Check size={18} className="text-brand-700" /> : p.state === 'sending' ? <Loader2 size={18} className="animate-spin text-muted" /> : <button type="button" disabled={busy} aria-label={`Take out ${p.name}`} onClick={() => { if (p.preview) URL.revokeObjectURL(p.preview); setPages((ps) => ps.filter((x) => x.id !== p.id)) }} className="rounded-lg p-2 text-muted outline-none hover:text-red-600 focus-visible:ring-4 focus-visible:ring-brand-200 disabled:opacity-50"><X size={16} /></button>}
                </li>
              ))}
            </ul>
            <fieldset disabled={busy} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="What is it?"><Select value={kind} onChange={setKind} options={KIND_OPTIONS} /></Field>
                <Field label="Title (optional)"><input className={inputCls} value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder="Dr Rao's prescription, 12 Oct" /></Field>
              </div>
              <Field label="Note (optional)"><input className={inputCls} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></Field>
              <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-brand-700" checked={visible} onChange={(e) => setVisible(e.target.checked)} /> The patient can see it in the patient app</label>
            </fieldset>
          </>
        )}
        {!camera && pages.length > 0 && <Button className="w-full" disabled={!left.length || busy} onClick={() => void upload()}>{busy ? <><Loader2 size={16} className="animate-spin" /> Sending…</> : failed ? <><RotateCcw size={16} /> Try again with {left.length} {left.length === 1 ? 'file' : 'files'}</> : `Add ${left.length} ${left.length === 1 ? 'file' : 'files'} to the record`}</Button>}
      </div>
    </Modal>
  )
}
