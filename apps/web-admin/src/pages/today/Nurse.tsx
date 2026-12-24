import { BedDouble, HeartPulse, Megaphone, Siren, Users } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import ButtonLink from '../../components/ButtonLink'
import { Kpi, Panel } from '../../components/charts'
import { Load } from '../../components/States'
import { Button } from '../../components/ui'
import { useCalling, useNow, useWork } from '../../lib/today'
import { lineFor } from '../../lib/workspace'
import { Columns, Figures, More, Rows, VisitRow } from './parts'

/** Nursing: whose vitals are still to be taken, longest wait first, and calling patients in for the doctors. */
export default function NurseToday() {
  const work = useWork(), now = useNow(work.data?.now), nav = useNavigate(), calling = useCalling()
  return (
    <Load q={work} what="Today’s patients">{(w) => {
      const all = (w.visits?.visits ?? []).filter((v) => v.channel === 'IN_PERSON'), doctors = (w.doctors ?? []).filter((d) => !d.onLeave)
      const waiting = all.filter((v) => v.status === 'CHECKED_IN').sort((a, b) => (a.checkedInAt ?? a.scheduledAt).localeCompare(b.checkedInAt ?? b.scheduledAt)), todo = waiting.filter((v) => !v.vitalsTaken), ready = waiting.filter((v) => v.vitalsTaken)
      const name = (id: string | null) => (w.doctors ?? []).find((d) => d.id === id)?.name ?? 'Any available doctor'
      return (
        <Columns side={doctors.length > 0 && (
          <Panel title="Call the next patient">
            <ul className="space-y-3">{doctors.map((d) => {
              const next = lineFor(all, d.id)[0], inside = all.filter((v) => v.doctorId === d.id && v.status === 'IN_PROGRESS').sort((a, b) => (b.calledAt ?? '').localeCompare(a.calledAt ?? ''))[0]
              return (
                <li key={d.id} className="flex items-center gap-3"><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{d.name}</span><span className="block text-xs text-muted">{inside ? `With token ${inside.tokenNo}` : 'Free'}{d.room ? `, ${d.room}` : ''}</span></span>
                  {inside && <Button size="sm" variant="quiet" disabled={calling.isPending} onClick={() => calling.mutate({ id: inside.id })} >Again<span className="sr-only">: call token {inside.tokenNo} for {d.name}</span></Button>}
                  <Button size="sm" variant="ghost" disabled={!next || calling.isPending} onClick={() => calling.mutate({ next: d.id })} aria-label={next ? `Call token ${next.tokenNo} for ${d.name}` : `Nobody is waiting for ${d.name}`}><Megaphone size={14} /> {next ? `Token ${next.tokenNo}` : 'Nobody'}</Button></li>
              )
            })}</ul>
          </Panel>
        )}>
          <Figures>
            <Kpi label="Vitals to take" value={todo.length} icon={<HeartPulse size={16} />} tone={todo.length ? 'warn' : 'plain'} sub="checked in and waiting" />
            <Kpi label="Ready for the doctor" value={ready.length} icon={<Users size={16} />} sub="vitals taken" />
            {w.beds && <Kpi label="Inpatients" value={w.beds.admitted} icon={<BedDouble size={16} />} sub={`${w.beds.free} beds free`} onClick={() => nav('/ipd')} />}
            {w.emergency && <Kpi label="Emergency" value={w.emergency.waiting} icon={<Siren size={16} />} tone={w.emergency.waiting ? 'warn' : 'plain'} sub={`waiting, ${w.emergency.inCare} being treated`} onClick={() => nav('/emergency')} />}
          </Figures>
          <Panel title="Vitals to take" action={<More to="/appointments">Whole day</More>}>
            <Rows n={todo.length} empty="Everybody who is waiting has had their vitals taken.">{todo.map((v) => <VisitRow key={v.id} v={v} now={now} doctor={name(v.doctorId)}><ButtonLink to={`/consult/${v.id}`} size="sm"><HeartPulse size={14} /> Take vitals</ButtonLink></VisitRow>)}</Rows>
          </Panel>
          {ready.length > 0 && <Panel title="Ready for the doctor"><Rows n={ready.length} empty="">{ready.map((v) => <VisitRow key={v.id} v={v} now={now} doctor={name(v.doctorId)}><ButtonLink to={`/consult/${v.id}`} size="sm" variant="ghost">Open</ButtonLink></VisitRow>)}</Rows></Panel>}
        </Columns>
      )
    }}</Load>
  )
}
