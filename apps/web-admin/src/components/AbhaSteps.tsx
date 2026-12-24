import { useMutation } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Download } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { birthText, lower, type Profile } from '../lib/abdm'
import { api, ApiError, downloadFile } from '../lib/api'
import { ageText, fmtDob } from '../lib/format'
import type { PatientRow } from '../lib/types'
import { formatAbha } from './AbhaStatus'
import { Problem } from './States'
import { Button, Field, inputCls } from './ui'

export interface Session {
  id: string
  step: 'CODE' | 'MOBILE_CODE' | 'CHOOSE' | 'ADDRESS' | 'READY' | 'LINKED'
  message: string | null
  triesLeft: number
  isNew: boolean | null
  profile: Profile | null
  accounts: { number: string; name: string; address: string | null }[]
  suggestions: string[]
  hasCard: boolean
}
/** Whatever step the person is on, leaving clears what ABDM sent from the server. */
export function useSession() {
  const [session, setSession] = useState<Session | null>(null)
  const id = useRef<string | null>(null)
  useEffect(() => { id.current = session?.id ?? null }, [session])
  const end = () => { if (id.current) void api(`/abdm/abha/sessions/${id.current}`, { method: 'DELETE' }).catch(() => undefined); id.current = null }
  useEffect(() => () => { if (id.current) void api(`/abdm/abha/sessions/${id.current}`, { method: 'DELETE' }).catch(() => undefined) }, [])
  return { session, setSession, restart: () => { end(); setSession(null) } }
}

const post = <T,>(id: string, what: string, body: object) => api<T>(`/abdm/abha/sessions/${id}/${what}`, { method: 'POST', body: JSON.stringify(body) })

/** Everything after the first screen: the code, the choice, the address, and comparing with the patient's record. */
export function Steps({ session: s, setSession, restart, patient, live, onDone }: { session: Session; setSession: (s: Session) => void; restart: () => void; patient: PatientRow; live: boolean; onDone: () => void }) {
  return (
    <div className="space-y-4">
      {(s.step === 'CODE' || s.step === 'MOBILE_CODE') && <Code key={s.step} s={s} set={setSession} />}
      {s.step === 'CHOOSE' && <Choose s={s} set={setSession} />}
      {s.step === 'ADDRESS' && <Address s={s} set={setSession} />}
      {(s.step === 'READY' || s.step === 'LINKED') && s.profile && <Compare s={s} set={setSession} patient={patient} live={live} onDone={onDone} />}
      {s.step !== 'LINKED' && <button type="button" onClick={restart} className="text-sm font-semibold text-brand-700 hover:underline">Start again</button>}
    </div>
  )
}

function Code({ s, set }: { s: Session; set: (s: Session) => void }) {
  const [code, setCode] = useState('')
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => { box.current?.focus() }, [])
  const send = useMutation({ mutationFn: () => post<Session>(s.id, 'code', { code }), onSuccess: set, onError: () => { setCode(''); box.current?.focus() } })
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); send.mutate() }}>
      <p className="text-sm" role="status">{s.message ?? 'A one-time code was sent.'}</p>
      {s.step === 'MOBILE_CODE' && <p className="text-sm text-muted">The mobile number you entered is not the one linked to this Aadhaar, so ABDM checks it with a code of its own.</p>}
      <Field label={s.step === 'MOBILE_CODE' ? 'Code sent to the new mobile number' : 'One-time code'}>
        <input ref={box} className={`${inputCls} max-w-48 text-lg tracking-[0.3em]`} type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      </Field>
      <Problem error={send.error} />
      <Button type="submit" disabled={code.length < 4 || send.isPending}>{send.isPending ? 'Checking…' : 'Confirm the code'}</Button>
      <p className="text-xs text-muted">Ask the patient to read the code to you. It is not kept.</p>
    </form>
  )
}

function Choose({ s, set }: { s: Session; set: (s: Session) => void }) {
  const pick = useMutation({ mutationFn: (abhaNumber: string) => post<Session>(s.id, 'choose', { abhaNumber }), onSuccess: set })
  return (
    <div className="space-y-3">
      <p className="text-sm">This mobile number has {s.accounts.length} ABHA numbers. Which one is the patient&apos;s?</p>
      <ul className="space-y-2">
        {s.accounts.map((a) => (
          <li key={a.number}><button type="button" disabled={pick.isPending} onClick={() => pick.mutate(a.number)} className="w-full rounded-xl p-3 text-left text-sm ring-1 ring-line hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"><b className="block">{a.name}</b><span className="text-xs text-muted">{formatAbha(a.number)}{a.address ? ` · ${a.address}` : ''}</span></button></li>
        ))}
      </ul>
      <Problem error={pick.error} />
    </div>
  )
}

function Address({ s, set }: { s: Session; set: (s: Session) => void }) {
  const [address, setAddress] = useState(s.suggestions[0] ?? '')
  const pick = useMutation({ mutationFn: () => post<Session>(s.id, 'address', { address }), onSuccess: set })
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); pick.mutate() }}>
      <Ready>The ABHA number is ready{s.profile?.number ? `: ${formatAbha(s.profile.number)}` : ''}.</Ready>
      <p className="text-sm">Let the patient choose an ABHA address. It works like an email address for their health records.</p>
      {s.suggestions.length > 0 && <div className="flex flex-wrap gap-2">{s.suggestions.map((x) => <button key={x} type="button" aria-pressed={address === x} onClick={() => setAddress(x)} className={`rounded-full border px-3 py-1.5 text-sm ${address === x ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700' : 'border-line hover:bg-surface'}`}>{x}</button>)}</div>}
      <Field label="ABHA address"><input className={inputCls} value={address} maxLength={60} onChange={(e) => setAddress(e.target.value.toLowerCase().trim())} /></Field>
      <p className="text-xs text-muted">Letters, digits and dots, at least 4. It starts with a letter and does not end with a dot.</p>
      <Problem error={pick.error} />
      <Button type="submit" disabled={address.length < 4 || pick.isPending}>{pick.isPending ? 'Saving…' : 'Use this address'}</Button>
    </form>
  )
}

