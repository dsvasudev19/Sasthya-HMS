import { QUALITY_DOCUMENT_KINDS } from '@hms/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Empty, Load, Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, RowMenu, Table, toast, Toolbar } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { PILL, useSend, when } from '../plant/parts'

type Kind = keyof typeof QUALITY_DOCUMENT_KINDS
interface Doc { id: string; code: string; title: string; kind: Kind; department: string | null; reviewOn: string | null; reviewLate: boolean; mustRead: boolean; retiredAt: string | null; current: { id: string; version: number; fileName: string; createdAt: string; readByMe: string | null; reads?: number } | null }

function DocForm({ d, onClose, onMade }: { d?: Doc; onClose: () => void; onMade?: (d: { id: string; code: string }) => void }) {
  const [f, setF] = useState({ code: d?.code ?? '', title: d?.title ?? '', kind: d?.kind ?? ('POLICY' as Kind), department: d?.department ?? '', reviewOn: d?.reviewOn ?? '', mustRead: d?.mustRead ?? false })
  const save = useSend<{ id: string; code: string }>('quality', { said: 'Saved', done: (r) => { onClose(); if (!d) onMade?.(r) } })
  return <Modal title={d ? `Change ${d.code}` : 'Add a document'} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(d ? { path: `/quality/documents/${d.id}`, method: 'PATCH', body: { title: f.title, department: f.department || null, reviewOn: f.reviewOn || null, mustRead: f.mustRead } } : { path: '/quality/documents', body: { ...f, department: f.department || undefined, reviewOn: f.reviewOn || undefined } }) }}>
    {!d && <div className="grid gap-3 sm:grid-cols-2"><Field label="Number" required><input className={inputCls} maxLength={30} placeholder="POL-01" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field><Field label="Kind"><Select ariaLabel="Kind" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={(Object.keys(QUALITY_DOCUMENT_KINDS) as Kind[]).map((value) => ({ value, label: QUALITY_DOCUMENT_KINDS[value] }))} /></Field></div>}
    <Field label="Title" required><input className={inputCls} maxLength={160} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
    <div className="grid gap-3 sm:grid-cols-2"><Field label="Department"><input className={inputCls} maxLength={80} value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} /></Field><Field label="Look at it again on"><input type="date" className={inputCls} value={f.reviewOn} onChange={(e) => setF({ ...f, reviewOn: e.target.value })} /></Field></div>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.mustRead} onChange={(e) => setF({ ...f, mustRead: e.target.checked })} />Everybody has to read it</label>
    <Problem error={save.error} /><Button type="submit" className="w-full" disabled={!f.code.trim() || f.title.trim().length < 3 || save.isPending}>{save.isPending ? 'Saving…' : d ? 'Save' : 'Save and add the file'}</Button></form></Modal>
}
function VersionForm({ d, onClose }: { d: { id: string; code: string }; onClose: () => void }) {
  const qc = useQueryClient(), [file, setFile] = useState<File | null>(null), [f, setF] = useState({ changes: '', approvedByName: '' })
  const save = useMutation({ mutationFn: () => { const b = new FormData(); for (const [k, v] of Object.entries(f)) if (v.trim()) b.append(k, v.trim()); b.append('file', file!); return api<{ version: number }>(`/quality/documents/${d.id}/versions`, { method: 'POST', body: b }) }, onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['quality'] }); toast(`Version ${r.version} is in force`); onClose() } })
  return <Modal title={`New version of ${d.code}`} onClose={onClose} dirty={!!file}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
    <Field label="File" required hint="A PDF"><input type="file" accept="application/pdf,.pdf" className={inputCls} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field><Field label="What changed"><textarea className={inputCls} rows={2} maxLength={1000} value={f.changes} onChange={(e) => setF({ ...f, changes: e.target.value })} /></Field><Field label="Approved by"><input className={inputCls} maxLength={120} value={f.approvedByName} onChange={(e) => setF({ ...f, approvedByName: e.target.value })} /></Field>
    <p className="text-sm text-muted">Earlier versions are kept. Everybody is asked to read the new one.</p><Problem error={save.error} /><Button type="submit" className="w-full" disabled={!file || save.isPending}>{save.isPending ? 'Uploading…' : 'Put it in force'}</Button></form></Modal>
}
interface Full { code: string; title: string; versions: { id: string; version: number; changes: string | null; approvedByName: string | null; createdAt: string; createdByName: string | null; reads: { name: string | null; at: string }[] }[]; notRead: string[] }
function Readers({ d, onClose }: { d: Doc; onClose: () => void }) {
  const q = useQuery({ queryKey: ['quality', 'document', d.id], queryFn: () => api<Full>(`/quality/documents/${d.id}`) })
  return <Modal title={`${d.code}: versions and readers`} onClose={onClose} size="lg" dirty={false}><Load q={q} what="The versions">{(x) => <div className="space-y-5 text-sm">
    {x.versions.map((v, i) => <section key={v.id}><h3 className="flex flex-wrap items-center gap-2 font-semibold">Version {v.version}{i === 0 && <Pill className={PILL.good}>In force</Pill>}<Button size="sm" variant="quiet" onClick={() => void openFile(`/quality/document-versions/${v.id}/file`).catch((e: Error) => toast(e.message, 'bad'))}>Open</Button></h3><p className="text-muted">{when(v.createdAt)}, {v.createdByName}{v.approvedByName && `. Approved by ${v.approvedByName}`}</p>{v.changes && <p>{v.changes}</p>}<p>{v.reads.length ? `Read by ${v.reads.map((r) => `${r.name ?? '?'} (${fmtDate(r.at)})`).join(', ')}` : 'Nobody has read it yet.'}</p></section>)}
    {x.versions.length > 0 && x.notRead.length > 0 && <section><h3 className="font-semibold">Still to read version {x.versions[0]!.version}</h3><p>{x.notRead.join(', ')}</p></section>}{x.versions.length === 0 && <Empty>No file yet.</Empty>}
  </div>}</Load></Modal>
}

