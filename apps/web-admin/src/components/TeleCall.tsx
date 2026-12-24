import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ExternalLink, Maximize2, Minimize2, Phone, PhoneOff, Video } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { fmtTime } from '../lib/format'
import { useAsk } from './Ask'
import { LoadError, Loading, Pill, Problem } from './States'
import { Button, RowMenu } from './ui'

type Service = 'NONE' | 'OPEN' | 'SIGNED'
interface TeleState { channel: string; window: { from: string; to: string }; video: Service; phone: string | null; session: { status: 'WAITING' | 'LIVE' | 'ENDED' | 'MISSED'; mode: 'VIDEO' | 'PHONE'; patientJoinedAt: string | null; doctorJoinedAt: string | null; startedAt: string | null; endedAt: string | null } | null }

/** The call of a video visit, beside the note. The patient joins from their app and waits; the doctor opens the room from here, or rings the patient when video does not work. */
export default function TeleCall({ appointmentId, locked, wide, onWide }: { appointmentId: string; locked: boolean; wide?: boolean; onWide?: () => void }) {
  const { can } = useAuth()
  const qc = useQueryClient(), ask = useAsk()
  const [url, setUrl] = useState<string | null>(null)
  const { data, error, refetch } = useQuery({ queryKey: ['tele', appointmentId], queryFn: () => api<TeleState>(`/appointments/${appointmentId}/tele`), refetchInterval: 5000 })
  const refresh = () => { for (const k of ['tele', 'consult', 'tele-schedule', 'today']) void qc.invalidateQueries({ queryKey: [k] }) }
  const start = useMutation({ mutationFn: (by: 'VIDEO' | 'PHONE') => api<{ url: string | null }>(`/appointments/${appointmentId}/tele/start`, { method: 'POST', body: JSON.stringify({ by }) }), onSuccess: (r) => { setUrl(r.url); refresh() } })
  const end = useMutation({ mutationFn: () => api(`/appointments/${appointmentId}/tele/end`, { method: 'POST', body: '{}' }), onSuccess: () => { setUrl(null); refresh() } })
  // A doctor on a call may not touch the keyboard for a long time; the call itself shows they are there.
  useEffect(() => { if (!url) return; const t = setInterval(() => window.dispatchEvent(new Event('hms:activity')), 30_000); return () => clearInterval(t) }, [url])
  if (!data) return error ? <LoadError error={error} retry={() => void refetch()} what="The video visit" /> : <Loading>Loading the video visit…</Loading>
  const s = data.session, live = s?.status === 'LIVE', byPhone = live && s.mode === 'PHONE', waiting = !!s?.patientJoinedAt && s.status === 'WAITING', doctor = can('tele:conduct')
  const early = Date.now() < Date.parse(data.window.from), late = Date.now() > Date.parse(data.window.to) && !live
  const phone = data.phone && <a href={`tel:${data.phone}`} className="font-semibold text-brand-700 hover:underline">{data.phone}</a>
  const stop = () => void ask({ title: 'End the call?', body: 'The room closes for the patient too. You can go on writing the note.', yes: 'End the call', run: () => end.mutateAsync() })
  const said = locked ? 'This visit is signed.' : s?.status === 'ENDED' ? `The call ended${s.endedAt ? ` at ${fmtTime(s.endedAt)}` : ''}. Finish and sign the note.` : byPhone ? null
    : early ? `The room opens at ${fmtTime(data.window.from)}, 15 minutes before the appointment.` : !doctor ? 'Only the doctor can open the call.' : live ? 'The room is open. Join again to go on.' : waiting ? `The patient has been in the waiting room since ${fmtTime(s!.patientJoinedAt!)}.` : late ? 'The time for this visit has passed. You can still start it.' : 'The patient has not joined yet. When you start, they get a message and can join from the app.'
  return (
    <section aria-label="Video visit" className="overflow-hidden rounded-2xl bg-white ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-2 bg-surface px-4 py-2.5">
        {byPhone ? <Phone size={16} className="text-brand-700" /> : <Video size={16} className="text-brand-700" />}<p className="mr-auto text-sm font-semibold">{byPhone ? 'Phone visit' : 'Video visit'}</p>
        {byPhone && <Pill className="bg-brand-100 text-brand-700">On call</Pill>}
        {waiting && <Pill className="bg-amber-100 text-amber-800">Patient is waiting</Pill>}
        {live && !byPhone && <Pill className={s.patientJoinedAt ? 'bg-brand-100 text-brand-700' : 'bg-white text-muted ring-1 ring-line'}>{s.patientJoinedAt ? 'Patient joined' : 'Patient not here yet'}</Pill>}
        {url && onWide && <button type="button" onClick={onWide} aria-label={wide ? 'Make the video smaller' : 'Make the video larger'} title={wide ? 'Make the video smaller' : 'Make the video larger'} className="rounded-lg p-1.5 text-muted outline-none hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200">{wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>}
      </div>
      {url && <iframe title="Video call with the patient" src={url} allow="camera; microphone; display-capture; fullscreen; autoplay" className={clsx('w-full bg-black', wide ? 'aspect-video' : 'aspect-[4/3]')} />}
      <div className="space-y-2.5 px-4 py-3 text-sm">
        {data.video === 'NONE' && !locked && !byPhone && s?.status !== 'ENDED' && <p className="text-amber-900"><b className="font-semibold">Video is not set up for this hospital yet.</b> Ring the patient and do the visit by phone. Whoever looks after the system can add a video server.</p>}
        {byPhone && <p>Ring the patient{phone ? <> on {phone}</> : ', who has no phone number on record'}. The visit has started and the note is open.</p>}
        {!url && said && (data.video !== 'NONE' || locked || s?.status === 'ENDED') && <p className="text-muted">{said}</p>}
        {url && data.video === 'OPEN' && <p className="text-xs text-muted">This hospital's video service lets in anyone who has the link. It is meant for trying things out.</p>}
        {doctor && !locked && (
          <div className="flex flex-wrap items-center gap-2">
            {!url && !byPhone && data.video !== 'NONE' && <Button size="sm" disabled={start.isPending || early} onClick={() => start.mutate('VIDEO')}><Video size={15} /> {start.isPending ? 'Opening…' : live ? 'Join again' : s?.status === 'ENDED' ? 'Open the room again' : 'Start video'}</Button>}
            {!live && s?.status !== 'ENDED' && data.video === 'NONE' && <Button size="sm" disabled={start.isPending || early} onClick={() => start.mutate('PHONE')}><Phone size={15} /> {start.isPending ? 'Starting…' : 'Start by phone'}</Button>}
            {live && <Button size="sm" variant="ghost" disabled={end.isPending} onClick={stop}><PhoneOff size={15} /> End the call</Button>}
            <RowMenu label="More for this call" items={[!!url && { label: 'Open the video in its own window', icon: <ExternalLink size={15} />, onSelect: () => window.open(url, '_blank', 'noopener') }, data.video !== 'NONE' && !byPhone && !early && { label: 'Go on by phone', hint: data.phone ? `Ring ${data.phone}` : 'No phone number on record', icon: <Phone size={15} />, onSelect: () => start.mutate('PHONE') }]} />
          </div>
        )}
        <Problem error={start.error ?? end.error} />
      </div>
    </section>
  )
}
