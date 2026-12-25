import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Download, Minus, Plus, RotateCw } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useAuth } from '../auth'
import { api, fetchBlobUrl } from '../lib/api'
import { fmtDate } from '../lib/format'
import { useAsk } from './Ask'
import Select from './Select'
import { LoadError, Loading, Problem } from './States'
import { Button, Field, inputCls, Modal, toast } from './ui'

export interface DocRow {
  id: string
  kind: string
  title: string
  fileName: string
  mimeType: string
  sizeBytes: number
  createdAt: string
  note?: string | null
  uploadedByName?: string | null
  visibleToPatient?: boolean
  /** Sent from the patient app, so nobody at the hospital has checked it. */
  fromPatient?: boolean
  appointmentId?: string | null
}

export const KIND_LABEL: Record<string, string> = { PRESCRIPTION_SCAN: 'Scanned prescription', LAB_REPORT: 'Lab report', IMAGING: 'Imaging', DISCHARGE_SUMMARY: 'Discharge summary', ID_PROOF: 'ID proof', CONSENT: 'Consent', INSURANCE: 'Insurance', OTHER: 'Other' }
export const KIND_OPTIONS = Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label }))

const iconBtn = 'grid size-10 place-items-center rounded-lg text-muted outline-none hover:bg-surface hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200'

/** What a file is called, what it is, and whether the patient sees it. */
function Details({ doc, onDone, onCancel }: { doc: DocRow; onDone: (d: DocRow) => void; onCancel: () => void }) {
  const [f, setF] = useState({ title: doc.title, kind: doc.kind, note: doc.note ?? '', visibleToPatient: doc.visibleToPatient ?? true })
  const save = useMutation({ mutationFn: () => api<DocRow>(`/documents/${doc.id}`, { method: 'PATCH', body: JSON.stringify({ ...f, note: f.note.trim() || null }) }), onSuccess: onDone })
  return (
    <form className="space-y-3 rounded-2xl p-4 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Title"><input autoFocus className={inputCls} value={f.title} maxLength={120} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="What is it?"><Select value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={KIND_OPTIONS} /></Field>
      </div>
      <Field label="Note (optional)"><input className={inputCls} value={f.note} maxLength={500} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-brand-700" checked={f.visibleToPatient} onChange={(e) => setF({ ...f, visibleToPatient: e.target.checked })} /> The patient can see it in the patient app</label>
      <Problem error={save.error} />
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={!f.title.trim() || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button><Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button></div>
    </form>
  )
}

/** Opens a stored file inside the app: images can be zoomed and turned, PDFs use the browser's own viewer. With `manage`, its details can be changed and it can be taken out of the record. */
export default function DocumentViewer({ doc: given, onClose, manage, link }: { doc: DocRow; onClose: () => void; manage?: boolean; /** Beside the details, such as a link to the patient. */ link?: ReactNode }) {
  const { can } = useAuth()
  const qc = useQueryClient(), ask = useAsk()
  const [doc, setDoc] = useState(given)
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [tries, setTries] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [turn, setTurn] = useState(0)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    let url: string | null = null, dead = false
    setError(null)
    fetchBlobUrl(`/documents/${doc.id}/file`).then((r) => { if (dead) URL.revokeObjectURL(r.url); else { url = r.url; setSrc(r.url) } }).catch((e: Error) => { if (!dead) setError(e) })
    return () => { dead = true; if (url) URL.revokeObjectURL(url) }
  }, [doc.id, tries])
  const isPdf = doc.mimeType === 'application/pdf', mine = manage && can('documents:write')
  const refresh = () => { for (const k of ['documents', 'documents-removed', 'patient-docs', 'patient-history']) void qc.invalidateQueries({ queryKey: [k] }) }
  const remove = async () => {
    const why = await ask({ title: 'Take this file out of the record?', body: 'It is hidden from everyone here and from the patient. The file itself is kept, and someone who looks after the records can put it back.', yes: 'Take it out', danger: true, input: { label: 'Why?', placeholder: 'Added to the wrong patient', min: 3, max: 200 }, run: (reason) => api(`/documents/${doc.id}`, { method: 'DELETE', body: JSON.stringify({ reason }) }) })
    if (why !== null) { refresh(); toast('Taken out of the record'); onClose() }
  }
  return (
    <Modal title={doc.title} onClose={onClose} size="xl" dirty={false}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          <div className="mr-auto min-w-0"><p>{KIND_LABEL[doc.kind] ?? doc.kind} · {fmtDate(doc.createdAt)}{doc.fromPatient ? ' · sent by the patient, not checked by the hospital' : doc.uploadedByName ? ` · added by ${doc.uploadedByName}` : ''}</p>{doc.visibleToPatient !== undefined && <p>{doc.visibleToPatient ? 'The patient can see it in the patient app' : 'Only the hospital can see it'}</p>}</div>
          {link}
          {mine && !editing && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Change details</Button>}
          {mine && !editing && <Button size="sm" variant="ghost" className="!text-red-600" onClick={() => void remove()}>Take out</Button>}
          <span className="inline-flex items-center">
            {!isPdf && <><button type="button" className={iconBtn} aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}><Minus size={16} /></button><button type="button" className={iconBtn} aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(4, z + 0.25))}><Plus size={16} /></button><button type="button" className={iconBtn} aria-label="Turn" onClick={() => setTurn((t) => (t + 90) % 360)}><RotateCw size={16} /></button></>}
            {src && <a href={src} download={doc.fileName} className={iconBtn} aria-label="Download"><Download size={16} /></a>}
          </span>
        </div>
        {editing && <Details doc={doc} onCancel={() => setEditing(false)} onDone={(d) => { setDoc({ ...doc, ...d }); setEditing(false); refresh(); toast('Details saved') }} />}
        {doc.note && !editing && <p className="rounded-xl bg-surface px-4 py-2.5 text-sm">{doc.note}</p>}
        <div tabIndex={0} aria-label="The file" className="grid h-[68vh] place-items-center overflow-auto rounded-2xl bg-surface outline-none ring-1 ring-line focus-visible:ring-4 focus-visible:ring-brand-200">
          {error ? <LoadError error={error} retry={() => setTries(tries + 1)} what="This file" /> : !src ? <Loading>Opening…</Loading> : isPdf
            ? <iframe src={src} title={doc.title} className="size-full rounded-2xl" />
            : <img src={src} alt={doc.title} className="max-h-none max-w-none origin-center transition-transform" style={{ transform: `rotate(${turn}deg) scale(${zoom})`, maxWidth: zoom === 1 ? '100%' : 'none', maxHeight: zoom === 1 ? '100%' : 'none' }} />}
        </div>
      </div>
    </Modal>
  )
}
