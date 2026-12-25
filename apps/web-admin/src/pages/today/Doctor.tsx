import { Clock, Megaphone, PenLine, UserCheck, Users } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import ButtonLink from '../../components/ButtonLink'
import { Kpi, Panel } from '../../components/charts'
import { Load } from '../../components/States'
import { Button } from '../../components/ui'
import { ApiError } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { useCalling, useNow, useWork } from '../../lib/today'
import { lineFor, waited, type Visit } from '../../lib/workspace'
import { Columns, Figures, More, Rows, VisitRow } from './parts'

/** Calls this doctor's next patient and opens the visit. */
export function CallNext() {
  const { me } = useAuth(), nav = useNavigate(), work = useWork()
  const calling = useCalling((c) => nav(`/consult/${c.id}`))
  const next = lineFor(work.data?.visits?.visits ?? [], me!.user.id)[0]
  return <Button disabled={!next || calling.isPending} onClick={() => calling.mutate({ next: true })}><Megaphone size={16} /> {calling.isPending ? 'Calling…' : next ? `Call token ${next.tokenNo}` : 'Nobody to call'}</Button>
}

/** A doctor's day: who is in the room, who is next, who is still to come, and what was never signed. */
export default function DoctorToday() {
  const { me } = useAuth(), work = useWork(), now = useNow(work.data?.now), nav = useNavigate(), ask = useAsk()
  const calling = useCalling((c) => nav(`/consult/${c.id}`)), again = useCalling(), id = me!.user.id
  const call = (v: Visit, anyDoctor = false) => calling.mutate({ id: v.id, anyDoctor }, { onError: (e) => { if (e instanceof ApiError && e.code === 'OTHER_DOCTOR') void ask({ title: 'Call another doctor’s patient?', body: e.message, yes: 'Call them in' }).then((r) => { if (r !== null) call(v, true) }) } })
  return (
    <Columns>
      <Load q={work} what="Your patients">{(w) => {
        const all = w.visits?.visits ?? [], mine = all.filter((v) => v.doctorId === id)
        const inside = mine.filter((v) => v.status === 'IN_PROGRESS'), line = lineFor(all, id), later = mine.filter((v) => v.status === 'SCHEDULED' || (v.channel === 'TELE' && v.status === 'CHECKED_IN'))
        const longest = line.map((v) => v.checkedInAt).filter((x): x is string => !!x).sort()[0]
        return (
          <>
            <Figures>
              <Kpi label="Waiting for you" value={line.length} icon={<Users size={16} />} sub={longest ? `longest wait ${waited(longest, now)}` : 'nobody waiting'} />
              <Kpi label="With you" value={inside.length} icon={<UserCheck size={16} />} sub={inside.length > 1 ? 'some notes are still open' : 'now'} />
              <Kpi label="Still to come" value={later.length} icon={<Clock size={16} />} sub="booked for today" />
              <Kpi label="Not signed" value={w.unsigned?.length ?? 0} icon={<PenLine size={16} />} tone={w.unsigned?.length ? 'warn' : 'plain'} sub="from earlier days" />
            </Figures>
            {inside.length > 0 && <Panel title="With you now"><Rows n={inside.length} empty="">{inside.map((v) => <VisitRow key={v.id} v={v} now={now} vitals>
              {v.channel === 'IN_PERSON' && <Button size="sm" variant="quiet" disabled={again.isPending} onClick={() => again.mutate({ id: v.id })}><Megaphone size={14} /> Call again</Button>}<ButtonLink to={`/consult/${v.id}`} size="sm">Open the visit</ButtonLink></VisitRow>)}</Rows></Panel>}
            <Panel title="Waiting for you" action={<More to="/appointments">Whole day</More>}>
              <Rows n={line.length} empty="Nobody is waiting for you. Patients appear here once the front desk checks them in.">{line.map((v) => <VisitRow key={v.id} v={v} now={now} vitals doctor={v.doctorId ? undefined : 'Any available doctor'}>
                <Button size="sm" variant="ghost" disabled={calling.isPending} onClick={() => call(v)} ><Megaphone size={14} /> Call in<span className="sr-only">: {v.patient.fullName}</span></Button></VisitRow>)}</Rows>
            </Panel>
            {later.length > 0 && <Panel title="Still to come"><Rows n={later.length} empty="">{later.map((v) => <VisitRow key={v.id} v={v} now={now}>{v.channel === 'TELE' && <ButtonLink to={`/consult/${v.id}`} size="sm" variant={v.tele?.patientJoinedAt ? 'primary' : 'ghost'}>Open the video visit</ButtonLink>}</VisitRow>)}</Rows></Panel>}
            {!!w.unsigned?.length && (
              <Panel title="Seen but not signed"><p className="-mt-2 mb-3 text-sm text-muted">The prescription reaches the patient only when the note is signed.</p>
                <ul className="divide-y divide-line">{w.unsigned.map((u) => <li key={u.id} className="flex items-center gap-3 py-2.5 last:pb-0"><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{u.patient.fullName}</span><span className="block text-xs text-muted">{u.patient.patientNo}, {fmtDate(u.scheduledAt)}</span></span><ButtonLink to={`/consult/${u.id}`} size="sm" variant="ghost">Finish the note</ButtonLink></li>)}</ul></Panel>
            )}
          </>
        )
      }}</Load>
    </Columns>
  )
}
