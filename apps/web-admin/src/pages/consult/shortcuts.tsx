import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import Select from '../../components/Select'
import { ConfirmModal, Empty, Load, Problem, Tabs } from '../../components/States'
import { Button, Field, inputCls, Modal, toast } from '../../components/ui'
import { api } from '../../lib/api'
import { SPECIALITY_TEMPLATES, type NoteTemplate } from '../../lib/clinicalTemplates'
import type { RxItem } from '../../lib/types'
import { lineOut, type Note } from '../../lib/visitDraft'
import { howText } from './Medicines'

type Line = RxItem & { form?: string | null }
export interface Shortcut { id: string; kind: 'MEDICINE' | 'SET' | 'NOTE'; name: string; body: Line | { items: Line[] } | Omit<NoteTemplate, 'name'> }
export interface Shortcuts { shortcuts: Shortcut[]; often: { times: number; item: Line }[] }
export const useShortcuts = (enabled: boolean) => useQuery({ queryKey: ['shortcuts'], queryFn: () => api<Shortcuts>('/clinical/shortcuts'), enabled, staleTime: 60_000 })
const useRefresh = () => { const qc = useQueryClient(); return () => void qc.invalidateQueries({ queryKey: ['shortcuts'] }) }

const PARTS = [['complaints', 'Complaints'], ['findings', 'Findings'], ['diagnosis', 'Diagnosis'], ['advice', 'Advice']] as const

/** Keeps what is on screen for the next patients: one medicine, all the medicines, or the words of the note. */
export function SaveShortcut({ kind, note, line, onClose }: { kind: Shortcut['kind']; note: Note; line?: RxItem; onClose: () => void }) {
  const refresh = useRefresh()
  const [name, setName] = useState(kind === 'MEDICINE' ? line?.name.slice(0, 60) ?? '' : '')
  const [body, setBody] = useState({ complaints: note.complaints, findings: note.findings, diagnosis: note.diagnosis, advice: note.advice })
  const what = { MEDICINE: 'favourite', SET: 'medicine set', NOTE: 'note template' }[kind]
  const text = Object.fromEntries(Object.entries(body).filter(([, v]) => v.trim()))
  const save = useMutation({
    mutationFn: () => api('/clinical/shortcuts', { method: 'POST', body: JSON.stringify({ kind, name: name.trim(), body: kind === 'MEDICINE' ? lineOut(line!) : kind === 'SET' ? { items: note.items.map(lineOut) } : text }) }),
    onSuccess: () => { refresh(); toast(`Saved as a ${what}`); onClose() },
  })
  return (
    <Modal title={`Save as a ${what}`} onClose={onClose} size={kind === 'NOTE' ? 'lg' : 'md'}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <Field label="Name" hint="Only you see your shortcuts."><input className={inputCls} value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} placeholder={kind === 'SET' ? 'Cold, adult' : kind === 'NOTE' ? 'Knee pain, first visit' : undefined} /></Field>
        {kind === 'NOTE' && <>
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">This text will go into other patients' notes. Take out whatever is about this patient, and leave __ where something has to be filled in.</p>
          {PARTS.map(([k, label]) => <Field key={k} label={label}><textarea rows={k === 'diagnosis' ? 1 : 3} className={inputCls} value={body[k]} onChange={(e) => setBody({ ...body, [k]: e.target.value })} /></Field>)}
        </>}
        {kind === 'SET' && <ul className="space-y-1 rounded-xl bg-surface p-3 text-sm ring-1 ring-line">{note.items.map((i) => <li key={i.key}><b className="font-semibold">{i.name}</b><span className="text-muted"> · {howText(i)}</span></li>)}</ul>}
        {kind === 'MEDICINE' && line && <p className="rounded-xl bg-surface p-3 text-sm ring-1 ring-line"><b className="font-semibold">{line.name}</b><span className="text-muted"> · {howText(line) || 'no dose written'}</span></p>}
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={!name.trim() || save.isPending || (kind === 'NOTE' && !Object.keys(text).length)}>{save.isPending ? 'Saving…' : 'Save'}</Button>
      </form>
    </Modal>
  )
}

function EditShortcut({ s, onClose }: { s: Shortcut; onClose: () => void }) {
  const refresh = useRefresh()
  const [name, setName] = useState(s.name)
  const tpl = s.body as Omit<NoteTemplate, 'name'>
  const [body, setBody] = useState({ complaints: tpl.complaints ?? '', findings: tpl.findings ?? '', diagnosis: tpl.diagnosis ?? '', advice: tpl.advice ?? '' })
  const save = useMutation({
    mutationFn: () => api(`/clinical/shortcuts/${s.id}`, { method: 'PUT', body: JSON.stringify({ kind: s.kind, name: name.trim(), body: s.kind === 'NOTE' ? { ...Object.fromEntries(Object.entries(body).filter(([, v]) => v.trim())), followUpDays: tpl.followUpDays } : s.kind === 'SET' ? { items: (s.body as { items: Line[] }).items.map(lineOut) } : lineOut(s.body as Line) }) }),
    onSuccess: () => { refresh(); onClose() },
  })
  return (
    <Modal title="Change shortcut" onClose={onClose} size={s.kind === 'NOTE' ? 'lg' : 'md'}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <Field label="Name"><input className={inputCls} value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} /></Field>
        {s.kind === 'NOTE' && PARTS.map(([k, label]) => <Field key={k} label={label}><textarea rows={k === 'diagnosis' ? 1 : 3} className={inputCls} value={body[k]} onChange={(e) => setBody({ ...body, [k]: e.target.value })} /></Field>)}
        {s.kind !== 'NOTE' && <p className="text-sm text-muted">To change the medicines, write them in a prescription and save them again under a new name.</p>}
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={!name.trim() || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
      </form>
    </Modal>
  )
}

