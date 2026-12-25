import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowRightLeft, CalendarPlus, Camera, Printer, Search, UserPlus, X, XCircle } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import Arrival, { type Arriving } from '../components/Arrival'
import { useAsk } from '../components/Ask'
import InvoiceModal from '../components/InvoiceModal'
import NewAppointmentModal from '../components/NewAppointmentModal'
import { describe } from '../components/NewPatientModal'
import MoveVisitModal from '../components/MoveVisitModal'
import { Empty, Load, LoadError, Pill, Tabs } from '../components/States'
import { Avatar, Button, inputCls, PageHeader, RowMenu, toast } from '../components/ui'
import { api, printPdf } from '../lib/api'
import { fmtDate, fmtTime, rupees } from '../lib/format'
import { dueOf } from '../lib/money'
import { useDebounced, usePaged } from '../lib/paged'
import { ScanCard, useScan, useScanner, type ScanOutcome } from '../lib/scan'
import { useNow, useWork, VISIT_KEYS } from '../lib/today'
import type { PatientRow } from '../lib/types'
import { waited, type DeskDoctor, type Visit } from '../lib/workspace'

/** Printed on a slip, a card or a label, as opposed to something a person would type to find somebody. */
const isCode = (q: string) => /^(A-[0-9a-f]{12}|[A-Z]{2,4}-HC-\w+|RX-|LAB-|[0-9A-F]{12}$)/i.test(q) || /\/verify\//.test(q)

/**
 * The front desk. The cursor waits in one box: a handheld scanner reads a slip, a wristband or a card into it and the patient is checked in without a press;
 * a name, a phone or a patient number finds somebody; and what finds nobody becomes a new patient. The rest of the visit is done on the sheet under it.
 */
