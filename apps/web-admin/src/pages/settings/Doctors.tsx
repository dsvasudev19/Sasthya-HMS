import { istDate } from '@hms/contracts'
import { Empty, Load, MoneyInput, Notice, Pill, Problem, RowMenu, Table, toast, toPaise } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import Select from '../../components/Select'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { fieldError, restOf } from '../../lib/unsaved'

interface Sched { id: string; branchId: string; weekday: number; startMinute: number; endMinute: number }
interface Leave { id: string; fromDate: string; toDate: string; reason: string | null }
interface Doc { id: string; name: string | null; hasProfile: boolean; active: boolean; specialty: string | null; qualification: string | null; registrationNo: string | null; photoUrl: string | null; hprId: string | null; feeInPersonPaise: number | null; feeTelePaise: number | null; slotMinutes: number; schedules: Sched[]; leaves: Leave[] }
interface Branch { id: string; code: string; name: string }

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))

const clock = (m: number) => { const h = Math.floor(m / 60) % 24, x = m % 60; return `${h % 12 || 12}${x ? `:${String(x).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}` }
/** "Mon, Tue, Wed 9 am to 1 pm": the same hours on several days are said once. */
const hoursText = (list: Sched[]) => { const by = new Map<string, number[]>(); for (const x of [...list].sort((a, b) => a.startMinute - b.startMinute || a.weekday - b.weekday)) { const k = `${clock(x.startMinute)} to ${clock(x.endMinute)}`; by.set(k, [...(by.get(k) ?? []), x.weekday]) } return [...by].map(([k, d]) => `${d.map((n) => DAYS[n]).join(', ')} ${k}`) }

function ProfileModal({ d, onClose }: { d: Doc; onClose: () => void }) {
  const qc = useQueryClient(), { hasFeature } = useAuth(), abdm = hasFeature('abdm')
  const start = { displayName: d.name ?? '', specialty: d.specialty ?? '', qualification: d.qualification ?? '', registrationNo: d.registrationNo ?? '', photoUrl: d.photoUrl ?? '', hprId: d.hprId ?? '', inPerson: d.feeInPersonPaise === null ? '' : String(d.feeInPersonPaise / 100), tele: d.feeTelePaise === null ? '' : String(d.feeTelePaise / 100), slotMinutes: String(d.slotMinutes), active: d.hasProfile ? d.active : true }
  const [f, setF] = useState(start)
  const save = useMutation({
    mutationFn: () => api(`/doctor-profiles/${d.id}`, { method: 'PUT', body: JSON.stringify({
      displayName: f.displayName, specialty: f.specialty, qualification: f.qualification, registrationNo: f.registrationNo, photoUrl: f.photoUrl, ...(abdm ? { hprId: f.hprId.trim() || null } : {}),
      feeInPersonPaise: f.inPerson === '' ? null : toPaise(f.inPerson), feeTelePaise: f.tele === '' ? null : toPaise(f.tele), slotMinutes: Number(f.slotMinutes), active: f.active,
    }) }),
    onSuccess: () => { toast(`${f.displayName} saved`); void qc.invalidateQueries({ queryKey: ['doctor-profiles'] }); onClose() },
  })
  const e = (k: string) => fieldError(save.error, k)
  return (
    <Modal title={d.hasProfile ? `Profile of ${d.name}` : `Set up ${d.name}`} onClose={onClose} dirty={JSON.stringify(f) !== JSON.stringify(start)}>
      <form className="space-y-4" onSubmit={(ev: FormEvent) => { ev.preventDefault(); if (!save.isPending) save.mutate() }}>
        <Field label="Name shown to patients" required error={e('displayName')}><input className={inputCls} required minLength={2} maxLength={100} value={f.displayName} onChange={(x) => setF({ ...f, displayName: x.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Specialty" error={e('specialty')}><input className={inputCls} maxLength={80} value={f.specialty} onChange={(x) => setF({ ...f, specialty: x.target.value })} placeholder="General medicine" /></Field>
          <Field label="Qualification" error={e('qualification')}><input className={inputCls} maxLength={120} value={f.qualification} onChange={(x) => setF({ ...f, qualification: x.target.value })} placeholder="MBBS, MD" /></Field>
        </div>
        <Field label="Photo" error={e('photoUrl')} hint="A web address starting with https://. Patients see it when choosing a doctor."><input className={inputCls} type="url" maxLength={500} value={f.photoUrl} onChange={(x) => setF({ ...f, photoUrl: x.target.value })} placeholder="https://" /></Field>
        <Field label="Medical registration number" error={e('registrationNo')} hint="Printed on prescriptions with the signature"><input className={inputCls} maxLength={40} value={f.registrationNo} onChange={(x) => setF({ ...f, registrationNo: x.target.value })} /></Field>
        {abdm && <Field label="HPR ID, if they have one" error={e('hprId')} hint="The 14-digit number from the Healthcare Professionals Registry. ABDM names the doctor by it on shared records. It is saved as typed and not checked with the registry."><input className={inputCls} inputMode="numeric" maxLength={20} value={f.hprId} onChange={(x) => setF({ ...f, hprId: x.target.value })} placeholder="71-1234-5678-9012" /></Field>}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Fee for a visit (₹)" error={e('feeInPersonPaise')} hint="Empty means the hospital’s fee"><MoneyInput value={f.inPerson} onChange={(inPerson) => setF({ ...f, inPerson })} placeholder="Hospital’s fee" /></Field>
          <Field label="Fee for a video visit (₹)" error={e('feeTelePaise')} hint="Empty means the hospital’s fee"><MoneyInput value={f.tele} onChange={(tele) => setF({ ...f, tele })} placeholder="Hospital’s fee" /></Field>
          <Field label="Time for each patient" error={e('slotMinutes')}><Select value={f.slotMinutes} onChange={(slotMinutes) => setF({ ...f, slotMinutes })} ariaLabel="Time for each patient" options={[...new Set(['10', '15', '20', '30', '45', '60', f.slotMinutes])].sort((a, b) => Number(a) - Number(b)).map((v) => ({ value: v, label: `${v} minutes` }))} /></Field>
        </div>
        <label className="flex items-start gap-2.5 text-sm"><input type="checkbox" className="mt-1" checked={f.active} onChange={(x) => setF({ ...f, active: x.target.checked })} /><span><span className="font-medium">Takes appointments</span><span className="block text-xs text-muted">{f.active ? 'Patients and the desk can book this doctor.' : 'Nobody can book this doctor. Visits already booked stay, so call those patients or move them.'}</span></span></label>
        <Problem error={restOf(save.error, 'displayName', 'specialty', 'qualification', 'registrationNo', 'photoUrl', 'feeInPersonPaise', 'feeTelePaise', 'slotMinutes')} />
        <Button type="submit" className="w-full" disabled={save.isPending || f.displayName.trim().length < 2}>{save.isPending ? 'Saving…' : 'Save profile'}</Button>
      </form>
    </Modal>
  )
}

type Shift = { weekday: number; start: string; end: string }
function ScheduleModal({ d, branches, onClose }: { d: Doc; branches: Branch[]; onClose: () => void }) {
  const qc = useQueryClient(), ask = useAsk()
  const saved = (id: string): Shift[] => d.schedules.filter((s) => s.branchId === id).map((s) => ({ weekday: s.weekday, start: hhmm(s.startMinute), end: hhmm(s.endMinute) }))
  const [branchId, setBranchId] = useState(branches[0]?.id ?? '')
  const [rows, setRows] = useState<Shift[]>(() => saved(branches[0]?.id ?? ''))
  const dirty = JSON.stringify(rows) !== JSON.stringify(saved(branchId))
  const pick = async (id: string) => { if (id !== branchId && (!dirty || (await ask({ title: 'Change branch without saving?', body: 'The hours you changed for this branch will be lost.', yes: 'Change branch', danger: true })) !== null)) { setBranchId(id); setRows(saved(id)); save.reset() } }
  const save = useMutation({
    mutationFn: () => api(`/doctor-profiles/${d.id}/schedule`, { method: 'PUT', body: JSON.stringify({ branchId, slots: rows.map((r) => ({ weekday: r.weekday, startMinute: mins(r.start), endMinute: mins(r.end) })) }) }),
    onSuccess: () => { toast(`Hours of ${d.name} saved`); void qc.invalidateQueries({ queryKey: ['doctor-profiles'] }); onClose() },
  })
  const wrong = (r: Shift, i: number) => (!r.start || !r.end ? 'Give both times' : mins(r.end) <= mins(r.start) ? 'It has to end after it starts' : rows.some((x, j) => j !== i && x.weekday === r.weekday && x.start && x.end && mins(r.start) < mins(x.end) && mins(x.start) < mins(r.end)) ? 'This overlaps the other hours that day' : null)
  const change = (i: number, v: Partial<Shift>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...v } : x)))
  // The first set of hours, for the days that are still empty: most doctors keep the same hours all week.
  const first = rows[0]
  const copy = () => first && setRows([...rows, ...[1, 2, 3, 4, 5, 6].filter((wd) => !rows.some((r) => r.weekday === wd)).flatMap((weekday) => rows.filter((r) => r.weekday === first.weekday).map((r) => ({ ...r, weekday })))])
  return (
    <Modal title={`Weekly hours of ${d.name}`} size="lg" onClose={onClose} dirty={dirty}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!save.isPending && !rows.some(wrong)) save.mutate() }}>
        {branches.length > 1 && <Field label="Branch"><Select value={branchId} onChange={(v) => void pick(v)} ariaLabel="Branch" options={branches.map((b) => ({ value: b.id, label: b.name, hint: b.code }))} /></Field>}
        <div className="divide-y divide-line">
          {[1, 2, 3, 4, 5, 6, 0].map((wd) => {
            const mine = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.weekday === wd)
            return (
              <div key={wd} className="flex items-start gap-3 py-2">
                <span className="w-10 pt-2.5 text-sm font-semibold">{DAYS[wd]}</span>
                <div className="min-w-0 flex-1 space-y-1.5">
                  {mine.length === 0 && <p className="pt-2.5 text-sm text-muted">No hours</p>}
                  {mine.map(({ r, i }) => (
                    <div key={i}>
                      <div className="flex items-center gap-2">
                        <input type="time" aria-label={`${DAYS[wd]} from`} className={`${inputCls} !w-32 min-w-0`} value={r.start} onChange={(e) => change(i, { start: e.target.value })} />
                        <span className="text-sm text-muted">to</span>
                        <input type="time" aria-label={`${DAYS[wd]} to`} className={`${inputCls} !w-32 min-w-0`} value={r.end} onChange={(e) => change(i, { end: e.target.value })} />
                        <button type="button" className="grid size-10 shrink-0 place-items-center rounded-lg text-muted hover:bg-red-50 hover:text-red-600" aria-label={`Remove these hours on ${DAYS[wd]}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
                      </div>
                      {wrong(r, i) && <p role="alert" className="mt-1 text-xs text-red-600">{wrong(r, i)}</p>}
                    </div>
                  ))}
                </div>
                <Button type="button" size="sm" variant="ghost" aria-label={`Add hours on ${DAYS[wd]}`} onClick={() => setRows([...rows, { weekday: wd, start: mine.length ? '17:00' : first?.start ?? '09:00', end: mine.length ? '20:00' : first?.end ?? '13:00' }])}><Plus size={14} /> Add</Button>
              </div>
            )
          })}
        </div>
        {first && [1, 2, 3, 4, 5, 6].some((wd) => !rows.some((r) => r.weekday === wd)) && <Button type="button" size="sm" variant="ghost" onClick={copy}>Use the hours of {DAYS[first.weekday]} on the empty days, Monday to Saturday</Button>}
        <p className="text-xs text-muted">Patients can book only inside these hours. With no hours at all, the desk can book any time. Visits already booked stay where they are.</p>
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={save.isPending || !branchId || rows.some(wrong)}>{save.isPending ? 'Saving…' : 'Save hours'}</Button>
      </form>
    </Modal>
  )
}