const Ready = ({ children }: { children: ReactNode }) => <p className="flex items-center gap-2 rounded-xl bg-brand-50 px-3 py-2 text-sm font-semibold text-brand-800"><CheckCircle2 size={16} className="shrink-0" />{children}</p>
export const differencesOf = (e: unknown) => (e instanceof ApiError && e.code === 'ABHA_DIFFERS' ? (e.body!.differences as string[]) : null)
/** Asked for in the patient's own terms, and never ticked for them. */
export const ShareChoice = ({ on, set, live }: { on: boolean; set: (v: boolean) => void; live: boolean }) => (
  <label className="flex items-start gap-3 rounded-xl p-3 text-sm ring-1 ring-line"><input type="checkbox" className="mt-0.5" checked={on} onChange={(e) => set(e.target.checked)} />
    <span><b className="block">The patient agrees that this hospital links their visits to their ABHA</b><span className="text-muted">They will see in their health app that they came here and when. Nobody can open a record without their consent.{live ? '' : ' Linking starts when the hospital switches ABDM on.'}</span></span>
  </label>
)
export function Differs({ list, reason, setReason }: { list: string[]; reason: string; setReason: (v: string) => void }) {
  return (
    <div role="alert" className="space-y-3 rounded-xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
      <p className="flex items-center gap-2 font-semibold"><AlertTriangle size={16} className="shrink-0" />These details do not match. Is this the same person?</p>
      <ul className="list-disc space-y-1 pl-5">{list.map((d) => <li key={d}>{d}</li>)}</ul>
      <Field label="If it is, say why they differ"><input className={inputCls} value={reason} maxLength={300} placeholder="Name changed after marriage, seen on her ID" onChange={(e) => setReason(e.target.value)} /></Field>
    </div>
  )
}

function Compare({ s, set, patient, live, onDone }: { s: Session; set: (s: Session) => void; patient: PatientRow; live: boolean; onDone: () => void }) {
  const p = s.profile!
  const [agreed, setAgreed] = useState(false)
  const [reason, setReason] = useState('')
  const link = useMutation({ mutationFn: () => api(`/abdm/abha/sessions/${s.id}/link`, { method: 'POST', body: JSON.stringify({ patientId: patient.id, agreedToShare: agreed, reason: reason.trim() || undefined }) }), onSuccess: () => set({ ...s, step: 'LINKED' }) })
  const card = useMutation({ mutationFn: () => downloadFile(`/abdm/abha/sessions/${s.id}/card`, `abha-card-${patient.patientNo}.png`) })
  const differ = differencesOf(link.error)
  const rows = [['Name', p.name, patient.fullName], ['Gender', p.gender ? lower(p.gender) : 'Not given', patient.gender ? lower(patient.gender) : 'Not set'], ['Date of birth', birthText(p.birth), patient.dobEstimated ? `About ${ageText(patient) ?? ''}` : fmtDob(patient.dateOfBirth)]]
  if (s.step === 'LINKED') return (
    <div className="space-y-4">
      <Ready>Saved on {patient.fullName}&apos;s record</Ready>
      <p className="text-sm">{p.number && <b className="block text-lg tracking-wide">{formatAbha(p.number)}</b>}{p.address}</p>
      <Problem error={card.error} />
      <div className="flex flex-wrap gap-2">{s.hasCard && <Button type="button" variant="ghost" disabled={card.isPending} onClick={() => card.mutate()}><Download size={16} /> {card.isPending ? 'Getting the card…' : 'Download the ABHA card'}</Button>}<Button type="button" onClick={onDone}>Done</Button></div>
      {s.hasCard && <p className="text-xs text-muted">The card can be downloaded here now, not later. The patient always has it in the ABHA app.</p>}
    </div>
  )
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); link.mutate() }}>
      <Ready>{s.isNew ? 'The ABHA was created' : 'ABDM found this ABHA'}</Ready>
      <p className="text-sm">{p.number && <b className="mr-2 tracking-wide">{formatAbha(p.number)}</b>}{p.address ?? 'No ABHA address yet, so visits cannot be linked.'}</p>
      <div className="overflow-x-auto rounded-xl ring-1 ring-line">
        <table className="w-full text-left text-sm">
          <thead className="bg-surface text-xs font-semibold"><tr><th className="px-3 py-2"><span className="sr-only">Detail</span></th><th className="px-3 py-2">At ABDM</th><th className="px-3 py-2">On this record</th></tr></thead>
          <tbody className="divide-y divide-line">{rows.map(([k, a, b]) => <tr key={k}><th className="px-3 py-2 font-medium text-muted">{k}</th><td className="px-3 py-2">{a}</td><td className="px-3 py-2">{b}</td></tr>)}</tbody>
        </table>
      </div>
      {p.address && <ShareChoice on={agreed} set={setAgreed} live={live} />}
      {differ ? <Differs list={differ} reason={reason} setReason={setReason} /> : <Problem error={link.error} />}
      <Button type="submit" className="w-full" disabled={link.isPending || (!!differ && reason.trim().length < 5)}>{link.isPending ? 'Saving…' : differ ? 'Yes, same person. Save the ABHA' : `Save on ${patient.fullName}’s record`}</Button>
    </form>
  )
}
