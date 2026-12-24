import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Check, Circle, ExternalLink, Power, QrCode } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import { LoadError, Loading, Problem } from '../../components/States'
import { Button, Field, inputCls } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { fmtDate, fmtTime } from '../../lib/format'
import AbdmConsents from './AbdmConsents'

interface Config {
  hfrFacilityId: string | null; facilityName: string | null; hipId: string | null; clientId: string | null; clientSecretSet: boolean; sandbox: boolean; active: boolean; gatewayAvailable: boolean
  confirms: 'VERIFIED' | 'SANDBOX' | 'TEST' | null
  lastOkAt: string | null; lastOkCall: string | null; lastErrorAt: string | null; lastErrorCall: string | null; lastErrorText: string | null; clockOffsetMs: number | null
  callback: { address: string | null; registered: string | null; registeredAt: string | null; trusted: boolean }
  consentSignature: 'REQUIRED' | 'RECORD_ONLY' | null
  facility: { roles: string[]; checkedAt: string | null }
  liveAt: string | null; messages: boolean
  doctors: { total: number; registered: number; hpr: number }
}
/** Only what was edited is sent. A secret left alone is not sent at all, so it stays as it is; null forgets it. */
type Changes = Partial<Pick<Config, 'hfrFacilityId' | 'facilityName' | 'hipId' | 'clientId' | 'sandbox'>> & { clientSecret?: string | null }

const at = (iso: string | null) => (iso ? `${fmtDate(iso)}, ${fmtTime(iso)}` : '')

export default function Abdm() {
  const { can } = useAuth()
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['abdm-config'], queryFn: () => api<Config>('/abdm/facility-config') })
  if (isLoading) return <Loading />
  if (error || !data) return <LoadError error={error} retry={() => void refetch()} what="The ABDM settings" />
  return (
    <div className="max-w-3xl space-y-8">
      <Standing c={data} />
      <Steps c={data} edit={can('settings:write')} owner={can('abdm:golive')} />
      <Details key={`${data.clientSecretSet}${data.sandbox}`} c={data} edit={can('settings:write')} />
      {data.active && <CounterCode />}
      <AbdmConsents />
    </div>
  )
}

/** One honest sentence about where the hospital stands. "On" is never "certified": that is a paper from the National Health Authority, and this screen cannot know of it. */
function Standing({ c }: { c: Config }) {
  const real = c.confirms === 'VERIFIED'
  const tone = !c.active ? 'bg-amber-50 text-amber-900 ring-amber-200' : real ? 'bg-brand-50 text-brand-900 ring-brand-200' : c.confirms === 'TEST' ? 'bg-red-50 text-red-900 ring-red-200' : 'bg-sky-50 text-sky-900 ring-sky-200'
  return (
    <section className={clsx('rounded-2xl p-5 text-sm ring-1 ring-inset', tone)}>
      <h2 className="text-base font-semibold">{!c.active ? 'ABDM is off' : real ? 'ABDM is on' : c.confirms === 'TEST' ? 'TEST: connected to a stand-in on this computer' : 'ABDM is on, in the test environment (sandbox)'}</h2>
      <p className="mt-1">
        {!c.active ? 'The Ayushman Bharat Digital Mission (ABDM) links health records across hospitals, with the patient’s consent. Until this hospital is registered with the National Health Authority and switched on below, no record is linked, sent or received. The desk can still write down an ABHA number, marked not verified.'
          : real ? `Since ${at(c.liveAt)}. Visits are linked for patients who agree, and records move only under a patient’s consent.`
            : c.confirms === 'TEST' ? 'Nothing here is real. The stand-in answers in place of the National Health Authority and everything it confirms is marked TEST.' : 'Only test accounts work here. An ABHA confirmed in the sandbox is not a real one and is marked so. Do not use it for patients.'}
      </p>
      {!c.gatewayAvailable && <p className="mt-2 font-semibold">This installation has no ABDM connection at all. Whoever runs the server can add it.</p>}
    </section>
  )
}

function Step({ done, title, children }: { done: boolean; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3 px-4 py-3.5 text-sm">
      <span className={clsx('mt-0.5 grid size-5 shrink-0 place-items-center rounded-full', done ? 'bg-brand-700 text-white' : 'text-muted')}>{done ? <Check size={13} /> : <Circle size={18} />}</span>
      <div className="min-w-0 flex-1"><b className="block font-semibold">{title}<span className="sr-only">{done ? ' (done)' : ' (not done)'}</span></b><div className="mt-0.5 space-y-2 text-muted">{children}</div></div>
    </li>
  )
}
const Site = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline">{children}<ExternalLink size={12} /></a>