export function ManageShortcuts({ onClose }: { onClose: () => void }) {
  const q = useShortcuts(true), refresh = useRefresh()
  const [tab, setTab] = useState<Shortcut['kind']>('NOTE')
  const [edit, setEdit] = useState<Shortcut | null>(null)
  const [drop, setDrop] = useState<Shortcut | null>(null)
  const of = (k: Shortcut['kind']) => q.data?.shortcuts.filter((s) => s.kind === k) ?? []
  const sub = (s: Shortcut) => (s.kind === 'MEDICINE' ? howText(s.body as Line) : s.kind === 'SET' ? (s.body as { items: Line[] }).items.map((i) => i.name).join(', ') : PARTS.filter(([k]) => (s.body as NoteTemplate)[k]).map(([, l]) => l).join(', '))
  return (
    <Modal title="Your shortcuts" onClose={onClose} size="lg" dirty={false}>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'NOTE', label: 'Note templates', count: of('NOTE').length }, { key: 'SET', label: 'Medicine sets', count: of('SET').length }, { key: 'MEDICINE', label: 'Favourite medicines', count: of('MEDICINE').length }]} />
      <Load q={q} what="Your shortcuts">{() => of(tab).length ? (
        <ul className="divide-y divide-line">{of(tab).map((s) => (
          <li key={s.id} className="flex items-center gap-2 py-2.5"><span className="min-w-0 flex-1"><b className="block text-sm font-semibold">{s.name}</b><span className="block truncate text-xs text-muted">{sub(s)}</span></span>
            <Button size="sm" variant="quiet" onClick={() => setEdit(s)}>Change</Button><button type="button" onClick={() => setDrop(s)} aria-label={`Delete ${s.name}`} className="rounded-lg p-2 text-muted outline-none hover:bg-red-50 hover:text-red-600 focus-visible:ring-4 focus-visible:ring-brand-200"><Trash2 size={16} /></button></li>
        ))}</ul>
      ) : <Empty>{tab === 'NOTE' ? 'No templates of your own yet. Write a note once, then choose Templates, “Save this note as a template”.' : tab === 'SET' ? 'No sets yet. Write the medicines you often give together, then “Save as a set”.' : 'No favourites yet. Use the menu beside a medicine in a prescription.'}</Empty>}</Load>
      {edit && <EditShortcut s={edit} onClose={() => setEdit(null)} />}
      {drop && <ConfirmModal title={`Delete “${drop.name}”?`} action="Delete" danger onConfirm={async () => { await api(`/clinical/shortcuts/${drop.id}`, { method: 'DELETE' }); refresh() }} onClose={() => setDrop(null)}>Notes and prescriptions already written with it do not change.</ConfirmModal>}
    </Modal>
  )
}

/** Ready questions for a speciality. Each is copied into the doctor's own templates, where it can be changed; the copy never changes by itself. */
export function SpecialityStarters({ mine, first, onClose }: { mine: Shortcut[]; first: string | null; onClose: () => void }) {
  const refresh = useRefresh()
  const names = Object.keys(SPECIALITY_TEMPLATES), [pick, setPick] = useState(() => names.find((n) => first && n.toLowerCase().includes(first.toLowerCase().slice(0, 5))) ?? names[0]!)
  const has = new Set(mine.filter((s) => s.kind === 'NOTE').map((s) => s.name)), list = SPECIALITY_TEMPLATES[pick]!
  const add = useMutation({ mutationFn: ({ name, ...body }: NoteTemplate) => api('/clinical/shortcuts', { method: 'POST', body: JSON.stringify({ kind: 'NOTE', name, body }) }), onSuccess: (_, t) => { refresh(); toast(`“${t.name}” is now under your templates`) } })
  return (
    <Modal title="Ready questions for a speciality" onClose={onClose} size="lg" dirty={false}>
      <div className="space-y-4">
        <p className="text-sm text-muted">Headings and blanks to fill in, no findings and no advice. Adding one makes a copy that is yours: change it to the way you ask.</p>
        <Field label="Speciality"><Select ariaLabel="Speciality" value={pick} onChange={setPick} options={names.map((value) => ({ value, label: value }))} /></Field>
        <ul className="space-y-3">{list.map((t) => (
          <li key={t.name} className="rounded-xl p-3 ring-1 ring-line"><div className="mb-1.5 flex flex-wrap items-center gap-2"><b className="mr-auto text-sm font-semibold">{t.name}</b>{has.has(t.name) ? <span className="text-sm text-muted">Yours already</span> : <Button size="sm" variant="ghost" disabled={add.isPending} onClick={() => add.mutate(t)}>Add to my templates</Button>}</div>
            <p className="whitespace-pre-line text-sm text-muted">{[t.complaints, t.findings].filter(Boolean).join('\n')}</p></li>
        ))}</ul>
        <Problem error={add.error} />
      </div>
    </Modal>
  )
}
