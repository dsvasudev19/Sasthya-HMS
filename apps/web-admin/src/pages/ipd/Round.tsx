import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { HeartPulse } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth'
import { AllergyLine } from '../../components/Safety'
import Select from '../../components/Select'
import { Load } from '../../components/States'
import { Button, Modal, Toolbar } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtTime } from '../../lib/format'
import type { AllergyStatus } from '../../lib/safety'
import type { Ward } from './wards'
import { dueText, DUE_TONE, inWords, minutesFrom, ScoreBox, type Adm, type Watch } from './care'
import { GiveModal, type ToGive } from './Medicines'
import { ReadingsModal } from './Observations'

interface Dose { orderId: string; name: string; dose: string; route: string; dueAt: string; state: 'NEXT' | 'DUE' | 'LATE'; secondCheck: boolean; instructions: string | null }
interface Row { id: string; admissionNo: string; patient: { id: string; fullName: string; patientNo: string; allergies: string[]; allergyStatus: AllergyStatus }; ward: { id: string; name: string } | null; bed: string | null; watch: Watch; doses: Dose[] }

/** The readings form needs the patient's age and sex, which the round does not carry. */
export function ReadingsFor({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['ipd', 'admission', id], queryFn: () => api<Adm>(`/ipd/admissions/${id}`) }), o = useQuery({ queryKey: ['ipd', 'observations', id, 1], queryFn: () => api<{ watch: Watch }>(`/ipd/admissions/${id}/observations?days=1`) })
  if (!q.data || !o.data) return <Modal title="Observations" onClose={onClose}><Load q={q.data ? o : q} what="This patient" /></Modal>
  return <ReadingsModal a={q.data} plan={o.data.watch.plan} onClose={onClose} />
}

/** One walk through the ward, bed by bed: what is due for each patient, and the button to do it. */
export default function Round({ wards }: { wards: Ward[] }) {
  const { can, branchId } = useAuth(), [wardId, setWardId] = useState('ALL'), [ahead, setAhead] = useState('60'), [all, setAll] = useState(false)
  const [giving, setGiving] = useState<{ r: Row; t: ToGive } | null>(null), [reading, setReading] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['ipd', 'round', branchId, wardId, ahead], queryFn: () => api<Row[]>(`/ipd/round?ahead=${ahead}${wardId === 'ALL' ? '' : `&wardId=${wardId}`}`), refetchInterval: 30_000, placeholderData: (d) => d })
  const list = q.data ?? [], soon = (r: Row) => r.watch.due.state !== 'OK' || minutesFrom(r.watch.due.dueAt) > -Number(ahead), busy = list.filter((r) => soon(r) || r.doses.length || r.watch.alert), shown = all ? list : busy
  const wardNames = [...new Set(shown.map((r) => r.ward?.name ?? 'No bed'))]
  return (
    <div>
      <Toolbar>
        {wards.length > 1 && <Select className="!w-52" value={wardId} onChange={setWardId} ariaLabel="Ward" options={[{ value: 'ALL', label: 'All wards' }, ...wards.map((w) => ({ value: w.id, label: w.name }))]} />}
        <Select className="!w-52" value={ahead} onChange={setAhead} ariaLabel="How far ahead" options={[{ value: '0', label: 'Due now' }, { value: '60', label: 'Due in the next hour' }, { value: '120', label: 'In the next 2 hours' }, { value: '240', label: 'In the next 4 hours' }]} />
        <label className="flex min-h-11 items-center gap-2 px-1 text-sm"><input type="checkbox" className="size-4 accent-brand-700" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show every patient</label>
        {q.data && <span className="ml-auto text-sm text-muted">{busy.length} of {list.length} {list.length === 1 ? 'patient' : 'patients'} with something due</span>}
      </Toolbar>
      {!q.data ? <Load q={q} what="The round" /> : !shown.length ? <p className="rounded-2xl bg-surface px-6 py-12 text-center text-sm text-muted">{list.length ? 'Nothing is due in this time. Look further ahead, or show every patient.' : 'Nobody is admitted here.'}</p> : wardNames.map((name) => (
        <section key={name} aria-label={name} className="mb-5"><h2 className="mb-2 font-semibold">{name}</h2>
          <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{shown.filter((r) => (r.ward?.name ?? 'No bed') === name).map((r) => (
            <li key={r.id} className="grid gap-x-6 gap-y-3 px-4 py-4 text-sm md:grid-cols-[16rem_1fr]">
              <div className="flex items-start gap-3"><ScoreBox score={r.watch.latest?.score} /><div className="min-w-0"><p className="text-xs font-semibold text-muted">{r.bed}</p><Link to={`/ipd/${r.id}`} className="text-base font-semibold hover:text-brand-700 hover:underline">{r.patient.fullName}</Link><AllergyLine className="mt-0.5 text-xs" status={r.patient.allergyStatus} allergies={r.patient.allergies} />{r.watch.alert && <Link to={`/ipd/${r.id}?tab=observations`} className="mt-1 block text-xs font-semibold text-red-700 underline underline-offset-2">Alert not answered for {inWords(minutesFrom(r.watch.alert.since))}</Link>}</div></div>
              <ul className="space-y-2">
                <li className="flex min-h-11 flex-wrap items-center gap-3"><span className={clsx('min-w-0 flex-1', DUE_TONE[r.watch.due.state])}>{dueText(r.watch.due)}</span>{can('vitals:write') && <Button size="sm" className="min-h-10" variant={soon(r) ? 'primary' : 'ghost'} onClick={() => setReading(r.id)}><HeartPulse size={14} /> Record</Button>}</li>
                {r.doses.map((d) => (
                  <li key={`${d.orderId}-${d.dueAt}`} className="flex min-h-11 flex-wrap items-center gap-3 border-t border-line pt-2"><span className={clsx('w-20 shrink-0 font-semibold tabular-nums', d.state === 'LATE' ? 'text-red-700' : d.state === 'DUE' ? 'text-amber-800' : 'text-muted')}>{fmtTime(d.dueAt)}</span>
                    <span className="min-w-0 flex-1 basis-48"><b>{d.name}</b> {d.dose}, {d.route.toLowerCase()}{d.state === 'LATE' && <span className="text-red-700"> · {inWords(minutesFrom(d.dueAt))} late</span>}{d.instructions && <span className="block text-xs text-muted">{d.instructions}</span>}</span>
                    {can('ipd:medicines') && <Button size="sm" className="min-h-10" variant={d.state === 'NEXT' ? 'ghost' : 'primary'} onClick={() => setGiving({ r, t: d })}>Give</Button>}</li>
                ))}
              </ul>
            </li>))}</ul></section>
      ))}
      {giving && <GiveModal who={giving.r.patient.fullName} bed={giving.r.bed} allergies={{ status: giving.r.patient.allergyStatus, list: giving.r.patient.allergies }} t={giving.t} onClose={() => setGiving(null)} />}
      {reading && <ReadingsFor id={reading} onClose={() => setReading(null)} />}
    </div>
  )
}
