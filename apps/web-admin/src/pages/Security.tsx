import { ConfirmModal, PasswordCard, Problem, SessionList, SignInDetails, TwoStep } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth, type Me } from '../auth'
import Select from '../components/Select'
import { Button, Field } from '../components/ui'
import { api } from '../lib/api'

interface Person { identityId: string; name: string | null; phone: string; enrolled: boolean }
interface Policy { require2fa: boolean; idleMinutes: number; mobileIdleMinutes: number; people: Person[] }
const IDLE = [5, 10, 15, 20, 30, 45, 60, 120, 240], MOBILE = [60, 240, 480, 720, 1440, 10080]
const span = (m: number) => (m < 60 ? `${m} minutes` : m < 1440 ? `${m / 60} hour${m === 60 ? '' : 's'}` : m === 1440 ? '1 day' : `${m / 1440} days`)
const choices = (list: number[], now: number) => [...new Set([...list, now])].sort((a, b) => a - b).map((m) => ({ value: String(m), label: span(m) }))

function OrgPolicy() {
  const qc = useQueryClient()
  const { data, error, refetch } = useQuery({ queryKey: ['sec-policy'], queryFn: () => api<Policy>('/security/policy') })
  const done = () => { qc.invalidateQueries({ queryKey: ['sec-policy'] }); window.dispatchEvent(new Event('hms:refresh-me')) }
  const save = (body: object) => api('/security/policy', { method: 'PUT', body: JSON.stringify(body) }).then(done)
  const set = useMutation({ mutationFn: save })
  const [asking, setAsking] = useState(false)
  const [resetting, setResetting] = useState<Person | null>(null)
  if (!data) return error ? <Problem error={error as Error} retry={() => void refetch()} /> : <p role="status" className="text-sm text-muted">Loading…</p>
  const missing = data.people.filter((p) => !p.enrolled).length
  return (
    <section className="space-y-5 rounded-2xl p-5 ring-1 ring-line">
      <h2 className="text-lg font-semibold">For everyone at your hospital</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Lock an unused screen after"><Select ariaLabel="Lock an unused screen after" value={String(data.idleMinutes)} disabled={set.isPending} onChange={(v) => set.mutate({ idleMinutes: Number(v) })} options={choices(IDLE, data.idleMinutes)} /></Field>
        <Field label="Sign out of the staff phone app after"><Select ariaLabel="Sign out of the staff phone app after" value={String(data.mobileIdleMinutes)} disabled={set.isPending} onChange={(v) => set.mutate({ mobileIdleMinutes: Number(v) })} options={choices(MOBILE, data.mobileIdleMinutes)} /></Field>
        <p className="text-xs text-muted sm:col-span-2">Counted from the last time the person used it. A minute before a screen locks, it asks if they are still there. Shorter is safer on shared desks.</p>
      </div>
      <div className="flex items-start justify-between gap-4 border-t border-line pt-4"><div><h3 className="font-semibold">Require two-step sign-in</h3><p className="text-sm text-muted">Staff who have not set it up are stopped at a setup screen until they do. {missing > 0 && `${missing} of ${data.people.length} have not.`}</p></div>
        <Button variant={data.require2fa ? 'primary' : 'ghost'} aria-pressed={data.require2fa} onClick={() => setAsking(true)}>{data.require2fa ? 'Required' : 'Optional'}</Button></div>
      <Problem error={set.error as Error | null} />
      <ul className="divide-y divide-line text-sm">{data.people.map((p) => (
        <li key={p.identityId} className="flex flex-wrap items-center justify-between gap-2 py-2.5"><span><span className="font-semibold">{p.name}</span> <span className="text-xs text-muted">{p.phone}</span></span>
          <span className="flex items-center gap-3"><span className={p.enrolled ? 'text-brand-700' : 'text-amber-700'}>{p.enrolled ? 'On' : 'Not set up'}</span>{p.enrolled && <Button variant="ghost" className="!px-3 !py-1.5 text-red-600" onClick={() => setResetting(p)}>Reset</Button>}</span></li>))}</ul>
      {asking && <ConfirmModal title={data.require2fa ? 'Stop requiring two-step sign-in?' : 'Require two-step sign-in?'} action={data.require2fa ? 'Make it optional' : 'Require it'} onClose={() => setAsking(false)} onConfirm={() => save({ require2fa: !data.require2fa })}><p>{data.require2fa ? 'People who have set it up keep using it. Others will need only their password.' : `${missing} of your ${data.people.length} staff have not set it up. At their next click they will have to, with an authenticator app on their phone.`}</p></ConfirmModal>}
      {resetting && <ConfirmModal title={`Reset two-step sign-in for ${resetting.name}`} action="Reset" danger onClose={() => setResetting(null)} onConfirm={() => api(`/security/mfa/${resetting.identityId}/reset`, { method: 'POST', body: '{}' }).then(done)}><p>Do this only when they have lost both their phone and their recovery codes, and you are sure it is them asking. They are signed out everywhere, and only their password protects the account until they set it up again.</p></ConfirmModal>}
    </section>
  )
}

export default function Security() {
  const { can, apply } = useAuth()
  const [q] = useSearchParams()
  const refresh = () => window.dispatchEvent(new Event('hms:refresh-me'))
  return (
    <div className="space-y-5 px-px pb-6">
      <div><h1 className="text-2xl font-bold tracking-tight">Security</h1><p className="text-sm text-muted">Your own sign-in{can('security:manage') ? ', and the rules for your organization' : ''}.</p></div>
      {q.get('required') && <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800 ring-1 ring-amber-200">Your organization requires two-step sign-in. Set it up below to continue.</p>}
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <div className="space-y-5"><TwoStep api={api} who="staff" onReady={refresh} /><SignInDetails api={api} /></div>
        <div className="space-y-5"><SessionList api={api} /><PasswordCard<Me & { token: string }> api={api} onChanged={apply} /></div>
      </div>
      {can('security:manage') && <OrgPolicy />}
    </div>
  )
}
