import { useQuery, useQueryClient } from '@tanstack/react-query'
import PayQr from './PayQr'
import clsx from 'clsx'
import { AlertTriangle, CheckCircle2, Clock, Printer, ReceiptText, UserCheck, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useAuth } from '../auth'
import { api, ApiError, printPdf } from '../lib/api'
import { fmtDate, fmtTime, rupees } from '../lib/format'
import { inWords, useMoney, type Tender } from '../lib/money'
import { useWork, VISIT_KEYS } from '../lib/today'
import type { AppointmentRow, Coverage, PatientRow } from '../lib/types'
import { suggestDoctor, type DeskDoctor } from '../lib/workspace'
import { Hold, MoneyNotice } from './Money'
import { describe } from './NewPatientModal'
import PatientFields, { birthOf, emptyPatient, patientProblems, type PatientForm } from './PatientFields'
import { useAct, useAsk } from '@hms/ui-web'
import { LoadError, Loading } from './States'
import { Avatar, Button, Field, inputCls, Modal } from './ui'

/** Who is standing at the desk. */
export type Arriving = { kind: 'new'; typed: string } | { kind: 'known'; patientId: string; appointmentId?: string }

interface Today { id: string; scheduledAt: string; tokenNo: number | null; status: 'SCHEDULED' | 'CHECKED_IN' | 'IN_PROGRESS'; channel: string; doctorId: string | null; doctor: string | null; bill?: { paidPaise: number; duePaise: number } | null }
interface Known { patient: PatientRow; today: Today[]; last: { doctorId: string; scheduledAt: string } | null; card: (Coverage & { planName: string }) | null; owedPaise: number | null; quote: { feePaise: number; listPaise: number; coveredBy: string | null } }
interface Arrived { appointment: AppointmentRow & { doctorId: string | null; branch: { name: string } }; registered: boolean; duePaise: number; paidPaise: number; method: Tender | null }
const ANY = 'any'

const WAYS: { method: Tender | null; key: string; label: string }[] = [{ method: 'CASH', key: 'F6', label: 'Cash' }, { method: 'UPI', key: 'F7', label: 'UPI' }, { method: 'CARD', key: 'F8', label: 'Card' }, { method: null, key: 'F9', label: 'Pay later' }]
const Key = ({ children }: { children: ReactNode }) => <kbd className="rounded-md bg-black/5 px-1.5 py-0.5 text-xs font-medium ring-1 ring-black/10" aria-hidden>{children}</kbd>

/** One choice out of a few that are all worth seeing: the arrow keys move, and what is chosen is said to a screen reader. */
function DoctorChoice({ doctors, anyFee, value, onChange, now }: { doctors: DeskDoctor[]; anyFee: number; value: string | undefined; onChange: (id: string) => void; now: string }) {
  const box = useRef<HTMLDivElement>(null)
  const minute = ((new Date(now).getTime() + 19_800_000) % 86_400_000) / 60_000
  const options = [...doctors.map((d) => ({ id: d.id, off: d.onLeave, name: d.name, sub: [d.specialty, d.room].filter(Boolean).join(', '), fee: d.feePaise,
    note: d.onLeave ? 'On leave today' : d.hasHours && !d.hours.some(([a, b]) => minute >= a - 30 && minute <= b) ? 'Outside their hours' : d.waiting ? `${d.waiting} waiting` : 'Nobody waiting' })),
  // With one doctor there is nobody else to be free.
  ...(doctors.length === 1 && !doctors[0]!.onLeave ? [] : [{ id: ANY, off: false, name: 'Any doctor', sub: 'Whoever is free', fee: anyFee, note: '' }])]
  const usable = options.filter((o) => !o.off)
  const onKey = (e: KeyboardEvent) => {
    const d = ['ArrowDown', 'ArrowRight'].includes(e.key) ? 1 : ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : 0
    if (!d) return
    e.preventDefault()
    const at = usable.findIndex((o) => o.id === value), next = usable[(at + d + usable.length) % usable.length]!
    onChange(next.id); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[aria-checked=true]')?.focus())
  }
  return (
    <div ref={box} role="radiogroup" aria-label="Doctor" aria-required onKeyDown={onKey} className={clsx('grid gap-2 sm:grid-cols-2', options.length > 2 && 'xl:grid-cols-3')}>
      {options.map((o, i) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} disabled={o.off} tabIndex={value === o.id || (!value && usable[0]?.id === o.id) ? 0 : -1} onClick={() => onChange(o.id)} data-doctor={i}
          className={clsx('flex items-start gap-3 rounded-xl border-2 px-3.5 py-2.5 text-left outline-none transition focus-visible:ring-4 focus-visible:ring-brand-200 disabled:cursor-not-allowed disabled:opacity-55', value === o.id ? 'border-brand-600 bg-brand-50' : 'border-line bg-white hover:border-brand-300')}>
          <span className={clsx('mt-1 grid size-4 shrink-0 place-items-center rounded-full border-2', value === o.id ? 'border-brand-600' : 'border-slate-300')}>{value === o.id && <span className="size-2 rounded-full bg-brand-600" />}</span>
          <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{o.name}</span><span className="block truncate text-xs text-muted">{o.sub || 'General'}</span>{o.note && <span className={clsx('mt-0.5 block text-xs font-medium', /leave|Outside/.test(o.note) ? 'text-amber-700' : 'text-muted')}>{o.note}</span>}</span>
          <span className="text-sm font-semibold tabular-nums">{rupees(o.fee)}</span>
        </button>
      ))}
    </div>
  )
}