/** Every tick is a fact the server recorded: something saved, or something ABDM answered. */
function Steps({ c, edit, owner }: { c: Config; edit: boolean; owner: boolean }) {
  const qc = useQueryClient()
  const ask = useAsk()
  const put = (r: Config) => qc.setQueryData(['abdm-config'], r)
  const act = (path: string) => () => api<Config>(path, { method: 'POST' })
  const failed = () => void qc.invalidateQueries({ queryKey: ['abdm-config'] })
  const check = useMutation({ mutationFn: act('/abdm/connection/check'), onSuccess: put, onError: failed })
  const register = useMutation({ mutationFn: act('/abdm/connection/callback'), onSuccess: put, onError: failed })
  const live = useMutation({ mutationFn: (on: boolean) => api<Config>('/abdm/live', { method: 'POST', body: JSON.stringify({ on }) }), onSuccess: put })
  const saved = !!c.clientId && c.clientSecretSet, worked = !!c.lastOkAt, found = c.facility.roles.length > 0, registered = !!c.callback.registered && c.callback.registered === c.callback.address
  const recentError = c.lastErrorAt && (!c.lastOkAt || c.lastErrorAt > c.lastOkAt)
  return (
    <section>
      <h3 className="mb-2 text-base font-semibold">Going live, step by step</h3>
      <ol className="divide-y divide-line rounded-2xl ring-1 ring-inset ring-line">
        <Step done={!!c.hfrFacilityId && c.doctors.total > 0 && c.doctors.hpr === c.doctors.total} title="Register the hospital and its doctors">
          <p>The hospital needs an ID from the <Site href="https://facility.abdm.gov.in">Health Facility Registry</Site> and each doctor one from the <Site href="https://hpr.abdm.gov.in">Healthcare Professionals Registry</Site>. This page cannot check them; it keeps what you enter.</p>
          <p>{c.doctors.registered} of {c.doctors.total} {c.doctors.total === 1 ? 'doctor has' : 'doctors have'} a registration number here, and {c.doctors.hpr} {c.doctors.hpr === 1 ? 'has' : 'have'} an HPR ID. Without a registration number a doctor cannot ask for records from elsewhere.</p>
        </Step>
        <Step done={saved} title="Get a client ID and secret, and save them below">
          <p>They come from the <Site href="https://sandbox.abdm.gov.in">ABDM sandbox</Site> after your request is approved. Production ones follow only after functional testing, a security audit and the exit process. The sandbox pages list each step.</p>
        </Step>
        <Step done={worked} title="Check the connection">
          <p>{worked ? `ABDM last answered on ${at(c.lastOkAt)}.` : 'ABDM has not answered with these details yet.'}{c.clockOffsetMs && Math.abs(c.clockOffsetMs) > 5000 ? ` This server's clock is ${Math.round(Math.abs(c.clockOffsetMs) / 1000)} seconds off. Have it corrected.` : ''}</p>
          {worked && <p>{found ? `This facility is on your ABDM account as ${c.facility.roles.join(' and ')}.` : c.facility.checkedAt ? 'Your ABDM account does not list this facility yet. Link it there as HIP and HIU, then check again.' : ''}</p>}
          {recentError && <p className="text-red-700">Last problem, {at(c.lastErrorAt)}: {c.lastErrorText}</p>}
          {edit && <Button variant="ghost" className="!px-3 !py-2 text-xs" disabled={!saved || !c.gatewayAvailable || check.isPending} onClick={() => check.mutate()}>{check.isPending ? 'Checking…' : 'Check now'}</Button>}
          <Problem error={check.error} />
        </Step>
        <Step done={registered} title="Tell ABDM where to reach this system">
          {c.callback.address ? <p className="break-all">Address: {c.callback.address}{c.callback.registeredAt ? `, registered ${at(c.callback.registeredAt)}` : ''}</p> : <p>This system has no public address yet. Whoever runs the server sets it (ABDM_PUBLIC_URL).</p>}
          {c.callback.registered && !registered && <p className="break-all text-amber-800">ABDM has another address: {c.callback.registered}</p>}
          {edit && c.callback.address && !registered && <Button variant="ghost" className="!px-3 !py-2 text-xs" disabled={!worked || register.isPending} onClick={() => register.mutate()}>{register.isPending ? 'Registering…' : 'Register this address'}</Button>}
          <Problem error={register.error} />
        </Step>
        <Step done={c.callback.trusted} title="Know a message from ABDM when it comes">
          <p>{c.callback.trusted ? 'The keys are set on the server. Anything not signed by ABDM is refused.' : 'The National Health Authority tells you which keys and names its messages carry when it takes a system on. Whoever runs the server sets them. Until then every message is refused.'}</p>
          {c.consentSignature === 'RECORD_ONLY' && <p className="text-amber-800">The server is set to accept consents without checking their signature. Each one is marked so.</p>}
        </Step>
        <Step done={c.active} title="Switch it on">
          <p>Only the owner can do this.{!c.messages && ' Text messages are not set up, so patients cannot link visits from their own app: that needs a code by SMS.'}</p>
          {owner && (c.active
            ? <Button variant="ghost" className="!px-3 !py-2 text-xs !text-red-600" disabled={live.isPending} onClick={() => void ask({ title: 'Switch ABDM off?', body: 'Nothing more is linked, sent or received. Records already received stay until their consent ends, and are still erased on time.', yes: 'Switch off', danger: true }).then((v) => { if (v !== null) live.mutate(false) })}><Power size={14} /> Switch off</Button>
            : <Button className="!px-3 !py-2 text-xs" disabled={live.isPending || !c.gatewayAvailable} onClick={() => void ask({ title: c.sandbox ? 'Switch on, in the sandbox?' : 'Switch ABDM on for patients?', body: c.sandbox ? 'This is ABDM’s test environment. Use test accounts only.' : 'From now on visits are linked for patients who agree, and records are sent when a patient’s consent asks for them.', yes: 'Switch on' }).then((v) => { if (v !== null) live.mutate(true) })}><Power size={14} /> {live.isPending ? 'Switching…' : 'Switch on'}</Button>)}
          <Problem error={live.error} />
        </Step>
      </ol>
    </section>
  )
}