export default function CheckIn({ part }: { /** One of several kinds of work on somebody's first page, which has a heading already. */ part?: boolean }) {
  const { can, canStart, branchId, hasFeature, isReadOnly } = useAuth()
  const qc = useQueryClient()
  const { openCamera } = useScan()
  const input = useRef<HTMLInputElement>(null)
  const [q, setQ] = useState(''), [dq, setDq] = useState(''), [active, setActive] = useState(0), [enter, setEnter] = useState(false)
  const [who, setWho] = useState<(Arriving & { key: number }) | null>(null)
  const [scanned, setScanned] = useState<{ r: ScanOutcome; code: string } | null>(null)
  const [booking, setBooking] = useState(false)
  const scans = hasFeature('scan') || isReadOnly('scan'), registers = can('patients:write')
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 150); return () => clearTimeout(t) }, [q])
  const found = useQuery({ queryKey: ['patients', 'desk', dq], queryFn: () => api<PatientRow[]>(`/patients?q=${encodeURIComponent(dq)}`), enabled: dq.length >= 2 && !isCode(dq), staleTime: 5_000 })
  const people = dq.length >= 2 ? (found.data ?? []).slice(0, 7) : []

  const back = useCallback(() => { setQ(''); setDq(''); setActive(0); setEnter(false); requestAnimationFrame(() => input.current?.focus()) }, [])
  // At once, so that what is typed right after the press already lands on the sheet.
  const open = useCallback((a: Arriving) => flushSync(() => { setScanned(null); setWho({ ...a, key: Date.now() }); setQ(''); setDq(''); setActive(0); setEnter(false) }), [])
  const finish = useCallback(() => { setWho(null); back() }, [back])

  const run = useMutation({
    mutationFn: (v: { code: string; extra?: object }) => api<ScanOutcome>('/scan', { method: 'POST', body: JSON.stringify({ code: v.code, ...v.extra }) }),
    onSuccess: (r, v) => {
      if (r.outcome === 'DONE') for (const k of VISIT_KEYS) void qc.invalidateQueries({ queryKey: [k] })
      // Nobody booked, or money to take: the sheet asks for the doctor and how they pay, which a scan cannot know.
      if (r.outcome === 'NEEDS_BOOKING' && r.patient) return open({ kind: 'known', patientId: r.patient.id })
      setWho(null); setScanned({ r, code: v.code }); back()
    },
  })
  const scan = useCallback((code: string, extra?: object) => { if (code.trim()) run.mutate({ code: code.trim(), extra }) }, [run])
  // Scans come here instead of the pop-up that other pages show.
  useScanner((c) => { scan(c); return true }, scans)
  useEffect(() => { input.current?.focus() }, [])

  const settled = q.trim() === dq && !found.isFetching
  const options = people.length + (registers && dq.length >= 2 && !isCode(dq) ? 1 : 0)
  const choose = useCallback((i: number) => { if (people[i]) open({ kind: 'known', patientId: people[i].id }); else if (registers) open({ kind: 'new', typed: dq }) }, [people, registers, dq, open])
  useEffect(() => { setActive(0) }, [dq])
  useEffect(() => { if (enter && settled) queueMicrotask(() => { setEnter(false); if (dq.length >= 2) choose(active) }) }, [enter, settled, dq, active, choose])
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(options - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)) }
    else if (e.key === 'Escape') back()
    else if (e.key === 'Enter') { e.preventDefault(); if (isCode(q.trim()) && scans) scan(q); else if (q.trim().length >= 2) setEnter(true) }
  }
  // F2 opens a blank form for a new patient from anywhere on the page.
  useEffect(() => {
    const f = (e: globalThis.KeyboardEvent) => { if (e.key === 'F2' && registers && !document.querySelector('[role=dialog]')) { e.preventDefault(); open({ kind: 'new', typed: '' }) } }
    window.addEventListener('keydown', f)
    return () => window.removeEventListener('keydown', f)
  }, [registers, open])

  const starts = canStart()
  const buttons = (
    <>
      <Button variant="ghost" onClick={() => setBooking(true)} disabled={!starts}><CalendarPlus size={16} /> Book for later</Button>
      {registers && <Button onClick={() => open({ kind: 'new', typed: '' })} disabled={!starts} aria-keyshortcuts="F2"><UserPlus size={16} /> New patient<kbd className="hidden rounded-md px-1.5 ring-1 ring-white/50 text-xs font-medium sm:block" aria-hidden>F2</kbd></Button>}
    </>
  )
  return (
    <div className="pb-6">
      {part ? <div className="mb-4 flex flex-wrap justify-end gap-2">{buttons}</div> : <PageHeader title="Front desk" sub="Check in who has arrived, register who is new, and take the fee.">{buttons}</PageHeader>}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(340px,400px)]">
        <div className="min-w-0 space-y-4">
          {!who && <div>
            <div className={clsx('flex items-center gap-3 rounded-2xl border-2 bg-white px-4 transition focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100', run.isPending ? 'border-brand-400' : 'border-line')}>
              <Search size={20} className="shrink-0 text-muted" aria-hidden />
              <input ref={input} data-scan="on" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} disabled={!branchId}
                placeholder={scans ? 'Scan a slip or card, or type a name or phone' : 'Type a name or phone number'} role="combobox" aria-expanded={options > 0} aria-controls="desk-found" aria-activedescendant={options > 0 ? `desk-${active}` : undefined}
                aria-label="Find a patient by name, phone or number, or scan a code" autoComplete="off" className="min-w-0 flex-1 bg-transparent py-4 text-lg outline-none placeholder:text-base placeholder:text-slate-500" />
              {q && <button type="button" onClick={back} aria-label="Clear" className="rounded-lg p-1.5 text-muted hover:text-ink"><X size={17} /></button>}
              {scans && <Button type="button" variant="ghost" size="sm" onClick={() => openCamera(true)}><Camera size={15} /><span className="hidden sm:inline">Camera</span></Button>}
            </div>
            {options > 0 && (
              <ul id="desk-found" role="listbox" aria-label="Patients found" className="mt-2 overflow-hidden rounded-2xl border border-line bg-white p-1.5 shadow-sm">
                {people.map((p, i) => (
                  <li key={p.id} id={`desk-${i}`} role="option" aria-selected={active === i} onMouseEnter={() => setActive(i)} onClick={() => choose(i)} className={clsx('flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5', active === i && 'bg-brand-50')}>
                    <Avatar name={p.fullName} className="size-9 text-xs" /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{p.fullName}</span><span className="block truncate text-xs text-muted">{describe(p)}</span></span>
                  </li>
                ))}
                {options > people.length && (
                  <li id={`desk-${people.length}`} role="option" aria-selected={active === people.length} onMouseEnter={() => setActive(people.length)} onClick={() => choose(people.length)} className={clsx('flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-sm', active === people.length && 'bg-brand-50')}>
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-700 text-white"><UserPlus size={16} /></span><span className="min-w-0"><span className="block font-semibold">{people.length ? 'None of these: register a new patient' : settled ? 'Nobody found: register a new patient' : 'Looking…'}</span><span className="block truncate text-xs text-muted">“{dq}” is carried over to the form</span></span>
                  </li>
                )}
              </ul>
            )}
            {found.error && dq.length >= 2 && <div className="mt-2"><LoadError error={found.error} retry={() => void found.refetch()} what="The search" /></div>}
          </div>}

          {run.error && <p role="alert" className="flex items-center gap-2 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200"><XCircle size={17} className="shrink-0" />{(run.error as Error).message}</p>}
          {who ? <Arrival key={who.key} who={who} onClose={finish} onKnown={(patientId) => open({ kind: 'known', patientId })} />
            : scanned ? <ScanResult s={scanned} onClose={() => { setScanned(null); back() }} onChoice={(id) => scan(scanned.code, scanned.r.kind === 'HEALTH_CARD' ? { patientId: id, action: 'checkin' } : { appointmentId: id })} />
              : options === 0 && <Doctors />}
        </div>
        <DeskLists onArrive={(v) => open({ kind: 'known', patientId: v.patient.id, appointmentId: v.id })} disabled={!starts} />
      </div>
      {booking && <NewAppointmentModal onClose={() => setBooking(false)} />}
    </div>
  )
}

