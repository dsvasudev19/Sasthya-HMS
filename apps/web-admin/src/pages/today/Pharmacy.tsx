import { CalendarClock, ClipboardList, PackageMinus, Trash2 } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import ButtonLink from '../../components/ButtonLink'
import { Kpi, Panel } from '../../components/charts'
import { Load } from '../../components/States'
import { drName } from '../../lib/doctors'
import { fmtTime } from '../../lib/format'
import { useNow, useWork } from '../../lib/today'
import { waited } from '../../lib/workspace'
import { Columns, Figures, More, Rows } from './parts'

/** The pharmacy: prescriptions waiting for their medicines, and the stock that needs somebody. */
export default function PharmacyToday() {
  const work = useWork(), now = useNow(work.data?.now), nav = useNavigate()
  return (
    <Columns>
      <Load q={work} what="The pharmacy’s work">{(w) => {
        const p = w.pharmacy!
        return (
          <>
            <Figures>
              <Kpi label="Prescriptions waiting" value={p.prescriptions} icon={<ClipboardList size={16} />} sub="last 3 days" />
              <Kpi label="Low on stock" value={p.low} icon={<PackageMinus size={16} />} tone={p.low ? 'warn' : 'plain'} sub="at the reorder level" onClick={() => nav('/pharmacy/inventory?view=alerts')} />
              <Kpi label="Expiring" value={p.soon} icon={<CalendarClock size={16} />} tone={p.soon ? 'warn' : 'plain'} sub="within 60 days" onClick={() => nav('/pharmacy/inventory?view=alerts')} />
              <Kpi label="Expired on the shelf" value={p.expired} icon={<Trash2 size={16} />} tone={p.expired ? 'alert' : 'plain'} sub="take them off" onClick={() => nav('/pharmacy/inventory?view=alerts')} />
            </Figures>
            {p.counter && <p className="rounded-xl bg-surface px-4 py-3 text-sm ring-1 ring-line">{p.shiftSince ? <>Your counter has been open since <b>{fmtTime(p.shiftSince)}</b>.</> : 'Your counter is not open yet. Open the shift at the counter to take cash.'}</p>}
            <Panel title="Prescriptions waiting" action={<More to="/pharmacy">Pharmacy</More>}>
              <Rows n={p.next.length} empty="No prescription is waiting for its medicines.">{p.next.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                  <span className="min-w-48 flex-1"><span className="text-sm font-semibold">{r.patient.fullName}</span><span className="ml-2 text-xs text-muted">{r.patient.patientNo}</span><span className="block text-xs text-muted">{[`${r.medicines} medicine${r.medicines === 1 ? '' : 's'}`, r.doctor?.fullName ? drName(r.doctor.fullName) : null, `signed ${waited(r.completedAt, now).replace(/^(?!just now)(.*)$/, '$1 ago')}`].filter(Boolean).join(' · ')}</span></span>
                  {p.counter && <ButtonLink to={`/pharmacy/pos?rx=${r.id}`} size="sm">Give the medicines</ButtonLink>}
                </li>
              ))}</Rows>
              {p.prescriptions > p.next.length && <p className="border-t border-line pt-3 text-xs text-muted">{p.prescriptions - p.next.length} more at the counter.</p>}
            </Panel>
          </>
        )
      }}</Load>
    </Columns>
  )
}
