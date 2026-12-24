import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { BedDouble, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Kpi } from '../../components/charts'
import Select from '../../components/Select'
import { Empty, Load, LoadError, Tabs } from '../../components/States'
import { Button, PageHeader, rowCls, RowMenu, SearchBox, Table, Toolbar } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { AdmitModal } from './Admit'
import { useOverview, type Bed, type Ward } from './wards'
import { WardBeds, Watchlist } from './Board'
import { dayNo, dr } from './care'
import { outcomeName } from './Discharge'
import Round from './Round'
import { CareSettings, WardModal } from './Setup'

interface Row { id: string; admissionNo: string; status: string; admittedAt: string; dischargedAt: string | null; dischargeType: string | null; reason: string; expectedDischargeOn: string | null; patient: { id: string; fullName: string; patientNo: string }; doctorName: string | null; ward: string | null; bedCode: string | null }
type View = 'board' | 'due' | 'in' | 'out'
const LIMIT = 100

function Stays({ out }: { out: boolean }) {
  const { branchId } = useAuth(), nav = useNavigate(), [q, setQ] = useState('')
  const list = useQuery({ queryKey: ['ipd', 'list', out, q, branchId], queryFn: () => api<Row[]>(`/ipd/admissions?${new URLSearchParams({ status: out ? 'DISCHARGED' : 'ADMITTED', limit: String(LIMIT), ...(q.trim() ? { q: q.trim() } : {}) })}`), placeholderData: (d) => d })
  return (
    <>
      <Toolbar><SearchBox className="w-full sm:w-96" value={q} onChange={setQ} label="Search stays" placeholder="Name, patient number or admission number" /></Toolbar>
      {!list.data ? <Load q={list} what="The list" /> : (
        <Table label={out ? 'Discharged patients' : 'Patients in hospital'} minWidth={860} head={['Patient', 'Bed', 'Doctor', out ? 'Discharged' : 'In hospital', 'Reason']} empty={!list.data.length && <Empty>{q ? 'Nobody matches this search.' : out ? 'Nobody has been discharged yet.' : 'Nobody is admitted. Admit a patient from the bed board.'}</Empty>}>
          {list.data.map((r) => (
            <tr key={r.id} className={rowCls} onClick={() => nav(`/ipd/${r.id}`)}>
              <td><Link to={`/ipd/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold hover:text-brand-700 hover:underline">{r.patient.fullName}</Link><span className="block text-xs text-muted">{r.patient.patientNo} · {r.admissionNo}</span></td>
              <td>{r.ward ? `${r.ward}, ${r.bedCode}` : '-'}</td><td>{dr(r.doctorName)}</td>
              <td className="whitespace-nowrap">{out ? <>{fmtDate(r.dischargedAt)}<span className="block text-xs text-muted">{outcomeName(r.dischargeType)}</span></> : <>Day {dayNo(r.admittedAt)}<span className="block text-xs text-muted">since {fmtDate(r.admittedAt)}</span></>}</td><td className="max-w-64 truncate text-muted" title={r.reason}>{r.reason}</td>
            </tr>))}
        </Table>
      )}
      {list.data?.length === LIMIT && <p className="mt-2 text-xs text-muted">The {out ? 'latest' : 'first'} {LIMIT} are shown. Search to find the others.</p>}
    </>
  )
}

export default function Ipd() {
  const { can, branchId, canStart } = useAuth(), planned = canStart('ipd'), clinical = can('clinical:read')
  const [params, setParams] = useSearchParams(), asked = params.get('view') as View | null
  const view: View = asked && ['due', 'in', 'out'].includes(asked) && (asked !== 'due' || clinical) ? asked : 'board'
  const [admit, setAdmit] = useState<{ bed?: Bed } | null>(null), [ward, setWard] = useState<{ ward?: Ward } | null>(null), [setup, setSetup] = useState(false), [only, setOnly] = useState('ALL')
  const unbilled = useQuery({ queryKey: ['unbilled', '30', branchId], queryFn: () => api<{ items: { finalBill?: boolean }[] }>('/billing/unbilled?days=30'), enabled: can('billing:read') })
  const toBill = unbilled.data?.items.filter((i) => i.finalBill).length ?? 0
  const overview = useOverview(), o = overview.data
  if (!o) return <Load q={overview} what="The bed board" />
  const wards = o.wards.filter((w) => w.active), care = wards.flatMap((w) => w.beds.flatMap((b) => b.admission?.care ?? []))
  const waiting = care.filter((c) => c.alert).length, obsLate = care.filter((c) => c.due.state === 'LATE').length, doses = care.reduce((n, c) => n + c.dosesLate, 0), due = care.filter((c) => c.due.state !== 'OK' || c.dosesDue + c.dosesLate > 0).length
  const setView = (v: View) => setParams(v === 'board' ? {} : { view: v })
  return (
    <div className="pb-6">
      <PageHeader title="Inpatients" sub="Who is in which bed, what is due, and who needs someone first.">
        {toBill > 0 && <Link to="/billing?tab=unbilled" className="rounded-xl bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-900 ring-1 ring-amber-300">{toBill} final {toBill === 1 ? 'bill' : 'bills'} to raise</Link>}
        {can('ipd:write') && planned && <Button onClick={() => setAdmit({})} disabled={o.totals.available === 0} title={o.totals.available === 0 ? 'No bed is free' : undefined}><Plus size={16} /> Admit patient</Button>}
        {can('ipd:manage') && <RowMenu label="Wards and settings" items={[planned && { label: 'Add a ward', onSelect: () => setWard({}) }, { label: 'Ward settings', hint: 'How often, how late, double checks', onSelect: () => setSetup(true) }]} />}
      </PageHeader>
      {overview.error && <div className="mb-4"><LoadError error={overview.error} retry={() => void overview.refetch()} what="The newest state of the wards" /></div>}
      {wards.length > 0 && <div className={clsx('mb-5 grid grid-cols-2 gap-3 md:grid-cols-3', clinical ? 'xl:grid-cols-6' : 'lg:grid-cols-5')}>
        <Kpi label="Beds taken" value={`${o.totals.occupied} of ${o.totals.beds - o.totals.maintenance}`} />
        <Kpi label="Free beds" value={o.totals.available} /><Kpi label="To be cleaned" value={o.totals.cleaning} tone={o.totals.cleaning ? 'warn' : 'plain'} />
        {clinical ? <><Kpi label="Alerts not answered" value={waiting} tone={waiting ? 'alert' : 'plain'} /><Kpi label="Observations late" value={obsLate} tone={obsLate ? 'alert' : 'plain'} onClick={() => setView('due')} /><Kpi label="Doses late" value={doses} tone={doses ? 'alert' : 'plain'} onClick={() => setView('due')} /></>
          : <><Kpi label="Admitted today" value={o.today.admissions} /><Kpi label="Discharged today" value={o.today.discharges} /></>}
      </div>}
      <div className="mb-4"><Tabs value={view} onChange={setView} tabs={[{ key: 'board' as View, label: 'Bed board' }, ...(clinical ? [{ key: 'due' as View, label: 'What is due', count: due, alert: true }] : []), { key: 'in' as View, label: 'In hospital' }, { key: 'out' as View, label: 'Discharged' }]} /></div>
      {view === 'due' && <Round wards={wards} />}
      {view === 'in' && <Stays key="in" out={false} />}
      {view === 'out' && <Stays key="out" out />}
      {view === 'board' && (wards.length === 0 ? <div className="rounded-2xl bg-surface p-12 text-center text-sm"><BedDouble className="mx-auto mb-2 text-muted" /><p className="font-semibold">No wards yet</p><p className="mt-1 text-muted">{can('ipd:manage') ? 'Add a ward and its beds, then admit the first patient.' : 'Ask your administrator to add the wards and beds.'}</p>{can('ipd:manage') && planned && <Button className="mt-4" onClick={() => setWard({})}><Plus size={16} /> Add a ward</Button>}</div> : (
        <div className="space-y-6">
          <Watchlist wards={wards} />
          {wards.length > 1 && <div className="flex items-center gap-2"><Select className="!w-56" value={only} onChange={setOnly} ariaLabel="Ward" options={[{ value: 'ALL', label: 'All wards' }, ...wards.map((w) => ({ value: w.id, label: w.name }))]} /></div>}
          {wards.filter((w) => only === 'ALL' || w.id === only).map((w) => <WardBeds key={w.id} w={w} onAdmit={can('ipd:write') && planned ? (bed) => setAdmit({ bed }) : undefined} onEdit={can('ipd:manage') && planned ? () => setWard({ ward: w }) : undefined} />)}
        </div>))}
      {admit && <AdmitModal bedId={admit.bed?.id} wards={wards} onClose={() => setAdmit(null)} />}
      {ward && <WardModal ward={ward.ward} onClose={() => setWard(null)} />}
      {setup && <CareSettings onClose={() => setSetup(false)} />}
    </div>
  )
}
