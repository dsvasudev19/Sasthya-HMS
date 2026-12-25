import { ConfirmModal, Load, Pill, Problem, toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import Select from '../../components/Select'
import { Button, Field } from '../../components/ui'
import { api } from '../../lib/api'

interface Person { identityId: string; name: string | null; phone: string; enrolled: boolean }
interface Policy { require2fa: boolean; idleMinutes: number; mobileIdleMinutes: number; people: Person[] }
const IDLE = [5, 10, 15, 20, 30, 45, 60, 120, 240], MOBILE = [60, 240, 480, 720, 1440, 10080]
const span = (m: number) => (m < 60 ? `${m} minutes` : m < 1440 ? `${m / 60} hour${m === 60 ? '' : 's'}` : m === 1440 ? '1 day' : `${m / 1440} days`)
const choices = (list: number[], now: number) => [...new Set([...list, now])].sort((a, b) => a - b).map((m) => ({ value: String(m), label: span(m) }))

/** Rules for everyone who signs in at this hospital. */
export default function SignInRules() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['sec-policy'], queryFn: () => api<Policy>('/security/policy') })
  const data = q.data
  const done = () => { qc.invalidateQueries({ queryKey: ['sec-policy'] }); window.dispatchEvent(new Event('hms:refresh-me')) }
  const save = (body: object) => api('/security/policy', { method: 'PUT', body: JSON.stringify(body) }).then(done)
  const set = useMutation({ mutationFn: save, onSuccess: () => toast('Saved') })
  const [asking, setAsking] = useState(false)
  const [resetting, setResetting] = useState<Person | null>(null)
  if (!data) return <Load q={q} what="The sign-in rules" />
  const missing = data.people.filter((p) => !p.enrolled).length
  return (
    <section className="max-w-3xl space-y-5 rounded-2xl p-5 ring-1 ring-line">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Lock an unused screen after"><Select ariaLabel="Lock an unused screen after" value={String(data.idleMinutes)} disabled={set.isPending} onChange={(v) => set.mutate({ idleMinutes: Number(v) })} options={choices(IDLE, data.idleMinutes)} /></Field>
        <Field label="Sign out of the staff phone app after"><Select ariaLabel="Sign out of the staff phone app after" value={String(data.mobileIdleMinutes)} disabled={set.isPending} onChange={(v) => set.mutate({ mobileIdleMinutes: Number(v) })} options={choices(MOBILE, data.mobileIdleMinutes)} /></Field>
        <p className="text-xs text-muted sm:col-span-2">Counted from the last time the person used it. A minute before a screen locks, it asks if they are still there. Shorter is safer on shared desks.</p>
      </div>
      <div className="flex items-start justify-between gap-4 border-t border-line pt-4"><div><h2 className="font-semibold">Two-step sign-in for everyone <Pill className={data.require2fa ? 'ml-1 bg-brand-100 text-brand-700' : 'ml-1 bg-slate-200 text-slate-600'}>{data.require2fa ? 'Required' : 'Optional'}</Pill></h2><p className="text-sm text-muted">Staff who have not set it up are stopped at a setup screen until they do. {missing > 0 && `${missing} of ${data.people.length} have not.`}</p></div>
        <Button variant="ghost" onClick={() => setAsking(true)}>{data.require2fa ? 'Make it optional' : 'Require it'}</Button></div>
      <Problem error={set.error as Error | null} />
      <ul className="divide-y divide-line text-sm">{data.people.map((p) => (
        <li key={p.identityId} className="flex flex-wrap items-center justify-between gap-2 py-2.5"><span><span className="font-semibold">{p.name}</span> <span className="text-xs text-muted">{p.phone}</span></span>
          <span className="flex items-center gap-3"><span className={p.enrolled ? 'text-brand-700' : 'text-amber-700'}>{p.enrolled ? 'On' : 'Not set up'}</span>{p.enrolled && <Button variant="ghost" size="sm" className="!text-red-600" onClick={() => setResetting(p)}>Reset</Button>}</span></li>))}</ul>
      {asking && <ConfirmModal title={data.require2fa ? 'Stop requiring two-step sign-in?' : 'Require two-step sign-in?'} action={data.require2fa ? 'Make it optional' : 'Require it'} onClose={() => setAsking(false)} onConfirm={() => save({ require2fa: !data.require2fa })}><p>{data.require2fa ? 'People who have set it up keep using it. Others will need only their password.' : `${missing} of your ${data.people.length} staff have not set it up. At their next click they will have to, with an authenticator app on their phone.`}</p></ConfirmModal>}
      {resetting && <ConfirmModal title={`Reset two-step sign-in for ${resetting.name}`} action="Reset" danger onClose={() => setResetting(null)} onConfirm={() => api(`/security/mfa/${resetting.identityId}/reset`, { method: 'POST', body: '{}' }).then(done)}><p>Do this only when they have lost both their phone and their recovery codes, and you are sure it is them asking. They are signed out everywhere, and only their password protects the account until they set it up again.</p></ConfirmModal>}
    </section>
  )
}
