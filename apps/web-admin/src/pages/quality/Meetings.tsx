import { istDate } from '@hms/contracts'
import { useState } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Empty, LoadError, Loading, Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, Toolbar } from '../../components/ui'
import { fmtDate } from '../../lib/format'
import { useOlder } from '../../lib/older'
import { PILL, useSend } from '../plant/parts'
import { ActionForm, Actions, type Action } from './Incidents'

interface Meeting { id: string; createdAt: string; kind: 'AUDIT' | 'COMMITTEE'; title: string; heldOn: string; present: string | null; notes: string; createdByName: string | null; actions: Action[] }
function MeetingForm({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ kind: 'COMMITTEE' as Meeting['kind'], title: '', heldOn: istDate(), present: '', notes: '' }), save = useSend('quality', { said: 'Saved', done: onClose })
  return <Modal title="Write up an audit or a meeting" onClose={onClose} size="lg" dirty={!!(f.title || f.notes)}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: '/quality/meetings', body: { ...f, present: f.present || undefined } }) }}>
    <div className="grid gap-3 sm:grid-cols-2"><Field label="What it was"><Select ariaLabel="What it was" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={[{ value: 'COMMITTEE', label: 'Committee meeting' }, { value: 'AUDIT', label: 'Audit' }]} /></Field><Field label="Held on" required><input type="date" className={inputCls} max={istDate()} value={f.heldOn} onChange={(e) => setF({ ...f, heldOn: e.target.value })} /></Field></div>
    <Field label="Title" required><input className={inputCls} maxLength={160} placeholder={f.kind === 'AUDIT' ? 'Hand washing, Ward 2' : 'Infection control committee'} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field><Field label={f.kind === 'AUDIT' ? 'Done by' : 'Present'}><input className={inputCls} maxLength={1000} value={f.present} onChange={(e) => setF({ ...f, present: e.target.value })} /></Field>
    <Field label={f.kind === 'AUDIT' ? 'What was looked at and found' : 'What was discussed and decided'} required hint="It cannot be changed after saving. Name patients by their hospital number, if at all."><textarea className={inputCls} rows={8} maxLength={20000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
    <Problem error={save.error} /><Button type="submit" className="w-full" disabled={f.title.trim().length < 3 || f.notes.trim().length < 3 || !f.heldOn || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></form></Modal>
}

/** Audits and committee meetings, and what came of them. */
export default function Meetings() {
  const { can, canStart } = useAuth(), write = can('quality:write'), q = useOlder<Meeting>(['quality', 'meetings'], '/quality/meetings', 100), [adding, setAdding] = useState(false), [on, setOn] = useState<string | null>(null)
  return (
    <div className="space-y-4">
      {write && canStart('quality') && <Toolbar><span className="mr-auto" /><Button variant="ghost" onClick={() => setAdding(true)}>Write up an audit or a meeting</Button></Toolbar>}
      {q.isLoading ? <Loading /> : q.error ? <LoadError error={q.error} retry={() => void q.refetch()} what="Audits and meetings" /> : !q.data?.length ? <Empty>Nothing written up yet. Keep the notes of audits and committee meetings here, and give out what they decide as tasks.</Empty> : q.data.map((m) => (
        <article key={m.id} className="space-y-3 rounded-2xl p-4 text-sm ring-1 ring-line"><header className="flex flex-wrap items-center gap-2"><h2 className="mr-auto font-semibold">{m.title}</h2><Pill className={PILL.plain}>{m.kind === 'AUDIT' ? 'Audit' : 'Committee'}</Pill><span className="text-muted">{fmtDate(m.heldOn)}</span></header>
          {m.present && <p className="text-muted">{m.kind === 'AUDIT' ? 'Done by' : 'Present'}: {m.present}</p>}<p className="whitespace-pre-line">{m.notes}</p>{m.actions.length > 0 && <Actions rows={m.actions} />}
          {on === m.id ? <ActionForm path={`/quality/meetings/${m.id}/actions`} onDone={() => setOn(null)} /> : write && <Button size="sm" variant="ghost" onClick={() => setOn(m.id)}>Add an action</Button>}<p className="text-xs text-muted">Written by {m.createdByName}</p></article>))}
      {q.older}
      {adding && <MeetingForm onClose={() => setAdding(false)} />}
    </div>
  )
}
