import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { DatabaseBackup, FileArchive, RotateCw, ShieldCheck } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button, Load, Notice, Pill, Problem } from '@hms/ui-web'
import { api } from '../lib/api'

interface Backup { at: string; ok: boolean; seconds: number; sizeBytes: number | null; artifact: string | null; details: { error?: string; problems?: string[]; backupMade?: string; tables?: number; rows?: number } | null }
type Kind = 'DATABASE' | 'DOCUMENTS' | 'RESTORE_TEST'
interface Running {
  workers: { id: string; host: string; version: string | null; provider: string | null; startedAt: string; lastSeenAt: string; running: number; state: 'alive' | 'lost' | 'stopped' }[]
  jobs: { job: string; scopes: number; failing: number; lastSuccessAt: string | null; overdueSeconds: number; lastError: string | null }[]
  queue: { due: number; waiting: number; oldestSeconds: number; pushDue: number; failed24h: number }
  backups: Record<Kind, { last: Backup | null; lastGood: Backup | null }>
}
interface Failures {
  jobs: { job: string; scope: string; hospital: string | null; failures: number; lastError: string | null; lastErrorAt: string | null; nextRunAt: string }[]
  messages: { id: string; tenantId: string; hospital: string | null; template: string; toPhone: string; error: string | null; createdAt: string; failed24h: number }[]
}

const JOB: Record<string, string> = {
  'lab-escalation': 'Critical lab results nobody has answered', push: 'Phone notifications', 'push-receipts': 'Phone notification receipts', reminders: 'Finding reminders to send', messages: 'Sending messages',
  reports: 'Scheduled reports', subscription: 'Trials and overdue subscriptions', 'platform-invoices': 'Monthly subscription invoices', 'kept-answers': 'Clearing kept answers to repeated requests', housekeeping: 'Clearing old records',
}
const STATE = { alive: ['Working', 'bg-brand-100 text-brand-700'], lost: ['Not answering', 'bg-red-100 text-red-700'], stopped: ['Stopped', 'bg-stone-200 text-stone-700'] } as const
const ago = (iso: string | null) => {
  if (!iso) return 'never'
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  return s < 90 ? `${Math.round(s)} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172_800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86_400)} days ago`
}
const size = (b: number | null) => (b === null ? '' : b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : b < 1e9 ? `${(b / 1e6).toFixed(1)} MB` : `${(b / 1e9).toFixed(2)} GB`)
const days = (iso: string | undefined) => (iso ? (Date.now() - new Date(iso).getTime()) / 86_400_000 : Infinity)

const Box = ({ title, note, children }: { title: string; note?: string; children: ReactNode }) => <section className="space-y-3"><div><h2 className="text-lg font-semibold">{title}</h2>{note && <p className="text-sm text-muted">{note}</p>}</div>{children}</section>
const Table = ({ heads, children }: { heads: string[]; children: ReactNode }) => <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[640px] text-left text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{heads.map((h, i) => <th key={i} className="px-4 py-3">{h}</th>)}</tr></thead><tbody className="divide-y divide-line">{children}</tbody></table></div>

function BackupCard({ icon, title, limit, b, never }: { icon: ReactNode; title: string; /** Older than this many days is late. */ limit: number; b: { last: Backup | null; lastGood: Backup | null }; never: string }) {
  const good = b.lastGood, failed = b.last && !b.last.ok, late = days(good?.at) > limit
  return (
    <div className={clsx('rounded-2xl p-4 text-sm ring-1', failed || late ? 'bg-red-50 ring-red-200' : 'ring-line')}>
      <p className="flex items-center gap-2 font-semibold">{icon}{title}</p>
      {good ? <p className="mt-2 text-2xl font-bold">{ago(good.at)}</p> : <p className="mt-2 font-semibold text-red-700">{never}</p>}
      {good && <p className="text-muted">{[size(good.sizeBytes), `took ${good.seconds < 90 ? `${good.seconds} s` : `${Math.round(good.seconds / 60)} min`}`, good.details?.tables ? `${good.details.tables} tables and ${good.details.rows?.toLocaleString('en-IN')} rows compared` : ''].filter(Boolean).join(' · ')}</p>}
      {good && late && <p className="mt-1 font-semibold text-red-700">Late: it should be no older than {limit === 1.25 ? 'a day' : `${limit} days`}.</p>}
      {failed && <p className="mt-1 break-words text-red-700">The last one failed {ago(b.last!.at)}: {b.last!.details?.error ?? b.last!.details?.problems?.[0] ?? 'see the backup log'}</p>}
    </div>
  )
}

