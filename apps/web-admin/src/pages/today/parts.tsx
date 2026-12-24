import { toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ChevronRight, HeartPulse, Video } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Panel } from '../../components/charts'
import { Empty, Load, Pill } from '../../components/States'
import { canOpen } from '../../lib/access'
import { api } from '../../lib/api'
import { ageText, fmtDate, fmtTime } from '../../lib/format'
import { waited, type Visit } from '../../lib/workspace'

const linkCls = 'inline-flex items-center gap-1 rounded text-xs font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200'
export const More = ({ to, children }: { to: string; children: ReactNode }) => <Link to={to} className={linkCls}>{children} <ChevronRight size={13} aria-hidden /></Link>

const DOT = { critical: 'bg-red-500', warning: 'bg-amber-500', info: 'bg-slate-300' } as const
interface Alert { key: string; severity: keyof typeof DOT; title: string; detail: string; href: string }
/** What cannot wait, most urgent first. Only what this person can open is offered to them. */
export function Attention() {
  const { branchId, can } = useAuth()
  const q = useQuery({ queryKey: ['inbox', branchId], queryFn: () => api<{ alerts: Alert[]; count: number }>('/inbox'), refetchInterval: 30_000 })
  return (
    <Panel title="Needs attention">
      <Load q={q} what="This list">{(d) => {
        const list = d.alerts.filter((a) => canOpen(a.href.split('?')[0]!, can))
        return list.length === 0 ? <p className="text-sm text-muted">Nothing needs you right now.</p> : (
          <ul className="-mx-2 -my-1">{list.map((a) => (
            <li key={a.key}><Link to={a.href} className="flex items-start gap-3 rounded-xl px-2 py-2 outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200"><span className={clsx('mt-1.5 size-2 shrink-0 rounded-full', DOT[a.severity])} aria-hidden /><span className="min-w-0"><span className="block text-sm font-semibold">{a.title}</span><span className="block text-xs text-muted">{a.detail}</span></span></Link></li>
          ))}</ul>
        )
      }}</Load>
    </Panel>
  )
}

interface TaskRow { id: string; title: string; priority: string; dueAt: string | null; overdue: boolean; patient: { fullName: string } | null }
export function MyTasks() {
  const qc = useQueryClient(), { hasFeature } = useAuth()
  const q = useQuery({ queryKey: ['tasks', 'dash'], queryFn: () => api<TaskRow[]>('/tasks?scope=mine&status=OPEN'), enabled: hasFeature('tasks') })
  const set = (id: string, status: 'DONE' | 'OPEN') => api(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) })
  const again = () => { for (const k of ['tasks', 'inbox']) void qc.invalidateQueries({ queryKey: [k] }) }
  const finish = useMutation({ mutationFn: (t: TaskRow) => set(t.id, 'DONE'), onSuccess: (_, t) => { again(); toast(`Done: ${t.title}`) }, onError: (e: Error) => toast(e.message, 'bad') })
  if (!hasFeature('tasks')) return null
  return (
    <Panel title="My tasks" action={<More to="/tasks">All tasks</More>}>
      <Load q={q} what="Your tasks">{(list) => list.length === 0 ? <p className="text-sm text-muted">No open tasks.</p> : (
        <ul className="-my-1">{list.slice(0, 6).map((t) => (
          <li key={t.id} className="flex items-start gap-1">
            <button type="button" disabled={finish.isPending} onClick={() => finish.mutate(t)} className="group -ml-2 grid size-9 shrink-0 place-items-center rounded-lg outline-none focus-visible:ring-4 focus-visible:ring-brand-200" aria-label={`Mark done: ${t.title}`}><span className="size-4.5 rounded-md border-2 border-slate-300 bg-white group-hover:border-brand-600" /></button>
            <span className="min-w-0 py-1.5"><span className="block text-sm">{t.title}</span><span className={clsx('block text-xs', t.overdue ? 'font-semibold text-red-600' : 'text-muted')}>{[t.patient?.fullName, t.dueAt ? `${t.overdue ? 'Was due' : 'Due'} ${fmtDate(t.dueAt)}` : null, t.priority === 'URGENT' ? 'Urgent' : t.priority === 'HIGH' ? 'High priority' : null].filter(Boolean).join(' · ') || 'No due date'}</span></span>
          </li>
        ))}</ul>
      )}</Load>
    </Panel>
  )
}

/** The two columns that every one of these screens has: the work on the left, what else is waiting on the right. */
export const Columns = ({ children, side }: { children: ReactNode; side?: ReactNode }) => (
  <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]"><div className="min-w-0 space-y-5">{children}</div><div className="min-w-0 space-y-5">{side}<Attention /><MyTasks /></div></div>
)
/** Headline figures in a row. */
export const Figures = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{children}</div>

const TOKEN = { SCHEDULED: 'bg-surface text-muted ring-1 ring-line', CHECKED_IN: 'bg-amber-100 text-amber-800', IN_PROGRESS: 'bg-brand-100 text-brand-800' } as const
/** One patient of today as a row: token, who, why they came and how long they have waited. `children` holds what can be done. */
export function VisitRow({ v, now, doctor, vitals, children }: { v: Visit; now: number; /** Whose patient, when the list holds more than one doctor's. */ doctor?: string; /** Say whether vitals were taken. */ vitals?: boolean; children?: ReactNode }) {
  const joined = v.channel === 'TELE' && v.tele?.status === 'WAITING' && v.tele.patientJoinedAt
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
      <span className={clsx('grid size-10 shrink-0 place-items-center rounded-xl font-bold tabular-nums', TOKEN[v.status])} title="Token">{v.tokenNo ?? '-'}</span>
      <span className="min-w-40 flex-1">
        <span className="flex flex-wrap items-center gap-x-2"><Link to={`/patients/${v.patient.id}`} className="rounded text-sm font-semibold outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{v.patient.fullName}</Link>
          <span className="text-xs text-muted">{[ageText(v.patient), v.patient.gender ? { FEMALE: 'Female', MALE: 'Male', OTHER: 'Other' }[v.patient.gender] : null].filter(Boolean).join(', ')}</span>
          {v.channel === 'TELE' && <Pill className="bg-sky-50 text-sky-700"><Video size={12} className="mr-1 inline" aria-hidden />Video</Pill>}{joined && <Pill className="bg-amber-100 text-amber-800">In the video room</Pill>}</span>
        <span className="block text-xs text-muted">{[v.status === 'CHECKED_IN' && v.checkedInAt ? `Waiting ${waited(v.checkedInAt, now)}` : v.status === 'IN_PROGRESS' && v.calledAt ? `Called ${waited(v.calledAt, now) === 'just now' ? 'just now' : `${waited(v.calledAt, now)} ago`}` : `Booked for ${fmtTime(v.scheduledAt)}`, doctor, v.reason].filter(Boolean).join(' · ')}</span>
      </span>
      {vitals && v.vitalsTaken && <span className="inline-flex items-center gap-1 text-xs text-muted"><HeartPulse size={14} aria-hidden /> Vitals taken</span>}
      <span className="flex items-center gap-1.5">{children}</span>
    </li>
  )
}
export const Rows = ({ children, empty, n }: { children: ReactNode; empty: ReactNode; n: number }) => (n === 0 ? <Empty>{empty}</Empty> : <ul className="divide-y divide-line">{children}</ul>)