/** While the form is filled in: people already here on this phone, or with this very name. Only a pointer; the server asks again, more carefully, before it makes a second record. */
function Namesakes({ f, onPick }: { f: PatientForm; onPick: (id: string) => void }) {
  const name = f.fullName.trim().replace(/\s+/g, ' '), typed = f.phone.length === 10 ? f.phone : name.length >= 4 ? name : '', [ask, setAsk] = useState('')
  useEffect(() => { const t = setTimeout(() => setAsk(typed), 400); return () => clearTimeout(t) }, [typed])
  const q = useQuery({ queryKey: ['patients', 'same', ask], queryFn: () => api<PatientRow[]>(`/patients?q=${encodeURIComponent(ask)}`), enabled: !!ask && ask === typed, staleTime: 10_000 })
  const same = ask === typed ? (q.data ?? []).filter((p) => p.phone === f.phone || p.fullName.toLowerCase() === name.toLowerCase()).slice(0, 3) : []
  if (!same.length) return null
  return (
    <div role="status" className="rounded-xl bg-amber-50 px-3.5 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
      <p className="font-semibold">{same.length === 1 ? 'Already registered?' : 'One of these?'}</p>
      <ul className="mt-1 space-y-1">{same.map((p) => <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="min-w-0 flex-1"><b>{p.fullName}</b>, {describe(p)}</span><Button type="button" size="sm" variant="ghost" onClick={() => onPick(p.id)}>Use this record</Button></li>)}</ul>
    </div>
  )
}

/**
 * Everything the desk does for one person, on one sheet: who they are, whom they see, and how they pay. The press that says how they pay does all of it at once:
 * registers someone new, books, checks in, bills and takes the fee. If any part cannot be done, none of it is.
 */