function Details({ c, edit }: { c: Config; edit: boolean }) {
  const qc = useQueryClient()
  const [f, setF] = useState<Changes>({})
  const save = useMutation({ mutationFn: () => api<Config>('/abdm/facility-config', { method: 'PUT', body: JSON.stringify(f) }), onSuccess: (saved) => { qc.setQueryData(['abdm-config'], saved); setF({}) } })
  const v = { ...c, ...f }
  const changed = Object.keys(f).length > 0
  const secret = f.clientSecret === undefined ? (c.clientSecretSet ? 'saved' : 'not saved') : f.clientSecret === null ? 'will be removed when you save' : 'will be replaced when you save'
  const locked = c.active
  const text = (k: 'facilityName' | 'hfrFacilityId' | 'hipId' | 'clientId', label: string, max: number, placeholder?: string, fixed = false) => <Field label={label}><input className={inputCls} maxLength={max} placeholder={placeholder} disabled={fixed} value={v[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>
  return (
    <form className="space-y-4" autoComplete="off" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <h3 className="text-base font-semibold">Registration details</h3>
      {locked && <p className="text-sm text-muted">Switch ABDM off to change the HIP ID, the client ID, the secret or the environment.</p>}
      <fieldset disabled={!edit || save.isPending} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          {text('facilityName', 'Facility name in the registry', 100)}
          {text('hfrFacilityId', 'Health Facility Registry (HFR) ID', 12, 'IN and 10 digits')}
          {text('hipId', 'HIP and HIU ID, normally the same as the HFR ID', 50, undefined, locked)}
          {text('clientId', 'Client ID', 100, undefined, locked)}
        </div>
        <Field label={`Client secret: ${secret}`}>
          <input className={inputCls} type="password" autoComplete="new-password" maxLength={500} disabled={locked} placeholder={c.clientSecretSet ? 'Type a new one to replace it' : 'Type the client secret'} value={f.clientSecret ?? ''} onChange={(e) => { const { clientSecret: _, ...rest } = f; setF(e.target.value ? { ...rest, clientSecret: e.target.value } : rest) }} />
        </Field>
        <p className="text-xs text-muted">
          Stored encrypted and never shown again, not even here.
          {edit && !locked && c.clientSecretSet && f.clientSecret !== null && <> <button type="button" className="font-semibold text-red-600 hover:underline" onClick={() => setF({ ...f, clientSecret: null })}>Remove it</button></>}
        </p>
        <fieldset className="flex flex-wrap gap-x-6 gap-y-2 text-sm" disabled={locked}><legend className="mb-1.5 text-sm font-medium">These details belong to</legend>
          <label className="flex items-center gap-2"><input type="radio" name="env" checked={v.sandbox} onChange={() => setF({ ...f, sandbox: true })} /> The test environment (sandbox)</label>
          <label className="flex items-center gap-2"><input type="radio" name="env" checked={!v.sandbox} onChange={() => setF({ ...f, sandbox: false })} /> Production, for real patients</label>
        </fieldset>
      </fieldset>
      <Problem error={save.error} />
      {edit && (
        <div className="flex gap-3">
          <Button type="submit" disabled={!changed || save.isPending}>{save.isPending ? 'Saving…' : save.isSuccess && !changed ? 'Saved' : 'Save'}</Button>
          {changed && <Button type="button" variant="ghost" onClick={() => setF({})}>Discard</Button>}
        </div>
      )}
    </form>
  )
}

function CounterCode() {
  const [counter, setCounter] = useState('1')
  const show = useMutation({ mutationFn: () => openFile(`/abdm/counter-qr?counter=${encodeURIComponent(counter)}`) })
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); show.mutate() }}>
      <h3 className="text-base font-semibold">Scan and share</h3>
      <p className="text-sm text-muted">Print this code for a counter. A patient who scans it with a health app sends their name, date of birth and ABHA to the desk, and gets a token number. They appear on the Patients page.</p>
      <div className="flex flex-wrap items-end gap-3"><div className="w-40"><Field label="Counter"><input className={inputCls} maxLength={20} value={counter} onChange={(e) => setCounter(e.target.value.replace(/[^A-Za-z0-9]/g, ''))} /></Field></div><Button type="submit" variant="ghost" disabled={!counter || show.isPending}><QrCode size={16} /> Open the code</Button></div>
      <Problem error={show.error} />
    </form>
  )
}