function ScanResult({ s, onClose, onChoice }: { s: { r: ScanOutcome; code: string }; onClose: () => void; onChoice: (id: string) => void }) {
  const work = useWork(), { can } = useAuth()
  const [bill, setBill] = useState<string | null>(null)
  const inv = work.data?.visits?.visits.find((v) => v.id === s.r.appointmentId)?.invoice
  return (
    <div className="space-y-3">
      <ScanCard r={s.r} onChoice={onChoice} onClose={onClose} />
      {inv && dueOf(inv) > 0 && can('billing:write') && <Button onClick={() => setBill(inv.id)}>Take {rupees(dueOf(inv))}</Button>}
      {bill && <InvoiceModal invoiceId={bill} onClose={() => { setBill(null); onClose() }} />}
    </div>
  )
}

/** Who is seeing patients now and how long their line is, so the desk can answer "how long will it take?" without asking around. */
function Doctors() {
  const work = useWork(), now = useNow(work.data?.now)
  return (
    <Load q={work} what="Today’s doctors">{(w) => {
      const docs = w.doctors ?? [], visits = w.visits?.visits ?? []
      if (!docs.length) return <Empty>No doctor is set up yet. An administrator adds them under Settings, Doctors.</Empty>
      return (
        <section aria-label="Doctors today">
          <h2 className="mb-2 text-sm font-semibold">Doctors today</h2>
          <ul className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">{docs.map((d) => {
            const line = visits.filter((v) => v.doctorId === d.id && v.status === 'CHECKED_IN'), withNow = visits.filter((v) => v.doctorId === d.id && v.status === 'IN_PROGRESS').sort((a, b) => (b.calledAt ?? '').localeCompare(a.calledAt ?? ''))[0]
            const longest = line.map((v) => v.checkedInAt).filter((x): x is string => !!x).sort()[0]
            return (
              <li key={d.id} className="rounded-2xl border border-line bg-white p-4 shadow-sm">
                <p className="truncate text-sm font-semibold">{d.name}</p><p className="truncate text-xs text-muted">{[d.specialty, d.room].filter(Boolean).join(', ') || 'General'}</p>
                {d.onLeave ? <p className="mt-3 text-sm font-medium text-amber-700">On leave today</p> : (
                  <dl className="mt-3 grid grid-cols-2 gap-2 text-sm"><div><dt className="text-xs text-muted">Waiting</dt><dd className="text-xl font-bold tabular-nums">{line.length}</dd></div><div><dt className="text-xs text-muted">{withNow ? 'With token' : 'Now'}</dt><dd className={clsx('tabular-nums', withNow ? 'text-xl font-bold' : 'pt-1 text-muted')}>{withNow ? withNow.tokenNo : 'Free'}</dd></div></dl>
                )}
                {longest && <p className="mt-2 text-xs text-muted">Longest wait {waited(longest, now)}</p>}
              </li>
            )
          })}</ul>
        </section>
      )
    }}</Load>
  )
}

