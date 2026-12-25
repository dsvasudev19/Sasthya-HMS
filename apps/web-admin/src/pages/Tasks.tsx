import { roleName } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { CalendarClock, Check, Plus, RotateCcw, XCircle } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAsk } from '../components/Ask'
import ButtonLink from '../components/ButtonLink'
import { useAuth } from '../auth'
import { Panel } from '../components/charts'
import LabAlerts from '../components/LabAlerts'
import ScanAlerts from '../components/ScanAlerts'
import PatientSearch from '../components/PatientSearch'
import Select from '../components/Select'
import { Empty, Load, Pill, Problem, Tabs } from '../components/States'
import Choice from '../components/Choice'
import { Button, Field, inputCls, Modal, PageHeader, RowMenu, toast, Toolbar } from '../components/ui'
import { api } from '../lib/api'
import type { PatientRow } from '../lib/types'

interface Task { id: string; title: string; details: string | null; status: 'OPEN' | 'DONE' | 'CANCELLED'; priority: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'; dueAt: string | null; overdue: boolean; assignedTo: string | null; assigneeName: string | null; creatorName: string | null; patient: { id: string; fullName: string; patientNo: string } | null; completedAt: string | null }
interface Suggestion { key: string; kind: string; title: string; detail: string; href: string; patientId?: string; priority: 'NORMAL' | 'HIGH' | 'URGENT' }
interface Person { id: string; name: string | null; roles: string[] }

const PRIO = { HIGH: 'bg-amber-100 text-amber-800', URGENT: 'bg-red-100 text-red-700' } as const
const localDT = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
const dueLabel = (iso: string) => {
  const d = new Date(iso), now = new Date()
  const same = d.toDateString() === now.toDateString()
  return `${same ? 'Today' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })}`
}

function TaskModal({ initial, onClose }: { initial?: { title?: string; details?: string; patient?: PatientRow | null; priority?: Task['priority'] }; onClose: () => void }) {
  const qc = useQueryClient()
  const { me, can } = useAuth()
  const people = useQuery({ queryKey: ['staff-directory'], queryFn: () => api<Person[]>('/staff-directory') })
  const [f, setF] = useState({ title: initial?.title ?? '', details: initial?.details ?? '', priority: initial?.priority ?? ('NORMAL' as Task['priority']), due: '', assignee: me?.user.id ?? '' })
  const [patient, setPatient] = useState<PatientRow | null>(initial?.patient ?? null)
  const save = useMutation({
    mutationFn: () => api('/tasks', { method: 'POST', body: JSON.stringify({ title: f.title, details: f.details || undefined, priority: f.priority, dueAt: f.due ? new Date(f.due).toISOString() : null, assignedTo: f.assignee || null, patientId: patient?.id ?? null }) }),
    onSuccess: () => { for (const k of ['tasks', 'overview', 'inbox', 'task-suggestions']) void qc.invalidateQueries({ queryKey: [k] }); toast('Task added'); onClose() },
  })
  return (
    <Modal title="New task" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (f.title.trim().length >= 2) save.mutate() }}>
        <Field label="What has to be done?" required><input className={inputCls} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus placeholder="Call about the sugar test" maxLength={200} /></Field>
        <Field label="Details (optional)"><textarea className={`${inputCls} min-h-16`} value={f.details} onChange={(e) => setF({ ...f, details: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Who does it"><Select value={f.assignee} onChange={(assignee) => setF({ ...f, assignee })} disabled={!can('tasks:manage')} options={(people.data ?? []).filter((p) => can('tasks:manage') || p.id === me?.user.id).map((p) => ({ value: p.id, label: p.id === me?.user.id ? `${p.name ?? 'Me'} (me)` : p.name ?? 'Staff', hint: p.roles.map(roleName).join(', ') }))} /></Field>
          <Field label="Priority"><Select value={f.priority} onChange={(priority) => setF({ ...f, priority })} options={(['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const).map((p) => ({ value: p, label: p.charAt(0) + p.slice(1).toLowerCase() }))} /></Field>
        </div>
        <Field label="Due (optional)"><input type="datetime-local" className={inputCls} value={f.due} min={localDT(new Date())} onChange={(e) => setF({ ...f, due: e.target.value })} /></Field>
        {can('patients:read') && <Field label="About a patient (optional)"><PatientSearch value={patient} onChange={setPatient} placeholder="Search patient" /></Field>}
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={f.title.trim().length < 2 || save.isPending}>{save.isPending ? 'Saving…' : 'Add the task'}</Button></div>
      </form>
    </Modal>
  )
}

export default function Tasks() {
  const ask = useAsk()
  const { can } = useAuth()
  const qc = useQueryClient()
  const manager = can('tasks:manage')
  const [scope, setScope] = useState<'mine' | 'created' | 'all'>('mine')
  const [status, setStatus] = useState<'OPEN' | 'DONE'>('OPEN')
  const [creating, setCreating] = useState<null | object>(null)
  const q = useQuery({ queryKey: ['tasks', scope, status], queryFn: () => api<Task[]>(`/tasks?scope=${scope}&status=${status}`), refetchInterval: 60_000 })
  const sugg = useQuery({ queryKey: ['task-suggestions'], queryFn: () => api<Suggestion[]>('/tasks/suggestions'), enabled: manager })
  const refresh = () => { for (const k of ['tasks', 'task-suggestions', 'overview', 'inbox']) void qc.invalidateQueries({ queryKey: [k] }) }
  const patch = useMutation({ mutationFn: (v: { id: string; status: Task['status'] }) => api(`/tasks/${v.id}`, { method: 'PATCH', body: JSON.stringify({ status: v.status }) }), onSuccess: (_, v) => { refresh(); toast(v.status === 'DONE' ? 'Task done' : v.status === 'OPEN' ? 'Task opened again' : 'Task cancelled') }, onError: (e: Error) => toast(e.message, 'bad') })
  const open = q.data?.filter((t) => t.status === 'OPEN') ?? [], late = open.filter((t) => t.overdue).length
  return (
    <div className="pb-6">
      <PageHeader title="Tasks" sub="Follow-ups and errands, for you and your team."><Button onClick={() => setCreating({})}><Plus size={16} /> New task</Button></PageHeader>
      {can('lab:read') && <div className="mb-5 empty:hidden"><LabAlerts mine /></div>}
      <div className="mb-5 empty:hidden"><ScanAlerts /></div>
      <div className={clsx('grid gap-5', manager && 'xl:grid-cols-[minmax(0,1fr)_360px]')}>
        <div className="min-w-0">
          <Tabs value={scope} onChange={setScope} tabs={[{ key: 'mine' as const, label: 'For me' }, { key: 'created' as const, label: 'Added by me' }, ...(manager ? [{ key: 'all' as const, label: 'Everyone' }] : [])]} />
          <div className="mt-4"><Toolbar><p className="mr-auto text-sm text-muted">{status === 'OPEN' && q.data ? `${open.length} open${late ? `, ${late} overdue` : ''}` : ''}</p><Choice label="Which tasks" value={status} onChange={(v) => v && setStatus(v)} options={[{ value: 'OPEN', label: 'Open' }, { value: 'DONE', label: 'Done' }]} /></Toolbar></div>
          <Load q={q} what="The tasks">{(tasks) => tasks.length === 0 ? <div className="rounded-2xl ring-1 ring-line"><Empty>{status === 'OPEN' ? 'No open tasks.' : 'No finished tasks yet.'}</Empty></div> : (
            <ul className="divide-y divide-line rounded-2xl border border-line bg-white shadow-sm">{tasks.map((t) => (
              <li key={t.id} className="flex items-start gap-2 p-3">
                <button type="button" disabled={patch.isPending} onClick={() => patch.mutate({ id: t.id, status: t.status === 'DONE' ? 'OPEN' : 'DONE' })} className="group grid size-10 shrink-0 place-items-center rounded-lg outline-none focus-visible:ring-4 focus-visible:ring-brand-200" aria-label={`${t.status === 'DONE' ? 'Open again' : 'Mark done'}: ${t.title}`}><span className={clsx('grid size-5 place-items-center rounded-md border-2', t.status === 'DONE' ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white group-hover:border-brand-600')}>{t.status === 'DONE' && <Check size={13} />}</span></button>
                <div className="min-w-0 flex-1 py-2">
                  <p className={clsx('text-sm font-medium', t.status === 'DONE' && 'text-muted line-through')}>{t.title}</p>
                  {t.details && <p className="mt-0.5 whitespace-pre-wrap text-sm text-muted">{t.details}</p>}
                  <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                    {t.patient && (can('patients:read') ? <Link to={`/patients/${t.patient.id}`} className="rounded font-medium text-brand-700 outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{t.patient.fullName}</Link> : <span className="font-medium">{t.patient.fullName}</span>)}
                    {t.dueAt && <span className={clsx('inline-flex items-center gap-1', t.overdue && 'font-semibold text-red-600')}><CalendarClock size={13} aria-hidden />{t.overdue ? 'Was due ' : 'Due '}{dueLabel(t.dueAt)}</span>}
                    {scope !== 'mine' && t.assigneeName && <span>For {t.assigneeName}</span>}
                    {scope === 'mine' && t.creatorName && t.assigneeName !== t.creatorName && <span>From {t.creatorName}</span>}
                  </p>
                </div>
                {t.status === 'OPEN' && (t.priority === 'HIGH' || t.priority === 'URGENT') && <span className="py-2"><Pill className={PRIO[t.priority]}>{t.priority === 'URGENT' ? 'Urgent' : 'High priority'}</Pill></span>}
                <RowMenu label={`Actions for ${t.title}`} items={t.status === 'OPEN' ? [{ label: 'Cancel the task', icon: <XCircle size={16} />, danger: true, onSelect: () => void ask({ title: 'Cancel this task?', body: t.title, yes: 'Cancel the task', danger: true }).then((v) => v !== null && patch.mutate({ id: t.id, status: 'CANCELLED' })) }] : [{ label: 'Open again', icon: <RotateCcw size={16} />, onSelect: () => patch.mutate({ id: t.id, status: 'OPEN' }) }]} />
              </li>
            ))}</ul>
          )}</Load>
        </div>
        {manager && (
          <Panel title="Worth a task">
            <p className="-mt-2 mb-3 text-sm text-muted">Found in your records: results nobody confirmed, follow-ups and bills that are late, cards about to end, missed visits.</p>
            <Load q={sugg} what="This list">{(list) => list.length === 0 ? <p className="text-sm text-muted">Nothing found.</p> : (
              <ul className="space-y-3">{list.map((s) => (
                <li key={s.key} className="border-t border-line pt-3 first:border-0 first:pt-0">
                  <p className="text-sm font-semibold">{s.title}</p><p className="mt-0.5 text-xs text-muted">{s.detail}</p>
                  <div className="mt-2 flex items-center gap-1"><Button size="sm" variant="ghost" onClick={() => setCreating({ title: s.title, details: s.detail, priority: s.priority, patient: s.patientId ? ({ id: s.patientId, fullName: s.title.split(': ')[1] ?? 'Patient', patientNo: '' } as PatientRow) : null })}>Make a task</Button><ButtonLink to={s.href} size="sm" variant="quiet">Open</ButtonLink></div>
                </li>
              ))}</ul>
            )}</Load>
          </Panel>
        )}
      </div>
      {creating && <TaskModal initial={creating} onClose={() => setCreating(null)} />}
    </div>
  )
}
