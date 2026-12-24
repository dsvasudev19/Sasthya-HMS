import { Button, ConfirmModal, Field, inputCls, Kpi, Load, Notice, PageHeader, Panel, Pill, Problem, toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import RunningPanel, { useBackgroundOk } from '../components/Running'
import { api } from '../lib/api'
import { fmtWhen, many } from '../lib/format'

interface Health { ok: boolean; checkedAt: string; database: { latencyMs: number }; messages: { queued: number; failedLast24h: number; oldestQueuedSeconds: number }; errors: { lastHour: number; last24h: number }; securityEvents24h: number; hospitals: Record<string, number>; maintenance: boolean; uptimeSeconds: number }
interface Flag { key: string; enabled: boolean; value: { message?: string; days?: number } | null }
const up = (s: number) => (s < 3600 ? many(Math.max(1, Math.round(s / 60)), 'minute') : s < 172_800 ? many(Math.round(s / 3600), 'hour') : many(Math.round(s / 86_400), 'day'))

const useFlag = () => {
  const qc = useQueryClient()
  return useMutation({ mutationFn: ({ key, ...body }: { key: string; enabled: boolean; value?: unknown; said: string }) => api(`/platform/flags/${key}`, { method: 'PUT', body: JSON.stringify({ enabled: body.enabled, value: body.value }) }), onSuccess: (_, v) => { toast(v.said); for (const k of ['flags', 'health', 'audit']) void qc.invalidateQueries({ queryKey: [k] }) } })
}

/** Pausing all saving, for every hospital at once. The message is what their staff read while it lasts. */
function Maintenance({ flag }: { flag?: Flag }) {
  const put = useFlag(), [msg, setMsg] = useState(flag?.value?.message ?? ''), [asking, setAsking] = useState(false), on = !!flag?.enabled
  return (
    <Panel title="Maintenance mode">
      <form className="space-y-4 text-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); if (on) put.mutate({ key: 'maintenance_mode', enabled: true, value: { message: msg }, said: 'Message changed' }); else setAsking(true) }}>
        <p className="text-muted">{on ? 'Every hospital can read but not save.' : 'Pauses all saving for every hospital. Staff can still sign in and read.'}</p>
        <Field label="Message staff will read" required><input className={inputCls} required maxLength={200} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="We are updating Swasthya until 11 pm. You can read records, but not save." /></Field>
        <Problem error={put.error} />
        <div className="flex flex-wrap gap-2">{on ? <><Button type="button" disabled={put.isPending} onClick={() => put.mutate({ key: 'maintenance_mode', enabled: false, value: { message: msg }, said: 'Every hospital can save again' })}>Let hospitals save again</Button><Button type="submit" variant="ghost" disabled={put.isPending || !msg.trim() || msg === flag?.value?.message}>Change the message</Button></> : <Button type="submit" variant="ghost" disabled={!msg.trim()}>Pause all saving</Button>}</div>
      </form>
      {asking && <ConfirmModal title="Pause saving for every hospital?" action="Pause all saving" danger onClose={() => setAsking(false)} onConfirm={() => put.mutateAsync({ key: 'maintenance_mode', enabled: true, value: { message: msg }, said: 'Saving is paused for every hospital' })}><p>Nobody can register a patient, prescribe, bill or record anything until you turn this off. Do it only in an announced window.</p><p>Staff will read: “{msg}”</p></ConfirmModal>}
    </Panel>
  )
}

function Days({ flag, k, label, hint, max, std }: { flag?: Flag; k: string; label: string; hint: string; max: number; std: number }) {
  const put = useFlag(), now = String(flag?.value?.days ?? std), [v, setV] = useState(now), n = Number(v), ok = n >= 1 && n <= max
  return (
    <form className="flex flex-wrap items-start gap-3 py-3" onSubmit={(e: FormEvent) => { e.preventDefault(); if (ok && v !== now) put.mutate({ key: k, enabled: true, value: { days: n }, said: `${label}: ${many(n, 'day')}` }) }}>
      <div className="min-w-52 flex-1"><label htmlFor={k} className="font-medium">{label}</label><p className="text-xs text-muted">{hint}</p>{!ok && <p role="alert" className="mt-1 text-xs text-red-600">Between 1 and {max} days</p>}<Problem error={put.error} /></div>
      <div className="flex items-center gap-2"><input id={k} className={`${inputCls} !w-20 text-right`} inputMode="numeric" value={v} onChange={(e) => setV(e.target.value.replace(/\D/g, '').slice(0, 3))} /><span className="text-muted">days</span><Button type="submit" variant="ghost" disabled={!ok || v === now || put.isPending}>Save</Button></div>
    </form>
  )
}

export default function System() {
  const nav = useNavigate(), put = useFlag(), [signup, setSignup] = useState(false)
  const health = useQuery({ queryKey: ['health'], queryFn: () => api<Health>('/platform/health'), refetchInterval: 15_000 })
  const flags = useQuery({ queryKey: ['flags'], queryFn: () => api<Flag[]>('/platform/flags') })
  const background = useBackgroundOk(), h = health.data, ok = h && background !== null ? h.ok && background : null
  return (
    <div className="space-y-8">
      <PageHeader title={<>System {ok !== null && <Pill className={ok ? 'bg-brand-100 text-brand-800' : 'bg-red-100 text-red-700'}>{ok ? 'Everything is working' : 'Needs attention'}</Pill>}</>} sub={h ? `Checked ${fmtWhen(h.checkedAt)}, and again every 15 seconds.` : 'Is the service working, and could it be brought back today?'} />
      <section className="!mt-0">
        <Load q={health} what="The state of the service">{(d) => (
          <>
            {d.maintenance && <div className="mb-4"><Notice title="Maintenance mode is on">No hospital can save anything. Turn it off below when the work is done.</Notice></div>}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
              <Kpi label="Database answers in" value={`${d.database.latencyMs} ms`} tone={d.database.latencyMs > 1000 ? 'alert' : 'plain'} sub="under 100 ms is normal" />
              <Kpi label="Errors, last hour" value={d.errors.lastHour} sub={`${d.errors.last24h.toLocaleString('en-IN')} in a day`} tone={d.errors.lastHour >= 20 ? 'alert' : 'plain'} onClick={() => nav('/logs?level=ERROR')} />
              <Kpi label="Security events" value={d.securityEvents24h} sub="in a day" onClick={() => nav('/logs?level=SECURITY')} />
              <Kpi label="Messages waiting" value={d.messages.queued} sub={d.messages.queued ? `oldest for ${up(d.messages.oldestQueuedSeconds)}` : 'none'} tone={d.messages.oldestQueuedSeconds > 900 ? 'warn' : 'plain'} />
              <Kpi label="Messages not sent" value={d.messages.failedLast24h} sub="in a day" tone={d.messages.failedLast24h ? 'warn' : 'plain'} />
              <Kpi label="Server running for" value={up(d.uptimeSeconds)} sub="since its last restart" />
            </div>
          </>
        )}</Load>
      </section>
      <RunningPanel />
      <Load q={flags} what="The switches">{(list) => { const get = (k: string) => list.find((f) => f.key === k), open = !!get('signup_open')?.enabled; return (
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <Maintenance flag={get('maintenance_mode')} />
          <Panel title="Rules for every hospital">
            <div className="divide-y divide-line text-sm">
              <div className="flex flex-wrap items-start gap-3 pb-3"><div className="min-w-52 flex-1"><p className="font-medium">Public sign-up</p><p className="text-xs text-muted">{open ? 'Open: anyone can start a trial by themselves.' : 'Closed: only an operator can set up a hospital.'}</p></div><Button variant="ghost" onClick={() => setSignup(true)}>{open ? 'Close it' : 'Open it'}</Button></div>
              <Days flag={get('trial_days')} k="trial_days" label="Length of a trial" hint="For hospitals that sign up from now on" max={180} std={30} />
              <Days flag={get('log_retention_days')} k="log_retention_days" label="Keep system logs for" hint="Older ones are deleted by themselves. The audits are never deleted." max={365} std={180} />
            </div>
          </Panel>
          {signup && <ConfirmModal title={open ? 'Close public sign-up?' : 'Open public sign-up?'} action={open ? 'Close sign-up' : 'Open sign-up'} onClose={() => setSignup(false)} onConfirm={() => put.mutateAsync({ key: 'signup_open', enabled: !open, said: open ? 'Sign-up is closed' : 'Sign-up is open' })}><p>{open ? 'Nobody new can start by themselves. Hospitals that already have an account are not touched.' : 'Anyone with a mobile number can start a trial without speaking to us first.'}</p></ConfirmModal>}
        </div>
      ) }}</Load>
    </div>
  )
}