type List = 'expected' | 'waiting' | 'unpaid' | 'booked'
function DeskLists({ onArrive, disabled }: { onArrive: (v: Visit) => void; disabled: boolean }) {
  const { can } = useAuth(), ask = useAsk(), qc = useQueryClient()
  const work = useWork(), now = useNow(work.data?.now)
  const [tab, setTab] = useState<List>('expected'), [bill, setBill] = useState<string | null>(null), [moving, setMoving] = useState<Visit | null>(null)
  const refresh = () => { for (const k of VISIT_KEYS) void qc.invalidateQueries({ queryKey: [k] }) }
  // Everything booked from today on, which includes what patients booked and paid for in the app.
  const [find, setFind] = useState('')
  const booked = usePaged<Visit>(['appointments'], '/appointments/booked', { q: useDebounced(find) }, { size: 10, refetchInterval: 15_000 })
  const close = (v: Visit, status: 'CANCELLED' | 'NO_SHOW') => ask({
    title: status === 'NO_SHOW' ? `${v.patient.fullName} did not come?` : `Cancel the visit of ${v.patient.fullName}?`,
    body: status === 'NO_SHOW' ? 'The visit is closed and leaves the list. If they come later, check them in as a walk-in.' : 'An unpaid bill for it is cancelled as well, and a free visit goes back on the health card.', yes: status === 'NO_SHOW' ? 'Mark as not come' : 'Cancel the visit', danger: status === 'CANCELLED',
    run: async () => { const r = await api<{ refundDue?: boolean }>(`/appointments/${v.id}`, { method: 'PATCH', body: JSON.stringify({ status }) }); refresh(); if (r.refundDue && v.invoice) setBill(v.invoice.id); else toast(status === 'NO_SHOW' ? 'Marked as not come' : 'Visit cancelled') },
  })
  const slip = (v: Visit) => void printPdf(`/appointments/${v.id}/slip.pdf`).catch((e: Error) => toast(e.message, 'bad'))
  return (
    <aside className="min-w-0">
      <Load q={work} what="Today’s list">{(w) => {
        const all = (w.visits?.visits ?? []).filter((v) => v.channel === 'IN_PERSON'), expected = all.filter((v) => v.status === 'SCHEDULED'), waiting = all.filter((v) => v.status === 'CHECKED_IN'), unpaid = all.filter((v) => v.status !== 'SCHEDULED' && v.invoice && dueOf(v.invoice as never) > 0)
        const rows = tab === 'expected' ? expected : tab === 'waiting' ? waiting : unpaid
        return (
          <div className="rounded-2xl border border-line bg-white p-4 pt-2 shadow-sm">
            <Tabs value={tab} onChange={setTab} tabs={[{ key: 'expected', label: 'Expected', count: expected.length }, { key: 'booked', label: 'Booked', count: booked.total }, { key: 'waiting', label: 'Waiting', count: waiting.length }, ...(can('billing:read') ? [{ key: 'unpaid' as const, label: 'To pay', count: unpaid.length, alert: true }] : [])]} />
            {tab === 'booked' ? <Booked list={booked} find={find} setFind={setFind} doctors={w.doctors ?? []} onBill={setBill} /> : <>
            {rows.length === 0 && <Empty>{tab === 'expected' ? 'Nobody else is booked for today.' : tab === 'waiting' ? 'Nobody is waiting. People appear here once they are checked in.' : 'Every visit of today is paid. Laboratory and other bills are under Billing.'}</Empty>}
            <ul className="mt-2 max-h-[min(34rem,calc(100vh-17rem))] divide-y divide-line overflow-y-auto">{rows.map((v) => (
              <li key={v.id} className="flex items-center gap-3 py-2.5">
                <span className={clsx('grid size-9 shrink-0 place-items-center rounded-xl text-sm font-bold tabular-nums', v.status === 'SCHEDULED' ? 'bg-surface text-muted ring-1 ring-line' : v.status === 'CHECKED_IN' ? 'bg-amber-100 text-amber-800' : 'bg-brand-100 text-brand-800')} title="Token">{v.tokenNo ?? '-'}</span>
                <span className="min-w-0 flex-1"><Link to={`/patients/${v.patient.id}`} className="block truncate rounded text-sm font-semibold outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{v.patient.fullName}</Link>
                  <span className="block truncate text-xs text-muted">{tab === 'waiting' && v.checkedInAt ? `Waiting ${waited(v.checkedInAt, now)}` : fmtTime(v.scheduledAt)} · {(w.doctors ?? []).find((d) => d.id === v.doctorId)?.name ?? 'Any doctor'}</span></span>
                {tab === 'expected' && <Button size="sm" disabled={disabled} onClick={() => onArrive(v)} aria-label={`Check in ${v.patient.fullName}`}>Check in</Button>}
                {tab === 'unpaid' && <Button size="sm" onClick={() => setBill(v.invoice!.id)} aria-label={`Take ${rupees(dueOf(v.invoice as never))} from ${v.patient.fullName}`}>{rupees(dueOf(v.invoice as never))}</Button>}
                {tab === 'waiting' && v.invoice && dueOf(v.invoice as never) > 0 && <Pill className="bg-amber-100 text-amber-800">Not paid</Pill>}
                {tab !== 'unpaid' && <RowMenu label={`More for ${v.patient.fullName}`} items={[
                  { label: 'Print the token slip', icon: <Printer size={16} />, onSelect: () => slip(v) },
                  (v.status === 'SCHEDULED' || !v.doctorId) && { label: v.status === 'SCHEDULED' ? 'Change time or doctor' : 'Give to a doctor', icon: <ArrowRightLeft size={16} />, onSelect: () => setMoving(v) },
                  v.status === 'SCHEDULED' && { label: 'Did not come', icon: <X size={16} />, onSelect: () => void close(v, 'NO_SHOW') },
                  { label: 'Cancel the visit', icon: <XCircle size={16} />, danger: true, onSelect: () => void close(v, 'CANCELLED') },
                ]} />}
              </li>
            ))}</ul>
            </>}
            {!!w.visits?.more && <p className="border-t border-line pt-2 text-xs text-muted">{w.visits.more} more today. Find them by name above.</p>}
          </div>
        )
      }}</Load>
      {bill && <InvoiceModal invoiceId={bill} onClose={() => { setBill(null); refresh() }} />}
      {moving && <MoveVisitModal visit={moving} onClose={() => setMoving(null)} />}
    </aside>
  )
}

