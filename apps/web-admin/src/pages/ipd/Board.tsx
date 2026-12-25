import clsx from 'clsx'
import { AlertTriangle, BedDouble, HeartPulse, LogOut, Pill, Plus, Sparkles, Wrench } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Button, RowMenu } from '../../components/ui'
import { rupees } from '../../lib/format'
import { KINDS, risk, useBed, type Bed, type InBed, type Ward } from './wards'
import { NbmOnBed, useNbm } from '../modules/OnStay'
import { dayNo, dr, dueText, ScoreBox, unansweredFor, when } from './care'

/** The patients to look at first, whatever ward they are in. Nothing is drawn when nobody stands out. */
export function Watchlist({ wards }: { wards: Ward[] }) {
  const all = wards.flatMap((w) => w.beds.flatMap((b) => (b.admission?.care ? [{ w, b, a: b.admission, c: b.admission.care }] : [])))
  const top = all.filter((x) => x.c.alert || (x.c.latest?.score?.level ?? 0) >= 2).sort((x, y) => risk(y.c) - risk(x.c))
  if (!top.length) return null
  return (
    <section aria-label="See these patients first">
      <h2 className="mb-2 text-sm font-semibold">See these patients first</h2>
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{top.slice(0, 6).map(({ w, b, a, c }) => {
        const hot = c.alert && (c.alert.level === 4 || c.alert.overdue)
        return (
          <li key={a.id}><Link to={`/ipd/${a.id}?tab=observations`} className={clsx('flex h-full items-center gap-3.5 rounded-2xl p-3.5 text-sm outline-none ring-1 transition hover:shadow-md focus-visible:ring-4', hot ? 'bg-red-50 ring-red-300' : c.alert ? 'bg-amber-50 ring-amber-300' : 'bg-white ring-line')}>
            <ScoreBox score={c.latest?.score} size="lg" />
            <span className="min-w-0 flex-1"><span className="block truncate text-base font-semibold">{a.patientName}</span><span className="block truncate text-muted">{w.name}, {b.code} · {dr(a.doctorName)}</span>
              <span className={clsx('block font-medium', hot ? 'text-red-700' : c.alert ? 'text-amber-900' : 'text-muted')}>{c.alert ? unansweredFor(c.alert.since) : c.latest ? `Being looked after. Last set ${when(c.latest.at)}` : ''}</span></span>
          </Link></li>
        )
      })}</ul>
      {top.length > 6 && <p className="mt-2 text-xs text-muted">{top.length - 6} more with a raised score are marked on the board below.</p>}
    </section>
  )
}

const Line = ({ tone, icon, children }: { tone: 'late' | 'due' | 'calm'; icon: ReactNode; children: ReactNode }) => <span className={clsx('flex items-center gap-1.5 text-xs', tone === 'late' ? 'font-semibold text-red-700' : tone === 'due' ? 'font-medium text-amber-800' : 'text-muted')}>{icon}<span className="truncate">{children}</span></span>

function Patient({ b, a, nbm }: { b: Bed; a: InBed; nbm: ReturnType<ReturnType<typeof useNbm>> }) {
  const c = a.care, over = a.expectedDischargeOn && a.expectedDischargeOn.slice(0, 10) < new Date(Date.now() + 19_800_000).toISOString().slice(0, 10)
  return (
    <Link to={`/ipd/${a.id}`} className={clsx('flex min-h-36 flex-col gap-1 rounded-2xl bg-white p-3.5 text-sm outline-none ring-1 transition hover:shadow-md focus-visible:ring-4 focus-visible:ring-brand-200', c?.alert ? (c.alert.level === 4 || c.alert.overdue ? 'ring-2 ring-red-600' : 'ring-2 ring-amber-500') : 'ring-line')}>
      <span className="flex items-start gap-2"><span className="mr-auto text-xs font-semibold text-muted">{b.code}</span>{c && <ScoreBox score={c.latest?.score} size="sm" />}</span>
      <span className="-mt-1 truncate text-[15px] font-semibold">{a.patientName}</span>
      <span className="truncate text-xs text-muted">Day {dayNo(a.admittedAt)} · {dr(a.doctorName)}</span>
      <span className="mt-auto space-y-1 pt-1">
        <NbmOnBed row={nbm} />
        {a.allergies.length > 0 && <Line tone="late" icon={<AlertTriangle size={13} className="shrink-0" />}>Allergic: {a.allergies.join(', ')}</Line>}
        {c && c.due.state !== 'OK' && <Line tone={c.due.state === 'LATE' ? 'late' : 'due'} icon={<HeartPulse size={13} className="shrink-0" />}>{dueText(c.due)}</Line>}
        {c && c.dosesLate + c.dosesDue > 0 && <Line tone={c.dosesLate ? 'late' : 'due'} icon={<Pill size={13} className="shrink-0" />}>{c.dosesLate ? `${c.dosesLate} ${c.dosesLate === 1 ? 'dose' : 'doses'} late` : `${c.dosesDue} ${c.dosesDue === 1 ? 'dose' : 'doses'} due`}{c.dosesLate && c.dosesDue ? `, ${c.dosesDue} due` : ''}</Line>}
        {a.leaving ? <Line tone="calm" icon={<LogOut size={13} className="shrink-0" />}>Getting ready to leave</Line> : over ? <Line tone="due" icon={<LogOut size={13} className="shrink-0" />}>Past the expected discharge</Line> : c && c.due.state === 'OK' && !c.dosesDue && !c.dosesLate ? <Line tone="calm" icon={<HeartPulse size={13} className="shrink-0" />}>{dueText(c.due)}</Line> : null}
      </span>
    </Link>
  )
}