function LeaveModal({ d, onClose }: { d: Doc; onClose: () => void }) {
  const qc = useQueryClient(), today = istDate()
  const [f, setF] = useState({ fromDate: today, toDate: today, reason: '' })
  const refresh = () => qc.invalidateQueries({ queryKey: ['doctor-profiles'] })
  const add = useMutation({ mutationFn: () => api<{ booked: number }>(`/doctor-profiles/${d.id}/leaves`, { method: 'POST', body: JSON.stringify({ ...f, reason: f.reason || undefined }) }), onSuccess: () => { toast('Leave saved'); setF({ fromDate: today, toDate: today, reason: '' }); void refresh() } })
  const del = useMutation({ mutationFn: (id: string) => api(`/doctor-leaves/${id}`, { method: 'DELETE' }), onSuccess: () => { toast('Leave removed'); void refresh() } })
  const e = (k: string) => fieldError(add.error, k)
  return (
    <Modal title={`Leave of ${d.name}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(ev: FormEvent) => { ev.preventDefault(); if (!add.isPending) add.mutate() }}>
        {d.leaves.length > 0 && <ul className="divide-y divide-line rounded-xl ring-1 ring-line">{d.leaves.map((l) => (
          <li key={l.id} className="flex items-center gap-3 px-4 py-2.5 text-sm"><span className="min-w-0 flex-1"><b>{fmtDate(l.fromDate)}{l.toDate !== l.fromDate && ` to ${fmtDate(l.toDate)}`}</b>{l.reason && <span className="block break-words text-xs text-muted">{l.reason}</span>}</span><Button type="button" size="sm" variant="ghost" disabled={del.isPending} aria-label={`Remove the leave from ${fmtDate(l.fromDate)}`} onClick={() => del.mutate(l.id)}>Remove</Button></li>
        ))}</ul>}
        <Problem error={del.error} />
        {add.data && add.data.booked > 0 && <Notice title={`${add.data.booked} ${add.data.booked === 1 ? 'patient is' : 'patients are'} already booked on those days`}>Leave only stops new bookings. Open Appointments, choose the day, and move or cancel {add.data.booked === 1 ? 'that visit' : 'those visits'}.</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First day" required error={e('fromDate')}><input type="date" className={inputCls} required value={f.fromDate} min={today} onChange={(x) => setF({ ...f, fromDate: x.target.value, toDate: x.target.value > f.toDate ? x.target.value : f.toDate })} /></Field>
          <Field label="Last day" required error={e('toDate')}><input type="date" className={inputCls} required value={f.toDate} min={f.fromDate} onChange={(x) => setF({ ...f, toDate: x.target.value })} /></Field>
        </div>
        <Field label="Reason, seen by staff only" error={e('reason')}><input className={inputCls} maxLength={200} value={f.reason} onChange={(x) => setF({ ...f, reason: x.target.value })} /></Field>
        <Problem error={restOf(add.error, 'fromDate', 'toDate', 'reason')} />
        <Button type="submit" className="w-full" disabled={add.isPending || !f.fromDate || !f.toDate}>{add.isPending ? 'Saving…' : 'Add this leave'}</Button>
      </form>
    </Modal>
  )
}

/** Doctors with their fees, weekly hours and leave: what decides which times patients can book. */
export default function Doctors() {
  const { me } = useAuth()
  const q = useQuery({ queryKey: ['doctor-profiles'], queryFn: () => api<Doc[]>('/doctor-profiles') })
  const [modal, setModal] = useState<{ kind: 'profile' | 'schedule' | 'leave'; id: string } | null>(null)
  const branches = me?.branches ?? [], open = q.data?.find((d) => d.id === modal?.id)
  const fee = (p: number | null) => (p === null ? 'Hospital’s fee' : p === 0 ? 'Free' : rupees(p))
  return (
    <div>
      <p className="mb-4 max-w-2xl text-sm text-muted">Everyone whose role can write consultations is listed here. To add a doctor, invite them under Staff.</p>
      <Load q={q} what="The doctors">{(list) => list.length === 0 ? <Empty>Nobody has a role that can see patients yet. Invite a doctor under Staff.</Empty> : (
        <Table label="Doctors" dense minWidth={680} head={['Doctor', 'Fee', 'Weekly hours', 'Leave', { label: '', sr: 'Actions' }]}>
          {list.map((d) => { const set = (kind: 'profile' | 'schedule' | 'leave') => setModal({ kind, id: d.id }), hours = hoursText(branches.length > 1 ? d.schedules.filter((s, i, a) => a.findIndex((x) => x.weekday === s.weekday && x.startMinute === s.startMinute && x.endMinute === s.endMinute) === i) : d.schedules), next = d.leaves[0]; return (
            <tr key={d.id} className="align-top">
              <td className="px-4 py-3"><button type="button" className="text-left font-semibold text-brand-700 hover:underline" onClick={() => set('profile')}>{d.name ?? 'No name'}</button><span className="block text-xs text-muted">{[d.specialty, d.qualification].filter(Boolean).join(' · ') || (d.hasProfile ? 'No specialty noted' : 'Not set up yet')}</span>{d.hasProfile && !d.active && <Pill className="mt-1 bg-surface text-muted ring-1 ring-line">Takes no appointments</Pill>}</td>
              {d.hasProfile ? <>
                <td className="px-4 py-3">{fee(d.feeInPersonPaise)}<span className="block text-xs text-muted">Video: {fee(d.feeTelePaise)}</span></td>
                <td className="px-4 py-3">{hours.length ? <>{hours.slice(0, 3).map((h) => <span key={h} className="block">{h}</span>)}{hours.length > 3 && <span className="block text-xs text-muted">and {hours.length - 3} more</span>}<span className="block text-xs text-muted">{d.slotMinutes} minutes for each patient</span></> : <span className="text-amber-700">No hours yet, so only the desk can book</span>}</td>
                <td className="px-4 py-3">{next ? <>{fmtDate(next.fromDate)}{next.toDate !== next.fromDate && ` to ${fmtDate(next.toDate)}`}{d.leaves.length > 1 && <span className="block text-xs text-muted">and {d.leaves.length - 1} more</span>}</> : <span className="text-muted">None</span>}</td>
                <td className="px-3 py-2 text-right"><RowMenu label={`Actions for ${d.name ?? 'this doctor'}`} items={[{ label: 'Change profile and fees', onSelect: () => set('profile') }, { label: 'Change weekly hours', onSelect: () => set('schedule') }, { label: 'Leave', onSelect: () => set('leave') }]} /></td>
              </> : <><td colSpan={3} className="px-4 py-3 text-muted">Fees and hours can be given once the profile is set up.</td><td className="px-3 py-2 text-right"><Button size="sm" variant="ghost" onClick={() => set('profile')}>Set up</Button></td></>}
            </tr>
          ) })}
        </Table>
      )}</Load>
      {open && modal?.kind === 'profile' && <ProfileModal d={open} onClose={() => setModal(null)} />}
      {open && modal?.kind === 'schedule' && <ScheduleModal d={open} branches={branches} onClose={() => setModal(null)} />}
      {open && modal?.kind === 'leave' && <LeaveModal d={open} onClose={() => setModal(null)} />}
    </div>
  )
}
