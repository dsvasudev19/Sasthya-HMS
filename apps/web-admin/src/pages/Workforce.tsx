import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { LogIn, LogOut } from 'lucide-react'
import { useState } from 'react'
import { useAsk } from '../components/Ask'
import { ConfirmModal } from '../components/States'
import { useAuth } from '../auth'
import { Kpi } from '../components/charts'
import Select from '../components/Select'
import TeamDirectory from '../components/TeamDirectory'
import { Button, Field, inputCls, Modal } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { useMoney } from '../lib/money'
import { Hold, MoneyNotice } from '../components/Money'
import Policies from './settings/Policies'
import Roles from './settings/Roles'

interface Roster {
  from: string
  days: number
  people: { id: string; name: string | null; roles: string[] }[]
  shifts: { id: string; identityId: string; date: string; startTime: string; endTime: string; kind: string }[]
  leave: { identityId: string; from: string; to: string; kind: string }[]
}

interface Att {
  date: string
  summary: Record<string, number>
  rows: {
    identityId: string
    name: string | null
    shift: string | null
    checkInAt: string | null
    checkOutAt: string | null
    state: string
    lateMinutes: number
  }[]
}

interface Leave {
  id: string
  name: string | null
  identityId: string
  fromDate: string
  toDate: string
  kind: string
  reason: string | null
  status: string
}

interface Stmt {
  period: string
  doctors: {
    doctorId: string
    doctor: string | null
    grossPaise: number
    sharePaise: number
    broughtPaise: number // what earlier months below zero take off
    payablePaise: number
    carryPaise: number
    lines: { source: string; bills: number; netPaise: number; percent: number; sharePaise: number }[]
    payout: { id: string; status: string; reference: string | null } | null
  }[]
}

interface Share {
  id: string
  doctorId: string
  doctor: string | null
  source: string
  percent: number
  effectiveFrom: string
}

const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)

const ST: Record<string, string> = {
  PRESENT: 'bg-brand-100 text-brand-700',
  LATE: 'bg-amber-100 text-amber-700',
  ABSENT: 'bg-red-100 text-red-600',
  EXPECTED: 'bg-slate-100 text-slate-600',
  LEAVE: 'bg-sky-100 text-sky-700',
  UNROSTERED: 'bg-violet-100 text-violet-700',
}

const t = (isoStr: string | null) =>
  isoStr ? new Date(isoStr).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '-'

function Punch() {
  const qc = useQueryClient()
  const { data } = useQuery({
    queryKey: ['att-me'],
    queryFn: () => api<{ checkedIn: boolean; checkInAt: string | null; checkOutAt: string | null }>('/attendance/me'),
  })

  const punch = useMutation({
    mutationFn: () => api('/attendance/punch', { method: 'POST', body: '{}' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['att-me'] })
      qc.invalidateQueries({ queryKey: ['att'] })
      qc.invalidateQueries({ queryKey: ['team-stats'] })
    },
  })

  if (!data) return null
  const done = !!data.checkOutAt

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-surface p-4 ring-1 ring-line">
      <div className="mr-auto text-sm">
        <p className="font-semibold text-ink">
          {done
            ? 'You have signed out of duty for today'
            : data.checkedIn
              ? `On duty since ${t(data.checkInAt)}`
              : 'You have not signed into duty today'}
        </p>
      </div>
      {!done && (
        <Button onClick={() => punch.mutate()} disabled={punch.isPending}>
          {data.checkedIn ? (
            <>
              <LogOut size={15} /> Sign out of duty
            </>
          ) : (
            <>
              <LogIn size={15} /> Start duty
            </>
          )}
        </Button>
      )}
    </div>
  )
}