const useRunning = () => useQuery({ queryKey: ['system'], queryFn: () => api<Running>('/platform/system'), refetchInterval: 15_000 })
/** For the badge at the top of the page: null until it is known. */
export function useBackgroundOk(): boolean | null {
  const d = useRunning().data
  if (!d) return null
  return d.workers.some((w) => w.state === 'alive') && !d.jobs.some((j) => j.failing > 0 || j.overdueSeconds > 1800) && days(d.backups.DATABASE.lastGood?.at) <= 1.25
}

/** Is the background work alive, is anything stuck, and could the data be brought back today? */
export default function RunningPanel() {
  const qc = useQueryClient()
  const q = useRunning()
  const f = useQuery({ queryKey: ['system-failures'], queryFn: () => api<Failures>('/platform/system/failures'), refetchInterval: 60_000 })
  const done = () => { void qc.invalidateQueries({ queryKey: ['system'] }); void qc.invalidateQueries({ queryKey: ['system-failures'] }) }
  const job = useMutation({ mutationFn: (b: { job: string; scope: string }) => api('/platform/system/jobs/retry', { method: 'POST', body: JSON.stringify(b) }), onSuccess: done })
  const send = useMutation({ mutationFn: (tenantId: string) => api<{ queued: number }>('/platform/system/messages/retry', { method: 'POST', body: JSON.stringify({ tenantId }) }), onSuccess: done })
  return (
    <Load q={q} what="The background work">{(d) => {
      const alive = d.workers.filter((w) => w.state === 'alive').length, sick = d.jobs.filter((j) => j.failing > 0 || j.overdueSeconds > 1800)
      const hospitals = [...new Map((f.data?.messages ?? []).map((m) => [m.tenantId, m])).values()]
      return (
        <div className="space-y-8">
          {alive === 0 && <Notice tone="red" title="No background worker is running">Reminders, messages, critical result escalation and scheduled reports are waiting. Start the worker service.</Notice>}
          <Box title="Backups" note="A backup is only worth what a restore has shown. The restore test brings the newest one back into an empty database and compares every table.">
            <div className="grid gap-3 md:grid-cols-3">
              <BackupCard icon={<DatabaseBackup size={16} />} title="Database backup" limit={1.25} b={d.backups.DATABASE} never="No backup has been made" />
              <BackupCard icon={<FileArchive size={16} />} title="Patient files backup" limit={1.25} b={d.backups.DOCUMENTS} never="No backup has been made" />
              <BackupCard icon={<ShieldCheck size={16} />} title="Last tested restore" limit={35} b={d.backups.RESTORE_TEST} never="A restore has never been tested" />
            </div>
          </Box>
          <Box title="Background workers" note={`${d.queue.due} message${d.queue.due === 1 ? '' : 's'} due now${d.queue.due ? `, the oldest for ${Math.ceil(d.queue.oldestSeconds / 60)} min` : ''} · ${d.queue.waiting} waiting for their time · ${d.queue.pushDue} phone notification${d.queue.pushDue === 1 ? '' : 's'} due`}>
            {d.workers.length === 0 ? <p className="rounded-2xl bg-surface py-8 text-center text-sm text-muted">No worker has run in the last day.</p> : (
              <Table heads={['Worker', 'State', 'Last seen', 'Sends with', 'Running now']}>{d.workers.map((w) => (
                <tr key={w.id}><td className="px-4 py-3 font-medium">{w.host}<div className="text-xs font-normal text-muted">since {new Date(w.startedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}{w.version ? ` · ${w.version}` : ''}</div></td>
                  <td className="px-4 py-3"><Pill className={STATE[w.state][1]}>{STATE[w.state][0]}</Pill></td><td className="whitespace-nowrap px-4 py-3 text-muted">{ago(w.lastSeenAt)}</td><td className="px-4 py-3 text-muted">{w.provider ?? '-'}</td><td className="px-4 py-3 text-muted">{w.running}</td></tr>
              ))}</Table>
            )}
          </Box>
          <Box title="Work done in the background" note={sick.length ? undefined : 'Everything is on time.'}>
            {d.jobs.length === 0 ? <p className="rounded-2xl bg-surface py-8 text-center text-sm text-muted">Nothing has run yet.</p> : (
              <Table heads={['Work', 'Last success', 'State']}>{d.jobs.map((j) => (
                <tr key={j.job}><td className="px-4 py-3 font-medium">{JOB[j.job] ?? j.job}</td><td className="whitespace-nowrap px-4 py-3 text-muted">{ago(j.lastSuccessAt)}</td>
                  <td className="px-4 py-3">{j.failing > 0 ? <Pill className="bg-red-100 text-red-700">Failing{j.scopes > 1 ? ` for ${j.failing} of ${j.scopes} hospitals` : ''}</Pill> : j.overdueSeconds > 1800 ? <Pill className="bg-amber-100 text-amber-800">{Math.round(j.overdueSeconds / 60)} min late</Pill> : <Pill className="bg-brand-100 text-brand-700">On time</Pill>}{j.lastError && <p className="mt-1 max-w-xl break-words text-xs text-muted">{j.lastError}</p>}</td></tr>
              ))}</Table>
            )}
          </Box>
          <Load q={f} what="The list of what failed">{(x) => (x.jobs.length || hospitals.length) ? (
            <Box title="Needs a push" note="Fix the cause first, for example the SMS account. Work that failed is tried again by itself, later each time. Messages that were given up stay so until someone sends them again.">
              <Problem error={job.error ?? send.error} />
              {send.data && <p role="status" className="text-sm text-brand-700">{send.data.queued} message{send.data.queued === 1 ? '' : 's'} will be sent again.</p>}
              <Table heads={['Hospital', 'What', 'Why', '']}>
                {x.jobs.map((j) => <tr key={j.job + j.scope}><td className="px-4 py-3 font-medium">{j.hospital ?? 'All hospitals'}</td><td className="px-4 py-3">{JOB[j.job] ?? j.job}<div className="text-xs text-muted">failed {j.failures} times, last {ago(j.lastErrorAt)}</div></td><td className="max-w-md break-words px-4 py-3 text-xs text-muted">{j.lastError}</td><td className="px-4 py-3 text-right"><Button variant="ghost" className="!px-3 !py-1.5 !text-xs" disabled={job.isPending} onClick={() => job.mutate({ job: j.job, scope: j.scope })}><RotateCw size={14} /> Try now</Button></td></tr>)}
                {hospitals.map((m) => <tr key={m.tenantId}><td className="px-4 py-3 font-medium">{m.hospital}</td><td className="px-4 py-3">{m.failed24h} message{m.failed24h === 1 ? '' : 's'} given up in the last day</td><td className="max-w-md break-words px-4 py-3 text-xs text-muted">{m.error}</td><td className="px-4 py-3 text-right"><Button variant="ghost" className="!px-3 !py-1.5 !text-xs" disabled={send.isPending} onClick={() => send.mutate(m.tenantId)}><RotateCw size={14} /> Send again</Button></td></tr>)}
              </Table>
            </Box>
          ) : null}</Load>
        </div>
      )
    }}</Load>
  )
}
