import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, HelpCircle, Plus, Siren } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import { Kpi } from '../../components/charts'
import { CareChargesModal } from '../../components/Charges'
import { AllergyLine } from '../../components/Safety'
import { Empty, Load, LoadError, Tabs } from '../../components/States'
import { Button, PageHeader, rowCls, RowMenu, SearchBox, Table, toast, Toolbar, type MenuItem } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, fmtTime } from '../../lib/format'
import { dr, post } from '../ipd/care'
import { OnTheWay } from '../modules/Ambulance'
import { ArrivalModal, IdentifyModal, TriageModal, useUnknown } from './Arrival'
import { cameHow, isOpen, LEVEL, LevelTile, readingsLine, refreshEr, STATUS, type Board, type OnBoard, type Visit } from './er'
import { AdmitFromEr, LeaveModal, StartModal, type Leaving } from './Leave'
import VisitPage from './VisitPage'

/** What this person may do for this patient now: the next step, a second one, and the rest behind the menu. */
export interface Doing { main?: { label: string; run: () => void }; second?: { label: string; run: () => void }; more: (MenuItem | false)[] }
type Open = { v: Visit; what: 'triage' | 'start' | 'identify' | 'charges' | 'admit' | Leaving } | null

const waited = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`)
function Card({ v, target, act }: { v: OnBoard; target: number; act: Doing }) {
  const waiting = v.status === 'WAITING'
  return (
    <li className={clsx('flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl p-4 ring-1', v.breached ? 'bg-red-50 ring-2 ring-red-600' : 'bg-white ring-line')}>
      <div className="flex flex-col items-center gap-1"><LevelTile level={v.triage} big /><span className="text-xs font-semibold text-muted">{v.triagedAt ? LEVEL[v.triage]!.name : 'Not triaged'}</span></div>
      <div className="min-w-0 flex-1 basis-72">
        <Link to={`/emergency?visit=${v.id}`} className="text-2xl font-semibold leading-tight outline-none hover:text-brand-700 hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{v.patientLabel}</Link>
        <p className="text-lg leading-snug">{v.complaint}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-sm">{v.patient ? <AllergyLine status={v.patient.allergyStatus} allergies={v.patient.allergies} /> : <p className="flex items-center gap-1.5 font-semibold text-amber-800"><AlertTriangle size={14} /> Not identified</p>}{v.vitals && <span className="font-medium tabular-nums">{readingsLine(v.vitals)}</span>}<span className="text-muted">{v.arrivalNo}, arrived {fmtTime(v.arrivedAt)}{cameHow(v.arrivalMode)}</span></div>
      </div>
      <div className="min-w-36 text-right">
        {waiting ? <><p className={clsx('text-3xl font-semibold tabular-nums leading-tight', v.breached ? 'text-red-700' : 'text-ink')}>{waited(v.waitMinutes)}</p><p className={clsx('text-sm', v.breached ? 'font-semibold text-red-700' : 'text-muted')}>{target === 0 ? 'See at once' : v.breached ? `Over the ${target} min limit` : `See within ${target} min`}</p></> : <><p className="text-lg font-semibold">{STATUS[v.status]}</p><p className="text-sm text-muted">{v.doctorName ? dr(v.doctorName) : 'No doctor chosen'}</p></>}
      </div>
      {(act.main || act.second || act.more.some(Boolean)) && <div className="flex w-full flex-wrap items-center gap-2 xl:w-80 xl:justify-end">{act.main && <Button onClick={act.main.run}>{act.main.label}</Button>}{act.second && <Button variant="ghost" onClick={act.second.run}>{act.second.label}</Button>}<RowMenu label={`More actions for ${v.patientLabel}`} items={act.more} /></div>}
    </li>
  )
}

function Earlier() {
  const nav = useNavigate(), [q, setQ] = useState(''), list = useQuery({ queryKey: ['er', 'earlier', q], queryFn: () => api<Visit[]>(`/er/visits?${new URLSearchParams({ limit: '100', ...(q.trim() ? { q: q.trim() } : {}) })}`), placeholderData: (d) => d })
  return (
    <>
      <Toolbar><SearchBox className="w-full sm:w-96" value={q} onChange={setQ} label="Search earlier visits" placeholder="Name or arrival number" /></Toolbar>
      {!list.data ? <Load q={list} what="Earlier visits" /> : <Table label="Earlier emergency visits" minWidth={760} head={['Patient', 'What was wrong', 'Level', 'Arrived', 'How it ended']} empty={!list.data.length && <Empty>{q ? 'Nobody matches this search.' : 'Nobody has left emergency yet.'}</Empty>}>{list.data.map((v) => <tr key={v.id} className={rowCls} onClick={() => nav(`/emergency?visit=${v.id}`)}><td><Link to={`/emergency?visit=${v.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold hover:text-brand-700 hover:underline">{v.patientLabel}</Link><span className="block text-xs text-muted">{v.arrivalNo}</span></td><td className="max-w-64 truncate" title={v.complaint}>{v.complaint}</td><td>{v.triage}, {LEVEL[v.triage]!.name.toLowerCase()}</td><td className="whitespace-nowrap">{fmtDate(v.arrivedAt)}, {fmtTime(v.arrivedAt)}</td><td>{STATUS[v.status]}</td></tr>)}</Table>}
      {list.data?.length === 100 && <p className="mt-2 text-xs text-muted">The latest 100 are shown. Search to find older visits.</p>}
    </>
  )
}