function Today() {
  const { data } = useQuery({ queryKey: ['att'], queryFn: () => api<Att>('/attendance'), refetchInterval: 60_000 })
  if (!data) return null

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {(['PRESENT', 'LATE', 'ABSENT', 'EXPECTED', 'LEAVE'] as const).map((k) => (
          <Kpi
            key={k}
            label={k.toLowerCase()}
            value={data.summary[k] ?? 0}
            tone={k === 'ABSENT' && data.summary[k] ? 'alert' : k === 'LATE' && data.summary[k] ? 'warn' : 'plain'}
          />
        ))}
      </div>
      <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
        <table className="w-full min-w-[560px] text-left text-sm">
          <thead className="bg-surface text-xs font-semibold">
            <tr>
              {['Person', 'Shift', 'In', 'Out', 'Status'].map((h) => (
                <th key={h} className="px-4 py-3">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data.rows.map((r) => (
              <tr key={r.identityId}>
                <td className="px-4 py-3 font-semibold">{r.name}</td>
                <td className="px-4 py-3 text-muted">{r.shift ?? '-'}</td>
                <td className="px-4 py-3">
                  {t(r.checkInAt)}
                  {r.lateMinutes > 15 ? <span className="ml-1 text-xs text-amber-600">({r.lateMinutes} min late)</span> : ''}
                </td>
                <td className="px-4 py-3">{t(r.checkOutAt)}</td>
                <td className="px-4 py-3">
                  <span className={clsx('rounded-full px-2.5 py-1 text-xs font-bold', ST[r.state])}>
                    {r.state.toLowerCase()}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.rows.length === 0 && <p className="py-10 text-center text-sm text-muted">Nobody is rostered today.</p>}
      </div>
    </div>
  )
}

function RosterTab() {
  const { can } = useAuth()
  const qc = useQueryClient()
  const [from, setFrom] = useState(iso(new Date()))
  const [adding, setAdding] = useState<{ identityId: string; date: string } | null>(null)
  const { data } = useQuery({ queryKey: ['roster', from], queryFn: () => api<Roster>(`/roster?from=${from}&days=7`) })

  const del = useMutation({
    mutationFn: (id: string) => api(`/roster/shifts/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['roster'] }),
  })

  const [f, setF] = useState({ startTime: '09:00', endTime: '17:00', kind: 'DAY' })

  const add = useMutation({
    mutationFn: () => api('/roster/shifts', { method: 'POST', body: JSON.stringify({ ...adding, ...f }) }),
    onSuccess: () => {
      setAdding(null)
      qc.invalidateQueries({ queryKey: ['roster'] })
      qc.invalidateQueries({ queryKey: ['team-stats'] })
    },
  })

  if (!data) return null
  const days = Array.from({ length: 7 }, (_, i) => iso(new Date(new Date(`${from}T00:00:00`).getTime() + i * 86_400_000)))

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <input type="date" className={`${inputCls} !w-44`} value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="text-xs text-muted">
          Seven days from this date{can('roster:manage') ? '. Tap a cell to add a shift.' : '.'}
        </span>
      </div>

      <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
        <table className="w-full min-w-[860px] text-left text-xs">
          <thead className="bg-surface font-semibold">
            <tr>
              <th className="px-3 py-3">Person</th>
              {days.map((d) => (
                <th key={d} className="px-3 py-3">
                  {new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' })}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data.people.map((p) => (
              <tr key={p.id}>
                <td className="px-3 py-2.5 text-sm font-semibold">
                  {p.name}
                  <div className="text-xs font-normal capitalize text-muted">{p.roles.join(', ').toLowerCase()}</div>
                </td>
                {days.map((d) => {
                  const sh = data.shifts.filter((s) => s.identityId === p.id && s.date === d)
                  const lv = data.leave.some((l) => l.identityId === p.id && l.from <= d && l.to >= d)
                  return (
                    <td key={d} className={clsx('px-2 py-2 align-top', lv && 'bg-sky-50')}>
                      {lv && <span className="text-xs font-semibold text-sky-700">LEAVE</span>}
                      {sh.map((s) => (
                        <div key={s.id} className="mb-1 flex items-center justify-between gap-1 rounded-lg bg-brand-50 px-2 py-1 text-brand-800">
                          <span>{s.startTime}-{s.endTime}</span>
                          {can('roster:manage') && (
                            <button
                              aria-label="Remove shift"
                              onClick={() => del.mutate(s.id)}
                              className="text-brand-700/60 hover:text-red-600"
                            >
                              ×
                            </button>
                          )}
                        </div>
                      ))}
                      {can('roster:manage') && !lv && (
                        <button
                          className="w-full rounded-lg py-1 text-xs text-muted hover:bg-surface"
                          onClick={() => setAdding({ identityId: p.id, date: d })}
                        >
                          +
                        </button>
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {adding && (
        <Modal title="Add a shift" onClose={() => setAdding(null)}>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <Field label="From">
                <input type="time" className={inputCls} value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} />
              </Field>
              <Field label="To">
                <input type="time" className={inputCls} value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} />
              </Field>
            </div>
            <Field label="Shift Type">
              <Select
                value={f.kind}
                onChange={(kind) => setF({ ...f, kind })}
                options={[
                  { value: 'DAY', label: 'Day' },
                  { value: 'EVENING', label: 'Evening' },
                  { value: 'NIGHT', label: 'Night' },
                  { value: 'ON_CALL', label: 'On call' },
                ]}
              />
            </Field>
            {add.error && <p className="text-sm text-red-600">{(add.error as Error).message}</p>}
            <Button className="w-full" onClick={() => add.mutate()}>Add shift</Button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function LeaveTab() {
  const ask = useAsk()
  const { can } = useAuth()
  const qc = useQueryClient()
  const { data = [] } = useQuery({ queryKey: ['leave'], queryFn: () => api<Leave[]>('/leave') })
  const [f, setF] = useState({ fromDate: iso(new Date()), toDate: iso(new Date()), kind: 'CASUAL', reason: '' })

  const request = useMutation({
    mutationFn: () => api('/leave', { method: 'POST', body: JSON.stringify(f) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['leave'] })
      qc.invalidateQueries({ queryKey: ['team-stats'] })
    },
  })

  const decide = useMutation({
    mutationFn: (v: { id: string; approve: boolean }) =>
      api(`/leave/${v.id}/decide`, { method: 'POST', body: JSON.stringify({ approve: v.approve }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['leave'] })
      qc.invalidateQueries({ queryKey: ['team-stats'] })
    },
    onError: (e) => void ask({ title: 'That did not work', body: (e as Error).message, yes: 'All right' }),
  })

  return (
    <div className="grid gap-6 lg:grid-cols-[20rem_1fr]">
      <div className="space-y-3 rounded-2xl p-4 ring-1 ring-line">
        <h2 className="font-semibold">Ask for leave</h2>
        <div className="grid grid-cols-2 gap-2">
          <Field label="From">
            <input type="date" className={inputCls} value={f.fromDate} onChange={(e) => setF({ ...f, fromDate: e.target.value })} />
          </Field>
          <Field label="To">
            <input type="date" className={inputCls} value={f.toDate} onChange={(e) => setF({ ...f, toDate: e.target.value })} />
          </Field>
        </div>
        <Field label="Type">
          <Select
            value={f.kind}
            onChange={(kind) => setF({ ...f, kind })}
            options={[
              { value: 'CASUAL', label: 'Casual' },
              { value: 'SICK', label: 'Sick' },
              { value: 'EARNED', label: 'Earned' },
              { value: 'OTHER', label: 'Other' },
            ]}
          />
        </Field>
        <Field label="Reason">
          <input className={inputCls} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
        </Field>
        {request.error && <p className="text-sm text-red-600">{(request.error as Error).message}</p>}
        <Button className="w-full" onClick={() => request.mutate()} disabled={request.isPending}>
          Send Request
        </Button>
      </div>

      <ul className="space-y-2">
        {data.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-3 rounded-xl p-3 text-sm ring-1 ring-line">
            <div className="mr-auto">
              <p className="font-semibold">{l.name} · {l.kind.toLowerCase()}</p>
              <p className="text-xs text-muted">
                {fmtDate(l.fromDate)} to {fmtDate(l.toDate)}
                {l.reason ? ` · ${l.reason}` : ''}
              </p>
            </div>
            {l.status === 'PENDING' && can('roster:manage') ? (
              <>
                <Button onClick={() => decide.mutate({ id: l.id, approve: true })}>Approve</Button>
                <Button variant="ghost" onClick={() => decide.mutate({ id: l.id, approve: false })}>Decline</Button>
              </>
            ) : (
              <span
                className={clsx(
                  'rounded-full px-2.5 py-1 text-xs font-bold uppercase',
                  l.status === 'APPROVED'
                    ? 'bg-brand-100 text-brand-700'
                    : l.status === 'PENDING'
                      ? 'bg-amber-100 text-amber-700'
                      : 'bg-slate-200 text-slate-600',
                )}
              >
                {l.status.toLowerCase()}
              </span>
            )}
          </li>
        ))}
        {data.length === 0 && <p className="py-8 text-center text-sm text-muted">No leave requests.</p>}
      </ul>
    </div>
  )
}

/** The money leaves outside the app; this records that it did, with the bank's or cheque's reference. */
function PayDoctor({ p, onClose }: { p: { id: string; doctor: string; sharePaise: number }; onClose: () => void }) {
  const qc = useQueryClient()
  const [reference, setReference] = useState('')
  const pay = useMoney({ scope: `payout:${p.id}`, label: `Payout to ${p.doctor}`, path: `/payouts/${p.id}/pay`, body: () => ({ reference: reference.trim() }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['payouts'] }); onClose() } })
  return (
    <Modal title={`Mark ${p.doctor} as paid`} onClose={onClose}>
      <Hold m={pay} className="space-y-4">
        <Field label="Payment reference (UTR or cheque number)"><input className={inputCls} maxLength={80} autoFocus value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
        <Button className="w-full" disabled={!reference.trim()} onClick={() => pay.send()}>{pay.isPending ? 'Saving…' : 'Mark as paid'}</Button>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={pay} /></div>
    </Modal>
  )
}

function Payouts() {
  const { can } = useAuth()
  const qc = useQueryClient()
  const [period, setPeriod] = useState(iso(new Date()).slice(0, 7))
  const { data: s } = useQuery({ queryKey: ['payouts', period], queryFn: () => api<Stmt>(`/payouts/statement?period=${period}`) })
  const { data: shares = [] } = useQuery({ queryKey: ['shares'], queryFn: () => api<Share[]>('/payouts/shares') })
  const { data: doctors = [] } = useQuery({
    queryKey: ['doctors'],
    queryFn: () => api<{ id: string; name: string | null }[]>('/doctors'),
    enabled: can('payouts:manage'),
  })

  const [f, setF] = useState({ doctorId: '', source: 'CONSULTATION', percent: '30', effectiveFrom: iso(new Date()).slice(0, 8) + '01' })

  const save = useMutation({
    mutationFn: () => api('/payouts/shares', { method: 'PUT', body: JSON.stringify({ ...f, percent: Number(f.percent) }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['shares'] })
      qc.invalidateQueries({ queryKey: ['payouts'] })
    },
  })

  const approve = useMutation({
    mutationFn: (doctorId: string) => api('/payouts/approve', { method: 'POST', body: JSON.stringify({ period, doctorId }) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['payouts'] }),
  })
  const [paying, setPaying] = useState<{ id: string; doctor: string; sharePaise: number } | null>(null)
  const [approving, setApproving] = useState<{ doctorId: string; doctor: string; sharePaise: number } | null>(null)

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <input type="month" className={`${inputCls} !w-44`} value={period} onChange={(e) => setPeriod(e.target.value)} />
        <p className="text-xs text-muted">
          Share is calculated on actual collections received in the month (less refunds) according to the doctor's agreed rate.
        </p>
      </div>

      <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
        <table className="w-full min-w-[680px] text-left text-sm">
          <thead className="bg-surface text-xs font-semibold">
            <tr>
              {['Doctor', 'Collected for them', 'Share', 'Status', ''].map((h) => (
                <th key={h} className="px-4 py-3">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {s?.doctors.map((d) => (
              <tr key={d.doctorId}>
                <td className="px-4 py-3 font-semibold">
                  {d.doctor}
                  <div className="text-xs font-normal text-muted">
                    {d.lines.map((l) => `${l.source.toLowerCase()} ${l.percent}%`).join(' · ')}
                  </div>
                </td>
                <td className="px-4 py-3">{rupees(d.grossPaise)}</td>
                <td className="px-4 py-3 font-bold">{rupees(d.payablePaise)}{(d.broughtPaise < 0 || d.carryPaise < 0) && <div className="text-xs font-normal text-muted">{[`earned ${rupees(d.sharePaise)}`, d.broughtPaise < 0 && `${rupees(d.broughtPaise)} from an earlier month`, d.carryPaise < 0 && `${rupees(d.carryPaise)} goes on to the next month`].filter(Boolean).join(' · ')}</div>}</td>
                <td className="px-4 py-3 text-muted">
                  {d.payout ? (d.payout.status === 'CARRIED' ? 'nothing to pay' : d.payout.status.toLowerCase()) + (d.payout.reference ? ` · ${d.payout.reference}` : '') : 'not approved'}
                </td>
                <td className="px-4 py-3 text-right">
                  {can('payouts:manage') &&
                    (!d.payout ? (
                      <Button
                        variant="ghost"
                        onClick={() => setApproving({ doctorId: d.doctorId, doctor: d.doctor ?? 'this doctor', sharePaise: d.payablePaise })}
                      >
                        Approve
                      </Button>
                    ) : d.payout.status === 'APPROVED' ? (
                      <Button variant="ghost" onClick={() => setPaying({ id: d.payout!.id, doctor: d.doctor ?? 'this doctor', sharePaise: d.payablePaise })}>
                        Mark paid
                      </Button>
                    ) : null)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {s?.doctors.length === 0 && <p className="py-10 text-center text-sm text-muted">No earnings in this month.</p>}
      </div>
      {approving && <ConfirmModal title={`Approve the share of ${approving.doctor}?`} action="Approve" onConfirm={() => approve.mutateAsync(approving.doctorId)} onClose={() => setApproving(null)}><b className="text-ink">{rupees(approving.sharePaise)}</b> for this month. This is final for the month.</ConfirmModal>}
      {paying && <PayDoctor p={paying} onClose={() => setPaying(null)} />}

      {can('payouts:manage') && (
        <section className="space-y-3 rounded-2xl p-4 ring-1 ring-line">
          <h2 className="font-semibold">Set a doctor's revenue share</h2>
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="Doctor">
              <Select
                value={f.doctorId}
                onChange={(doctorId) => setF({ ...f, doctorId })}
                placeholder="Choose"
                options={doctors.map((d) => ({ value: d.id, label: d.name ?? 'Doctor' }))}
              />
            </Field>
            <Field label="On">
              <Select
                value={f.source}
                onChange={(source) => setF({ ...f, source })}
                options={[
                  { value: 'CONSULTATION', label: 'Consultations' },
                  { value: 'IPD', label: 'Inpatient stays' },
                ]}
              />
            </Field>
            <Field label="Share %">
              <input
                className={inputCls}
                inputMode="decimal"
                value={f.percent}
                onChange={(e) => setF({ ...f, percent: e.target.value.replace(/[^\d.]/g, '') })}
              />
            </Field>
            <Field label="Effective From">
              <input
                type="date"
                className={inputCls}
                value={f.effectiveFrom}
                onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })}
              />
            </Field>
          </div>
          {save.error && <p className="text-sm text-red-600">{(save.error as Error).message}</p>}
          <Button disabled={!f.doctorId || save.isPending} onClick={() => save.mutate()}>
            Save rate
          </Button>
          {shares.length > 0 && (
            <ul className="divide-y divide-line text-sm">
              {shares.map((x) => (
                <li key={x.id} className="flex justify-between py-2">
                  <span>{x.doctor} · {x.source.toLowerCase()}</span>
                  <span className="text-muted">{x.percent}% from {fmtDate(x.effectiveFrom)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}

export default function Workforce() {
  const { can } = useAuth()

  const { data: stats } = useQuery({
    queryKey: ['team-stats'],
    queryFn: () =>
      api<{
        totalStaff: number
        seatsLimit: number | null
        onDutyNow: number
        shiftsToday: number
        onLeaveToday: number
        byRole: Record<string, number>
      }>('/team/stats'),
    enabled: can('team:manage'),
  })

  const tabs = [
    ...(can('team:manage') ? [['staff', 'Staff & Access']] : []),
    ...(can('roles:manage') ? [['roles', 'Roles & Permissions']] : []),
    ...(can('policies:manage') ? [['policies', 'Access Policies']] : []),
    ['today', 'Duty & Attendance'],
    ['roster', 'Shift Roster'],
    ['leave', 'Leave Requests'],
    ...(can('payouts:read') ? [['payouts', 'Doctor Payouts']] : []),
  ] as [string, string][]

  const [tab, setTab] = useState(() => (can('team:manage') ? 'staff' : 'today'))

  return (
    <div className="space-y-5 pb-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Workforce & Staff</h1>
        <p className="text-sm text-muted">
          Manage staff accounts, granular roles and permissions, duty rosters, attendance, and doctor revenue shares.
        </p>
      </div>

      {stats && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl bg-surface p-4 ring-1 ring-line">
            <p className="text-xs font-medium text-muted">Total Staff</p>
            <p className="text-2xl font-bold text-ink">
              {stats.totalStaff}{' '}
              <span className="text-xs font-normal text-muted">
                {stats.seatsLimit === null ? 'no limit' : `of ${stats.seatsLimit.toLocaleString('en-IN')} allowed`}
              </span>
            </p>
          </div>
          <div className="rounded-2xl bg-emerald-50/70 p-4 ring-1 ring-emerald-200">
            <p className="text-xs font-medium text-emerald-800">On Duty Now</p>
            <p className="text-2xl font-bold text-emerald-900">{stats.onDutyNow}</p>
          </div>
          <div className="rounded-2xl bg-brand-50/70 p-4 ring-1 ring-brand-200">
            <p className="text-xs font-medium text-brand-800">Rostered Today</p>
            <p className="text-2xl font-bold text-brand-900">{stats.shiftsToday}</p>
          </div>
          <div className="rounded-2xl bg-amber-50/70 p-4 ring-1 ring-amber-200">
            <p className="text-xs font-medium text-amber-800">On Leave Today</p>
            <p className="text-2xl font-bold text-amber-900">{stats.onLeaveToday}</p>
          </div>
        </div>
      )}

      <Punch />

      <div className="flex flex-wrap gap-1 border-b border-line">
        {tabs.map(([k, l]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={clsx(
              '-mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition',
              tab === k
                ? 'border-brand-600 text-brand-700'
                : 'border-transparent text-muted hover:border-line hover:text-ink',
            )}
          >
            {l}
          </button>
        ))}
      </div>

      {tab === 'staff' && can('team:manage') && <TeamDirectory />}
      {tab === 'roles' && can('roles:manage') && <Roles />}
      {tab === 'policies' && can('policies:manage') && <Policies />}
      {tab === 'today' && (can('roster:read') ? <Today /> : <p className="text-sm text-muted">Your own duty status is above.</p>)}
      {tab === 'roster' && (can('roster:read') ? <RosterTab /> : <p className="text-sm text-muted">Ask a manager for the roster.</p>)}
      {tab === 'leave' && <LeaveTab />}
      {tab === 'payouts' && <Payouts />}
    </div>
  )
}
