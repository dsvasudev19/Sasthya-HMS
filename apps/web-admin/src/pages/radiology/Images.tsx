import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ExternalLink, FileText, Images as ImagesIcon, Server, Trash2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { useAsk } from '../../components/Ask'
import ScanViewer from '../../components/ScanViewer'
import { LoadError, Loading, Problem } from '../../components/States'
import { Button } from '../../components/ui'
import { api, ApiError, openFile, uploadFile } from '../../lib/api'
import { MISMATCH_WORD, refreshScans, type Mismatch, type ScanDetail } from '../../lib/imaging'

interface PacsStudy { studyUid: string; accession: string | null; date: string | null; description: string | null; modalities: string[]; patientId: string | null; patientName: string | null; images: number | null }
const size = (n: number) => (n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
const differs = (m: Mismatch[]) => <ul className="space-y-1">{m.map((x) => <li key={x.what}><b>{MISMATCH_WORD[x.what] ?? x.what}:</b> {x.what === 'unidentified' ? x.image : <>the image says “{x.image}”, the order says “{x.order}”</>}</li>)}</ul>

/** The images of a scan: added from the machine or the archive, checked against the order, and looked at. */
export default function Images({ o }: { o: ScanDetail }) {
  const qc = useQueryClient(), ask = useAsk(), input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState<string | null>(null), [progress, setProgress] = useState(''), [problems, setProblems] = useState<string[]>([]), [browse, setBrowse] = useState(false)
  const live = o.images.filter((i) => !i.removedAt), gone = o.images.filter((i) => i.removedAt), dicom = live.filter((i) => i.kind === 'DICOM')
  const canAdd = o.may.perform && !['ORDERED', 'SCHEDULED', 'CANCELLED'].includes(o.status)

  /** The reason someone gave for an image that does not match holds for the rest of the files chosen with it, since they come from the same scan. */
  const add = async (files: File[]) => {
    const bad: string[] = []; let reason: string | null = null
    for (const [n, file] of files.entries()) {
      setProgress(`Adding ${n + 1} of ${files.length}…`)
      const send = () => { const f = new FormData(); if (reason) f.append('mismatchReason', reason); f.append('file', file); return uploadFile(`/radiology/orders/${o.id}/files`, f) }
      try {
        if (file.size > o.maxFileMb * 1_048_576) throw new Error(`larger than ${o.maxFileMb} MB`)
        await send()
      } catch (e) {
        if (e instanceof ApiError && e.code === 'IMAGE_MISMATCH') {
          reason = await ask({ title: 'This image may be of someone else', body: <div className="space-y-2"><p>{file.name} does not match the order for {o.patient.fullName}.</p>{differs(e.body!.mismatch as Mismatch[])}<p>Add it only if you are sure it is of this patient and this scan.</p></div>, yes: 'It is the right patient: add it', danger: true, input: { label: 'How do you know?', min: 5, max: 300, placeholder: 'Machine kept the last name; checked with the patient' } })
          if (reason === null) { bad.push(`${file.name}: not added`); break }
          try { await send() } catch (x) { bad.push(`${file.name}: ${(x as Error).message}`) }
        } else bad.push(`${file.name}: ${(e as Error).message}`)
      }
    }
    setProgress(''); setProblems(bad); refreshScans(qc)
  }
  const remove = useMutation({ mutationFn: (v: { id: string; reason: string }) => api(`/radiology/files/${v.id}`, { method: 'DELETE', body: JSON.stringify({ reason: v.reason }) }), onSuccess: () => refreshScans(qc) })
  const send = useMutation({ mutationFn: () => api<{ sent: number; refused: number }>(`/radiology/orders/${o.id}/pacs-send`, { method: 'POST', body: '{}' }) })
  const bring = useMutation({
    mutationFn: async (studyUid: string) => {
      const go = (mismatchReason?: string) => api<{ added: number; already: number }>(`/radiology/orders/${o.id}/pacs-import`, { method: 'POST', body: JSON.stringify({ studyUid, mismatchReason }) })
      try { return await go() } catch (e) {
        if (!(e instanceof ApiError && e.code === 'IMAGE_MISMATCH')) throw e
        const why = await ask({ title: 'This study may be of someone else', body: differs(e.body!.mismatch as Mismatch[]), yes: 'It is the right patient: bring it', danger: true, input: { label: 'How do you know?', min: 5, max: 300 } })
        return why === null ? null : go(why)
      }
    },
    onSuccess: () => refreshScans(qc),
  })
  const found = useQuery({ queryKey: ['scan-pacs', o.id], queryFn: () => api<{ byAccession: PacsStudy[]; byPatient: PacsStudy[] }>(`/radiology/orders/${o.id}/pacs`), enabled: browse })
  const viewer = o.pacs?.viewer && /^https?:\/\//.test(o.pacs.viewer) ? o.pacs.viewer.replace('{study}', encodeURIComponent(dicom[0]?.studyUid ?? o.studyUid)) : null

  return (
    <section className="space-y-3 rounded-2xl p-4 text-sm ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-semibold">Images <span className="font-normal text-muted">({live.length})</span></h3>
        {live.length > 0 && <Button variant="ghost" className="!py-2" onClick={() => setOpen(live[0]!.id)}><ImagesIcon size={15} /> View images</Button>}
        {viewer && <a href={viewer} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold ring-1 ring-line hover:bg-surface"><ExternalLink size={15} /> Open study in the archive</a>}
        {o.pacs && <Button variant="ghost" className="!py-2" aria-expanded={browse} onClick={() => setBrowse(!browse)}><Server size={15} /> Image archive</Button>}
        {canAdd && <><input ref={input} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden accept=".dcm,application/dicom,image/jpeg,image/png,application/pdf,*/*" onChange={(e) => { const l = [...(e.target.files ?? [])]; e.target.value = ''; if (l.length) void add(l) }} /><Button className="!py-2" disabled={!!progress} onClick={() => input.current?.click()}><Upload size={15} /> {progress || 'Add images'}</Button></>}
      </div>
      {live.length === 0 && <p className="text-muted">{canAdd ? `DICOM, JPEG, PNG or PDF, up to ${o.maxFileMb} MB each. Each DICOM image is checked against this patient before it is added.` : 'No images.'}</p>}
      {problems.length > 0 && <ul role="alert" className="space-y-1 rounded-xl bg-red-50 p-3 text-red-800 ring-1 ring-red-200">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <Problem error={remove.error ?? send.error ?? bring.error} />
      {live.length > 0 && <ul className="grid gap-2 sm:grid-cols-2">{live.map((i) => (
        <li key={i.id} className="flex items-center gap-2 rounded-xl bg-surface p-2.5">
          <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5 text-left" onClick={() => (i.kind === 'PDF' ? void openFile(`/radiology/files/${i.id}/content`).catch((e: Error) => setProblems([e.message])) : setOpen(i.id))}>{i.kind === 'PDF' ? <FileText size={18} className="shrink-0 text-amber-700" /> : <ImagesIcon size={18} className="shrink-0 text-brand-700" />}<span className="min-w-0"><b className="block truncate font-semibold">{i.kind === 'DICOM' ? [i.seriesText ?? `Series ${i.seriesNo ?? '-'}`, i.instanceNo && `image ${i.instanceNo}`].filter(Boolean).join(', ') : i.fileName}</b><span className="block truncate text-xs text-muted">{[i.modality ?? i.kind, i.frames && i.frames > 1 ? `${i.frames} frames` : null, size(i.sizeBytes), i.source === 'PACS' ? 'from the archive' : i.uploadedByName].filter(Boolean).join(' · ')}</span>{i.mismatch && <span className="mt-0.5 flex items-start gap-1 text-xs font-semibold text-amber-800"><AlertTriangle size={13} className="mt-0.5 shrink-0" />Did not match the order. {i.mismatchReason}</span>}</span></button>
          {o.may.perform && <button type="button" aria-label={`Remove ${i.fileName}`} className="rounded-full p-2 text-muted hover:bg-red-50 hover:text-red-600" onClick={() => void ask({ title: 'Take this image out?', body: 'The file is kept, with your name and the reason.', yes: 'Take it out', danger: true, input: { label: 'Why?', placeholder: 'Wrong patient, blurred' } }).then((reason) => { if (reason) remove.mutate({ id: i.id, reason }) })}><Trash2 size={15} /></button>}
        </li>))}</ul>}
      {gone.length > 0 && <details className="text-xs text-muted"><summary className="cursor-pointer font-semibold">{gone.length} taken out</summary><ul className="mt-1 space-y-0.5">{gone.map((i) => <li key={i.id}>{i.fileName}: {i.removeReason} ({i.removedByName ?? 'unknown'})</li>)}</ul></details>}
      {browse && <div className="space-y-2 rounded-xl p-3 ring-1 ring-line">
        {found.error ? <LoadError error={found.error} retry={() => void found.refetch()} what="The image archive" /> : !found.data ? <Loading>Asking the archive…</Loading> : <>
          {([['With this accession number', found.data.byAccession], ['Other studies of this patient number', found.data.byPatient]] as const).map(([label, rows]) => <div key={label}><p className="text-xs font-semibold text-muted">{label}</p>{rows.length === 0 ? <p className="py-1 text-muted">None.</p> : <ul>{rows.map((s) => <li key={s.studyUid} className="flex items-center gap-2 py-1.5"><span className="min-w-0 flex-1">{s.description ?? 'Study'} <span className="text-xs text-muted">{[s.modalities.join(', '), s.date && `${s.date.slice(6, 8)}/${s.date.slice(4, 6)}/${s.date.slice(0, 4)}`, s.patientName, s.images !== null && `${s.images} images`].filter(Boolean).join(' · ')}</span></span>{canAdd && <Button variant="ghost" className="!py-1.5" disabled={bring.isPending} onClick={() => bring.mutate(s.studyUid)}>Bring here</Button>}</li>)}</ul>}</div>)}
          {bring.isPending && <p role="status">Bringing the images. Large studies take a while.</p>}{bring.data && <p role="status" className="text-brand-700">{bring.data.added} images added{bring.data.already ? `, ${bring.data.already} were already here` : ''}.</p>}
        </>}
        {canAdd && dicom.some((i) => i.source === 'UPLOAD') && <Button variant="ghost" className="!py-2" disabled={send.isPending} onClick={() => send.mutate()}>{send.isPending ? 'Sending…' : 'Send uploaded images to the archive'}</Button>}{send.data && <p role="status" className={send.data.refused ? 'text-red-700' : 'text-brand-700'}>{send.data.sent} sent{send.data.refused ? `, ${send.data.refused} refused by the archive` : ''}.</p>}
      </div>}
      {open && <ScanViewer images={live.filter((i) => i.kind !== 'PDF' || i.id === open)} start={open} title={`${o.studyName}, ${o.patient.fullName}`} onClose={() => setOpen(null)} />}
    </section>
  )
}