export default function Arrival({ who, onClose, onKnown, bare }: { who: Arriving; onClose: () => void; /** Drawn inside a dialog, which has its own frame and cross. */ bare?: boolean; /** The person turned out to be registered already. */ onKnown: (patientId: string, doctorId?: string | null, reason?: string) => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const work = useWork()
  const digits = who.kind === 'new' ? who.typed.replace(/\D/g, '') : ''
  const isPhone = who.kind === 'new' && /^[+\d\s-]{6,}$/.test(who.typed.trim())
  const [f, setF] = useState<PatientForm>({ ...emptyPatient, fullName: who.kind === 'new' && !isPhone ? who.typed.trim() : '', phone: isPhone ? digits.slice(-10) : '' })
  const [doctorId, setDoctor] = useState<string | undefined>()
  const [reason, setReason] = useState('')
  const [reference, setReference] = useState('')
  const [another, setAnother] = useState(false)
  const [tried, setTried] = useState(false), [early, setEarly] = useState(false)
  const [done, setDone] = useState<Arrived | null>(null)
  const next = useRef<HTMLButtonElement>(null), sheet = useRef<HTMLDivElement>(null)
  const print = useAct(), ask = useAsk()

  const patientId = who.kind === 'known' ? who.patientId : undefined
  const asked = doctorId && doctorId !== ANY ? doctorId : undefined
  const known = useQuery({ queryKey: ['desk-patient', patientId, asked], queryFn: () => api<Known>(`/desk/patient?patientId=${patientId}${asked ? `&doctorId=${asked}` : ''}`), enabled: !!patientId && !done, placeholderData: (d) => d, gcTime: 0 })
  const k = known.data, doctors = work.data?.doctors ?? []
  const visit = another ? undefined : k?.today.find((t) => t.id === (who.kind === 'known' ? who.appointmentId : undefined)) ?? k?.today.find((t) => t.status === 'SCHEDULED') ?? k?.today[0]
  const here = visit && visit.status !== 'SCHEDULED'
  // A visit that is booked keeps its doctor; otherwise the doctor they saw last is suggested, and shown to be changed.
  const suggested = visit ? visit.doctorId ?? ANY : suggestDoctor(doctors, { last: k?.last?.doctorId })
  const ready = who.kind === 'new' ? !!work.data : !!k && !!work.data
  const set = useRef(false)
  useEffect(() => { if (ready && !set.current) { set.current = true; if (suggested) setDoctor((d) => d ?? suggested) } }, [ready, suggested])
  useEffect(() => { if (visit) setDoctor(visit.doctorId ?? ANY) }, [visit?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Part of the fee may have been paid from the app when this visit was booked: only the rest is asked for.
  const billed = !here ? visit?.bill ?? null : null
  const fee = billed ? billed.duePaise : !doctorId ? undefined : k ? k.quote.feePaise : doctorId === ANY ? work.data?.anyDoctorFeePaise : doctors.find((d) => d.id === doctorId)?.feePaise
  const feeSettled = who.kind === 'new' || (!known.isPlaceholderData && !known.isFetching)
  const problem = who.kind === 'new' && Object.keys(patientProblems(f)).length > 0
  const send = useMoney<Arrived, { method: Tender | null; notDuplicate?: boolean }>({
    scope: 'arrival', label: `Check-in of ${who.kind === 'new' ? f.fullName.trim() || 'a new patient' : k?.patient.fullName ?? 'a patient'}`, path: '/desk/arrivals',
    body: (v) => ({
      ...(who.kind === 'new' ? { patient: { fullName: f.fullName.trim(), phone: f.phone || undefined, gender: f.gender || undefined, ...birthOf(f), notDuplicate: v.notDuplicate } } : visit && !here ? { appointmentId: visit.id } : { patientId, another: another || undefined }),
      ...(visit && !here ? {} : { doctorId: doctorId === ANY ? null : doctorId, reason: reason.trim() || undefined }),
      ...(v.method && fee ? { payment: { method: v.method, amountPaise: fee, reference: v.method !== 'CASH' ? reference.trim() || undefined : undefined } } : {}),
    }),
    onSuccess: (r) => { setDone(r); for (const q of [...VISIT_KEYS, 'patients', 'invoices', 'setup']) void qc.invalidateQueries({ queryKey: [q] }) },
  })
  const why = send.error instanceof ApiError ? send.error : null
  const similar = why?.code === 'POSSIBLE_DUPLICATE' ? (why.body!['patients'] as PatientRow[]) : null
  useEffect(() => { if (why?.code === 'FEE_CHANGED' || why?.code === 'HAS_VISIT') void qc.invalidateQueries({ queryKey: ['desk-patient'] }); if (why?.code === 'FEE_CHANGED') void work.refetch() }, [why]) // eslint-disable-line react-hooks/exhaustive-deps

  const onward = (to: string) => requestAnimationFrame(() => sheet.current?.querySelector<HTMLElement>(to)?.focus())
  const lastWay = useRef<Tender | null>(null)
  const go = useCallback((method: Tender | null, notDuplicate?: boolean) => {
    // A key pressed before the fee was on the screen takes no money: nobody has seen the amount yet.
    if (!ready || !feeSettled) return setEarly(true)
    setEarly(false); setTried(true)
    if (problem || !doctorId || (here && !another) || send.isPending) {
      if (problem) onward('[aria-invalid=true]'); else if (!doctorId) onward('[data-doctor][tabindex="0"]')
      return
    }
    lastWay.current = method
    send.send({ method, notDuplicate })
  }, [problem, doctorId, here, another, feeSettled, ready, send])
  // The ways to pay are in view from the start; until the doctor is chosen, pressing one says that the doctor is missing.
  const takes = can('billing:write'), pays = takes && (!!fee || !doctorId)
  useEffect(() => {
    if (done || similar) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      const way = WAYS.find((w) => w.key === e.key)
      if (!way || document.querySelectorAll('[role=dialog]').length > (bare ? 1 : 0)) return
      e.preventDefault()
      if (way.method === null || pays) go(way.method)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, done, similar, pays, bare])
  useEffect(() => { if (done) next.current?.focus() }, [done])
  // Somebody known: the sheet itself takes the focus, so that Escape and the keys work, and no way of paying is chosen by pressing Enter twice.
  useEffect(() => { if (ready && who.kind === 'known' && !sheet.current?.contains(document.activeElement)) sheet.current?.focus() }, [ready, who.kind])

  const frame = bare ? '' : 'rounded-2xl border border-line bg-white p-5 shadow-sm'
  if (done) {
    const a = done.appointment, d = doctors.find((x) => x.id === a.doctorId)
    return (
      <section aria-label="Checked in" className={frame}>
        <div role="status" className="flex flex-wrap items-center gap-5">
          <div className="rounded-2xl bg-brand-50 px-6 py-3 text-center ring-1 ring-brand-200"><p className="text-xs font-medium text-brand-800">Token</p><p className="text-5xl font-bold tabular-nums tracking-tight text-brand-800">{a.tokenNo}</p></div>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-lg font-semibold"><CheckCircle2 size={20} className="shrink-0 text-emerald-600" /><span className="truncate">{a.patient.fullName}</span></p>
            <p className="text-sm text-muted">{a.patient.patientNo}{done.registered ? ', registered now' : ''} · {d ? [d.name, d.room].filter(Boolean).join(', ') : a.doctor?.fullName ?? 'Any available doctor'}</p>
            <p className="mt-1 text-sm font-medium">{done.paidPaise > 0 ? `${rupees(done.paidPaise)} taken by ${inWords(done.method!)}` : done.duePaise > 0 ? <span className="text-amber-700">{rupees(done.duePaise)} still to be paid</span> : a.feeWaived ? 'Covered by the health card' : 'Nothing to pay'}</p>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button ref={next} onClick={onClose}>{bare ? 'Done' : 'Next patient'}</Button>
          <Button variant="ghost" disabled={print.busy} onClick={() => void print.run(() => printPdf(`/appointments/${a.id}/slip.pdf`))}><Printer size={16} /> Token slip</Button>
          {done.paidPaise > 0 && a.invoice && <Button variant="ghost" disabled={print.busy} onClick={() => void print.run(() => printPdf(`/invoices/${a.invoice!.id}/pdf?format=thermal`))}><ReceiptText size={16} /> Receipt</Button>}
        </div>
        {done.duePaise > 0 && a.invoice && can('billing:write') && <div className="mt-4 max-w-sm"><PayQr auto invoiceId={a.invoice.id} duePaise={done.duePaise} /></div>}
        {print.error && <p role="alert" className="mt-2 text-sm text-red-600">{print.error.message}</p>}
      </section>
    )
  }

  const typed = who.kind === 'new' && !!(f.fullName.trim() || f.phone || f.years || f.dateOfBirth || f.birthYear)
  const leave = async () => { if (!typed || (await ask({ title: 'Leave this patient?', body: 'What you typed has not been saved.', yes: 'Leave', danger: true })) !== null) onClose() }
  const head = (title: ReactNode, sub?: ReactNode, name?: string) => (
    <div className="mb-4 flex items-start gap-3">
      {name && <Avatar name={name} />}
      <div className="min-w-0 flex-1"><h2 className="truncate text-lg font-semibold">{title}</h2>{sub && <p className="text-sm text-muted">{sub}</p>}</div>
      {!bare && <button type="button" onClick={() => void leave()} aria-label="Close without checking in" className="rounded-lg p-1.5 text-muted outline-none hover:bg-surface hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200"><X size={18} /></button>}
    </div>
  )
  if (known.error && !k) return <section className={frame}>{head('This patient')}<LoadError error={known.error} retry={() => void known.refetch()} what="This patient" /></section>
  if (!ready) return <section className={frame}>{work.error ? <LoadError error={work.error} retry={() => void work.refetch()} what="The list of doctors" /> : <Loading />}</section>

  if (similar) return (
    <section aria-label="Possible duplicate" className={frame}>
      {head('Already registered?', 'Someone with a similar name is on record. One person should have one record, so that allergies and past visits are seen.')}
      <ul className="space-y-2">{similar.map((p, i) => (
        <li key={p.id} className="flex flex-wrap items-center gap-3 rounded-xl p-3 ring-1 ring-line"><Avatar name={p.fullName} className="size-9 text-xs" /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{p.fullName}</span><span className="block text-xs text-muted">{describe(p)}</span></span>
          <Button size="sm" autoFocus={i === 0} onClick={() => onKnown(p.id, doctorId === ANY ? null : doctorId, reason)}><UserCheck size={14} /> This is the same person</Button></li>
      ))}</ul>
      <div className="mt-4 flex flex-wrap justify-end gap-2"><Button variant="ghost" onClick={() => send.reset()}>Go back</Button><Button variant="ghost" onClick={() => go(lastWay.current, true)}>Someone else: register {f.fullName.trim()}</Button></div>
    </section>
  )

  const p = k?.patient
  return (
    <section ref={sheet} tabIndex={-1} aria-label="Check in" className={clsx(frame, 'outline-none')} onKeyDown={(e) => {
      if (e.key === 'Escape' && !bare) { e.preventDefault(); void leave() }
      // Enter goes on: from the fields to the doctors, from the doctors to how they pay.
      if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); if (problem) { setTried(true); onward('[aria-invalid=true]') } else onward(doctorId ? '[data-pay] button' : '[data-doctor][tabindex="0"]') }
      if (e.key === 'Enter' && (e.target as HTMLElement).matches('[data-doctor][aria-checked=true]')) { e.preventDefault(); onward('[data-pay] button') }
    }}>
      {p ? head(p.fullName, describe(p), p.fullName) : head('New patient', undefined)}
      {k && (k.owedPaise ?? 0) > 0 && <p className="mb-3 flex items-center gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900 ring-1 ring-amber-200"><AlertTriangle size={16} className="shrink-0" />{rupees(k.owedPaise!)} is still unpaid from earlier bills.</p>}
      {here && <div className="mb-4 rounded-xl bg-sky-50 px-3.5 py-3 text-sm text-sky-900 ring-1 ring-sky-200"><p className="font-semibold">Already here with token {visit.tokenNo}{visit.doctor ? `, for ${visit.doctor}` : ''}.</p><p>{visit.status === 'IN_PROGRESS' ? 'They are with the doctor now.' : 'They are waiting to be called.'}</p><div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="ghost" onClick={() => void print.run(() => printPdf(`/appointments/${visit.id}/slip.pdf`))}><Printer size={14} /> Print the slip again</Button><Button size="sm" variant="ghost" onClick={() => { setAnother(true); setDoctor(undefined) }}>They need another visit today</Button></div></div>}
      {!here && (
        <Hold m={send} className="space-y-5">
          {who.kind === 'new' && <div className="space-y-4"><PatientFields f={f} set={setF} autoFocus wide show={tried} /><Namesakes f={f} onPick={(id) => onKnown(id, doctorId === ANY ? null : doctorId, reason)} /></div>}
          {visit ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-surface px-4 py-3 text-sm ring-1 ring-line">
              <span className="flex items-center gap-2 font-semibold"><Clock size={16} className="text-brand-700" />{fmtTime(visit.scheduledAt)}, token {visit.tokenNo}</span><span>{visit.doctor ?? 'Any available doctor'}</span>
              <button type="button" className="ml-auto rounded text-sm font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200" onClick={() => { setAnother(true); setDoctor(undefined) }}>They came for something else</button>
            </div>
          ) : (
            <>
              <Field label="Doctor" group required error={tried && !doctorId ? 'Choose who sees the patient.' : null} hint={k?.last && doctorId === k.last.doctorId ? `Seen last on ${fmtDate(k.last.scheduledAt)}` : undefined}>
                <DoctorChoice doctors={doctors} anyFee={work.data!.anyDoctorFeePaise ?? 0} value={doctorId} onChange={setDoctor} now={work.data!.now} />
              </Field>
              <Field label="Reason for the visit (optional)"><input className={inputCls} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Fever, follow-up, dressing" /></Field>
            </>
          )}
          <div className={clsx('border-t border-line bg-white pt-3', !bare && 'sticky bottom-0 z-10 -mx-5 -mb-5 rounded-b-2xl px-5 pb-4')} data-pay>
            <div className="mb-2.5 flex flex-wrap items-end justify-between gap-3">
              <div><p className="text-xs text-muted">{billed ? `Left to pay. ${rupees(billed.paidPaise)} already paid online.` : 'Consultation fee'}</p><p className="text-2xl font-bold tabular-nums tracking-tight">{!doctorId ? <span className="text-base font-medium text-muted">Choose the doctor</span> : !feeSettled ? '…' : fee ? rupees(fee) : 'Nothing to pay'}</p>{k?.quote.coveredBy && doctorId && <p className="text-xs text-muted">{k.quote.coveredBy} covers {rupees(k.quote.listPaise)}</p>}</div>
              {pays && <label className="flex items-center gap-2 text-xs font-medium text-muted">UPI or card reference (optional)<input className={clsx(inputCls, '!w-44 !py-2')} value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} /></label>}
            </div>
            {pays ? (
              <div role="group" aria-label="How they pay" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {WAYS.map((w) => <Button key={w.label} variant={w.method ? 'primary' : 'ghost'} disabled={send.isPending} className="!py-3" aria-keyshortcuts={w.key} onClick={() => go(w.method)}><span>{w.method ? `Paid by ${inWords(w.method)}` : w.label}</span><Key>{w.key}</Key></Button>)}
              </div>
            ) : <Button disabled={send.isPending} className="w-full sm:w-auto" aria-keyshortcuts="F9" onClick={() => go(null)}>{doctorId && fee && !takes ? 'Check in, pay at the cash counter' : 'Check in'}<Key>F9</Key></Button>}
            <p className={clsx('mt-2 text-xs', early && !send.isPending ? 'font-semibold text-amber-700' : 'text-muted')} role="status">{send.isPending ? 'Saving…' : early ? 'That was a moment too early. Look at the fee and press again.' : pays ? 'Choosing how they pay checks the patient in and records the fee.' : ''}</p>
          </div>
        </Hold>
      )}
      {(!why || !['POSSIBLE_DUPLICATE'].includes(why.code ?? '')) && <div className="mt-3"><MoneyNotice m={send} /></div>}
      {print.error && <p role="alert" className="mt-2 text-sm text-red-600">{print.error.message}</p>}
    </section>
  )
}

/** The same sheet over another page, such as the calendar. */
export function ArrivalModal({ who, onClose }: { who: Arriving; onClose: () => void }) {
  const [now, setNow] = useState(who)
  return <Modal title="Check in" size="lg" onClose={onClose}><Arrival key={now.kind === 'known' ? now.patientId : 'new'} bare who={now} onClose={onClose} onKnown={(patientId) => setNow({ kind: 'known', patientId })} /></Modal>
}