/** Visits booked for today and later: who has paid towards theirs, and a way to their bill and its payment code. */
function Booked({ list, find, setFind, doctors, onBill }: { list: ReturnType<typeof usePaged<Visit>>; find: string; setFind: (v: string) => void; doctors: DeskDoctor[]; onBill: (invoiceId: string) => void }) {
  const { can } = useAuth()
  return (
    <div className="mt-3 space-y-2">
      <input className={inputCls} value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name, phone or patient number" aria-label="Search booked visits" />
      {list.error && <LoadError error={list.error} retry={() => void list.refetch()} what="The booked visits" />}
      {list.rows?.length === 0 && <Empty>{find ? 'No booked visit matches.' : 'Nothing is booked from today on.'}</Empty>}
      <ul className="max-h-[min(30rem,calc(100vh-22rem))] divide-y divide-line overflow-y-auto">{list.rows?.map((v) => (
        <li key={v.id} className="flex items-center gap-3 py-2.5">
          <span className="min-w-0 flex-1"><Link to={`/patients/${v.patient.id}`} className="block truncate rounded text-sm font-semibold outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{v.patient.fullName}</Link>
            <span className="block truncate text-xs text-muted">{fmtDate(v.scheduledAt)}, {fmtTime(v.scheduledAt)}{v.channel === 'TELE' ? ', video' : ''} · {doctors.find((d) => d.id === v.doctorId)?.name ?? v.doctor?.fullName ?? 'Any doctor'}</span>
            {v.invoice && <span className="block text-xs font-medium">{v.invoice.paidPaise > 0 && <span className="text-brand-700">{rupees(v.invoice.paidPaise)} paid </span>}{dueOf(v.invoice) > 0 && <span className="text-amber-700">{rupees(dueOf(v.invoice))} due</span>}</span>}
          </span>
          {v.invoice && can('billing:read') && <Button size="sm" variant="ghost" onClick={() => onBill(v.invoice!.id)} aria-label={`Bill of ${v.patient.fullName}`}>{dueOf(v.invoice) > 0 ? 'Collect' : 'Bill'}</Button>}
        </li>
      ))}</ul>
      {list.pager}
    </div>
  )
}