export default function Emergency() {
  const { can, hasFeature, branchId } = useAuth(), qc = useQueryClient(), ask = useAsk(), nav = useNavigate(), [params, setParams] = useSearchParams()
  const visit = params.get('visit'), view = params.get('view') === 'earlier' ? 'earlier' as const : 'now' as const
  const [arriving, setArriving] = useState(false), [open, setOpen] = useState<Open>(null), [key, setKey] = useState(() => crypto.randomUUID())
  const q = useQuery({ queryKey: ['er', 'board', branchId], queryFn: () => api<Board>('/er/board'), refetchInterval: 10_000, enabled: !visit }), unknown = useUnknown()
  const observe = useMutation({ mutationFn: (v: Visit) => post(`/er/visits/${v.id}/act`, { action: 'observe' }), onSuccess: (_r, v) => { refreshEr(qc); toast(`${v.patientLabel} is kept for observation`) }, onError: (e) => { refreshEr(qc); toast(e.message, 'bad') } })
  const w = can('er:write'), treats = can('er:treat'), decides = treats && can('clinical:write'), admits = w && can('ipd:write') && hasFeature('ipd')
  const gone = (v: Visit) => void ask({ title: `${v.patientLabel} left without being seen?`, body: 'The visit is closed. No bill is made.', yes: 'Yes, they left', run: () => post(`/er/visits/${v.id}/act`, { action: 'lwbs' }) }).then((x) => { if (x !== null) { refreshEr(qc); toast(`${v.patientLabel} left without being seen`) } })
  const doing = (v: Visit, onBoard = false): Doing => {
    if (!isOpen(v)) return { more: [can('billing:write') && { label: 'Charges', onSelect: () => setOpen({ v, what: 'charges' }) }] }
    const to = (what: NonNullable<Open>['what']) => () => setOpen({ v, what }), waiting = v.status === 'WAITING'
    return {
      main: waiting ? (treats ? (v.triagedAt ? { label: 'Start treatment', run: to('start') } : { label: 'Triage', run: to('triage') }) : undefined) : onBoard && treats ? { label: 'Treatment log', run: () => nav(`/emergency?visit=${v.id}`) } : decides ? { label: 'Send home', run: to('discharge') } : admits ? { label: 'Admit', run: to('admit') } : undefined,
      second: waiting ? (treats && !v.triagedAt ? { label: 'Start treatment', run: to('start') } : undefined) : onBoard && treats ? (decides ? { label: 'Send home', run: to('discharge') } : admits ? { label: 'Admit', run: to('admit') } : undefined) : decides && admits ? { label: 'Admit', run: to('admit') } : undefined,
      more: [
        !v.patientId && w && { label: 'Say who this is', onSelect: to('identify') }, treats && !!v.triagedAt && { label: 'Change how urgent', onSelect: to('triage') }, v.status === 'IN_TREATMENT' && treats && { label: 'Keep for observation', onSelect: () => observe.mutate(v) },
        waiting && admits && { label: 'Admit straight away', onSelect: to('admit') }, !waiting && onBoard && decides && admits && { label: 'Admit', onSelect: to('admit') }, !waiting && (treats || can('billing:write')) && { label: 'Charges', onSelect: to('charges') }, !waiting && decides && { label: 'Refer to another hospital', onSelect: to('refer') },
        waiting && treats && { label: 'Left without being seen', onSelect: () => gone(v) }, decides && { label: 'Record a death', danger: true, onSelect: to('death') },
      ],
    }
  }
  const close = () => setOpen(null), v = open?.v
  const dialogs = <>
    {arriving && <ArrivalModal onClose={() => setArriving(false)} />}
    {v && open.what === 'triage' && <TriageModal v={v} onClose={close} />}{v && open.what === 'start' && <StartModal v={v} onClose={close} />}{v && open.what === 'identify' && <IdentifyModal v={v} onClose={close} />}{v && open.what === 'admit' && <AdmitFromEr v={v} onClose={close} />}
    {v && open.what === 'charges' && <CareChargesModal base={`/er/visits/${v.id}`} title={v.patientLabel} first={['EMERGENCY', 'PROCEDURE']} onClose={close} />}
    {v && (open.what === 'discharge' || open.what === 'refer' || open.what === 'death') && <LeaveModal v={v} how={open.what} onClose={close} />}
  </>
  if (visit) return <><VisitPage key={visit} id={visit} doing={doing} />{dialogs}</>
  const b = q.data, waiting = b?.visits.filter((x) => x.status === 'WAITING') ?? [], inside = b?.visits.filter((x) => x.status !== 'WAITING') ?? []
  return (
    <div className="pb-6">
      <PageHeader title="Emergency" sub="Sickest first. The board renews itself every 10 seconds.">
        {w && <><Button variant="ghost" disabled={unknown.isPending} onClick={() => unknown.mutate(key, { onSuccess: () => setKey(crypto.randomUUID()) })}><HelpCircle size={16} /> {unknown.isPending ? 'Adding…' : 'Unknown patient'}</Button><Button onClick={() => setArriving(true)}><Plus size={16} /> New arrival</Button></>}
      </PageHeader>
      <OnTheWay />
      <div className="mb-4"><Tabs value={view} onChange={(k) => setParams(k === 'now' ? {} : { view: k })} tabs={[{ key: 'now', label: 'Here now', count: b?.visits.length }, { key: 'earlier', label: 'Earlier visits' }]} /></div>
      {view === 'earlier' ? <Earlier /> : !b ? <Load q={q} what="The emergency board" /> : (
        <div className="space-y-6">
          {q.error && <LoadError error={q.error} retry={() => void q.refetch()} what="The newest state of the board" />}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4"><Kpi label="Waiting for a doctor" value={b.stats.waiting} sub={b.stats.breaches ? `${b.stats.breaches} over the limit` : undefined} tone={b.stats.breaches ? 'alert' : 'plain'} /><Kpi label="Being treated or observed" value={b.stats.inTreatment + b.stats.observation} /><Kpi label="Arrived today" value={b.stats.arrivalsToday} sub={b.stats.lwbsToday ? `${b.stats.lwbsToday} left without being seen` : undefined} /><Kpi label="Usual wait for a doctor today" value={b.stats.medianDoorToDoctorMinutes !== null ? `${b.stats.medianDoorToDoctorMinutes} min` : '-'} /></div>
          {!b.visits.length && <div className="rounded-2xl bg-surface p-12 text-center text-sm"><Siren className="mx-auto mb-2 text-muted" /><p className="font-semibold">Nobody is in emergency</p><p className="mt-1 text-muted">New arrivals appear here, the sickest first.</p></div>}
          {waiting.length > 0 && <section aria-label="Waiting for a doctor"><h2 className="mb-2 font-semibold">Waiting for a doctor</h2><ul className="space-y-3">{waiting.map((x) => <Card key={x.id} v={x} target={b.targets[x.triage] ?? 0} act={doing(x, true)} />)}</ul></section>}
          {inside.length > 0 && <section aria-label="Being treated"><h2 className="mb-2 font-semibold">Being treated</h2><ul className="space-y-3">{inside.map((x) => <Card key={x.id} v={x} target={0} act={doing(x, true)} />)}</ul></section>}
        </div>
      )}
      {dialogs}
    </div>
  )
}