const EMPTY = { AVAILABLE: 'border-dashed border-line', CLEANING: 'border-amber-300 bg-amber-50', MAINTENANCE: 'border-line bg-surface', OCCUPIED: 'border-line bg-surface' } as const
function EmptyBed({ b, onAdmit }: { b: Bed; onAdmit?: () => void }) {
  const { can } = useAuth(), set = useBed(), move = can('ipd:write')
  return (
    <div className={clsx('flex min-h-36 flex-col rounded-2xl border p-3.5 text-sm', EMPTY[b.status])}>
      <span className="flex items-start"><span className="mr-auto text-xs font-semibold text-muted">{b.code}</span>
        {move && b.status !== 'OCCUPIED' && <span className="-mr-2 -mt-2"><RowMenu label={`Actions for bed ${b.code}`} items={[b.status !== 'AVAILABLE' && { label: 'Mark as free', onSelect: () => set.mutate({ bed: b, status: 'AVAILABLE' }) }, b.status !== 'CLEANING' && { label: 'Needs cleaning', onSelect: () => set.mutate({ bed: b, status: 'CLEANING' }) }, b.status !== 'MAINTENANCE' && { label: 'Take out of service', onSelect: () => set.mutate({ bed: b, status: 'MAINTENANCE' }) }]} /></span>}</span>
      <span className="my-auto flex items-center gap-2 text-muted">{b.status === 'CLEANING' ? <><Sparkles size={15} className="text-amber-800" /><span className="font-medium text-amber-900">To be cleaned</span></> : b.status === 'MAINTENANCE' ? <><Wrench size={15} /> Out of service</> : b.status === 'OCCUPIED' ? 'Taken' : <><BedDouble size={15} /> Free</>}</span>
      {b.status === 'AVAILABLE' && onAdmit && <Button size="sm" variant="quiet" className="-mb-1 -ml-2 self-start" onClick={onAdmit}><Plus size={14} /> Admit here</Button>}
      {(b.status === 'CLEANING' || b.status === 'MAINTENANCE') && move && <Button size="sm" variant="ghost" className="self-start" disabled={set.isPending} onClick={() => set.mutate({ bed: b, status: 'AVAILABLE' })}>{b.status === 'CLEANING' ? 'It is clean' : 'Back in service'}</Button>}
    </div>
  )
}

export function WardBeds({ w, onAdmit, onEdit }: { w: Ward; onAdmit?: (b: Bed) => void; onEdit?: () => void }) {
  const nbm = useNbm(), beds = w.beds.filter((b) => b.active), taken = beds.filter((b) => b.status === 'OCCUPIED').length, free = beds.filter((b) => b.status === 'AVAILABLE').length
  return (
    <section aria-label={w.name}>
      <div className="mb-2 flex flex-wrap items-center gap-x-3"><h2 className="font-semibold">{w.name}</h2><span className="text-sm text-muted">{taken} of {beds.length} taken, {free} free</span><span className="text-xs text-muted">{KINDS.find((k) => k[0] === w.kind)?.[1]}, {rupees(w.dailyRatePaise)} a day</span>{onEdit && <Button size="sm" variant="quiet" onClick={onEdit}>Edit ward</Button>}</div>
      {beds.length === 0 ? <p className="rounded-2xl bg-surface p-6 text-center text-sm text-muted">This ward has no beds yet.</p> : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] gap-3">{beds.map((b) => <li key={b.id}>{b.admission ? <Patient b={b} a={b.admission} nbm={nbm(b.admission.id)} /> : <EmptyBed b={b} onAdmit={onAdmit && (() => onAdmit(b))} />}</li>)}</ul>)}
    </section>
  )
}