/** Policies and procedures in force, and who has read them. */
export default function Documents() {
  const { can, canStart } = useAuth(), keep = can('quality:documents')
  const q = useQuery({ queryKey: ['quality', 'documents'], queryFn: () => api<{ people: number | null; documents: Doc[] }>('/quality/documents') })
  const [adding, setAdding] = useState(false), [edit, setEdit] = useState<Doc | null>(null), [file, setFile] = useState<{ id: string; code: string } | null>(null), [readers, setReaders] = useState<Doc | null>(null), [seen, setSeen] = useState<string[]>([])
  const send = useSend('quality', { said: 'Saved' })
  const open = (d: Doc) => void openFile(`/quality/document-versions/${d.current!.id}/file`).then(() => setSeen((s) => [...s, d.current!.id]), (e: Error) => toast(e.message, 'bad'))
  const add = keep && canStart('quality') ? <Button variant="ghost" onClick={() => setAdding(true)}><Plus size={15} /> Add a document</Button> : undefined
  return (
    <div className="space-y-3">
      {add && <Toolbar><span className="mr-auto" />{add}</Toolbar>}
      <Load q={q} what="The policies">{(d) => <Table label="Policies and procedures" minWidth={760} head={['Number', 'Title', 'Version', 'Look at again', ...(keep ? ['Read by'] : []), 'You', { label: '', sr: 'Actions' }]} empty={d.documents.length === 0 && <Empty>{keep ? 'No documents yet. Add your policies and procedures as PDF files; everybody sees the version in force.' : 'Your hospital has not put any policies here yet.'}</Empty>}>{d.documents.map((x) => (
        <tr key={x.id} className={x.retiredAt ? 'text-muted' : ''}><td className="whitespace-nowrap font-semibold">{x.code}</td><td>{x.current ? <button type="button" className="text-left font-semibold text-brand-700 hover:underline" onClick={() => open(x)}>{x.title}</button> : x.title}<p className="text-xs text-muted">{[QUALITY_DOCUMENT_KINDS[x.kind], x.department, x.retiredAt && 'no longer in use'].filter(Boolean).join(', ')}</p></td>
          <td>{x.current ? <>{x.current.version}<p className="text-xs text-muted">{fmtDate(x.current.createdAt)}</p></> : <Pill className={PILL.warn}>No file</Pill>}</td><td>{x.reviewOn ? <span className={x.reviewLate ? 'font-semibold text-red-600' : ''}>{fmtDate(x.reviewOn)}</span> : '-'}</td>{keep && <td>{x.current ? `${x.current.reads} of ${d.people}` : '-'}</td>}
          <td>{!x.current || x.retiredAt ? '-' : x.current.readByMe ? <span className="text-muted">Read {fmtDate(x.current.readByMe)}</span> : seen.includes(x.current.id) ? <Button size="sm" variant="ghost" disabled={send.isPending} onClick={() => send.mutate({ path: `/quality/document-versions/${x.current!.id}/read` })}>I have read it</Button> : <span className={x.mustRead ? 'font-semibold text-amber-800' : 'text-muted'}>{x.mustRead ? 'Please read' : 'Not read'}</span>}</td>
          <td className="text-right">{keep && <RowMenu label={`Actions for ${x.code}`} items={[...(x.retiredAt ? [] : [{ label: 'New version', onSelect: () => setFile(x) }, { label: 'Change', onSelect: () => setEdit(x) }]), { label: 'Versions and readers', onSelect: () => setReaders(x) }, { label: x.retiredAt ? 'Use it again' : 'Take out of use', onSelect: () => send.mutate({ path: `/quality/documents/${x.id}`, method: 'PATCH', body: { retired: !x.retiredAt } }) }]} />}</td></tr>))}</Table>}</Load>
      {adding && <DocForm onClose={() => setAdding(false)} onMade={setFile} />}{edit && <DocForm d={edit} onClose={() => setEdit(null)} />}{file && <VersionForm d={file} onClose={() => setFile(null)} />}{readers && <Readers d={readers} onClose={() => setReaders(null)} />}
    </div>
  )
}
