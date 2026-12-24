import { Problem } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { drName } from '../lib/doctors'
import ButtonLink from './ButtonLink'
import Choice from './Choice'
import Select from './Select'
import { Empty, Load } from './States'
import { GstinInput, gstinReady } from './TaxFields'
import { Button, Field, inputCls, Modal } from './ui'

type Gst = 'UNREGISTERED' | 'REGISTERED' | 'COMPOSITION'
interface Profile { legalName: string; address: string; phone: string; gstin: string; gstStatus?: Gst; [k: string]: unknown }
interface Doc { id: string; name: string | null; hasProfile: boolean; specialty: string | null; qualification: string | null; registrationNo: string | null; feeInPersonPaise: number | null; feeTelePaise: number | null; slotMinutes: number; active?: boolean; schedules: unknown[] }
const DAYS = [1, 2, 3, 4, 5, 6, 0], DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))

/** The two short forms between a new account and its first patient. Everything asked here can be changed, and more can be added, under Settings. */
export default function SetupGuide({ at, onClose }: { at: 'details' | 'doctor'; onClose: () => void }) {
  const [step, setStep] = useState(at), nav = useNavigate(), qc = useQueryClient()
  const done = () => { for (const k of ['setup', 'profile', 'doctor-profiles', 'doctors', 'overview', 'calendar']) void qc.invalidateQueries({ queryKey: [k] }) }
  return (
    <Modal title={step === 'details' ? 'What is printed on your bills' : 'When patients are seen'} size="lg" onClose={onClose}>
      {step === 'details' ? <Details onSaved={() => { done(); setStep('doctor') }} /> : <Doctor onSaved={() => { done(); onClose(); nav('/checkin') }} />}
    </Modal>
  )
}

function Details({ onSaved }: { onSaved: () => void }) {
  const q = useQuery({ queryKey: ['profile'], queryFn: () => api<Profile>('/settings/profile') })
  return <Load q={q} what="Your details">{(p) => <DetailsForm saved={p} onSaved={onSaved} />}</Load>
}
function DetailsForm({ saved, onSaved }: { saved: Profile; onSaved: () => void }) {
  const { me } = useAuth(), own = me?.user.signInAs ?? ''
  const [f, setF] = useState({ legalName: saved.legalName, address: saved.address, phone: saved.phone || (/^\d{10}$/.test(own) ? own : ''), gst: (saved.gstin ? saved.gstStatus ?? 'REGISTERED' : saved.gstStatus ?? '') as Gst | '', gstin: saved.gstin }), [tried, setTried] = useState(false)
  const needs = f.gst === 'REGISTERED' || f.gst === 'COMPOSITION'
  const wrong = { legalName: f.legalName.trim().length < 2 ? 'Enter the name.' : null, address: f.address.trim().length < 5 ? 'Enter the address that patients come to.' : null, phone: f.phone.trim().length < 6 ? 'Enter the number that patients call.' : null, gst: !f.gst ? 'Choose one. If you are not sure, ask your accountant.' : null, gstin: needs && (f.gstin.length !== 15 || !gstinReady(f.gstin)) ? 'Enter the 15-character GSTIN.' : null }
  const save = useMutation({ mutationFn: () => api('/settings/profile', { method: 'PUT', body: JSON.stringify({ ...saved, legalName: f.legalName.trim(), address: f.address.trim(), phone: f.phone.trim(), gstStatus: f.gst, gstin: needs ? f.gstin : '', ...(needs ? { stateCode: f.gstin.slice(0, 2) } : {}) }) }), onSuccess: onSaved })
  const submit = (e: FormEvent) => { e.preventDefault(); setTried(true); if (Object.values(wrong).every((x) => !x)) save.mutate() }
  const err = (k: keyof typeof wrong) => (tried ? wrong[k] : null)
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <Field label="Name on bills" required error={err('legalName')}><input className={inputCls} value={f.legalName} maxLength={120} onChange={(e) => setF({ ...f, legalName: e.target.value })} /></Field>
      <Field label="Address" required error={err('address')}><textarea className={inputCls} rows={2} maxLength={300} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} autoFocus /></Field>
      <Field label="Phone" required error={err('phone')}><input className={`${inputCls} sm:!w-64`} inputMode="tel" maxLength={20} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
      <Field label="Are you registered for GST?" group required error={err('gst')} hint={f.gst === 'UNREGISTERED' ? 'Bills are plain receipts without GST.' : f.gst === 'COMPOSITION' ? 'Bills are bills of supply, with no GST added.' : f.gst === 'REGISTERED' ? 'The GST rate of each service is set in the price list.' : undefined}>
        <Choice label="GST registration" value={f.gst} onChange={(gst) => setF({ ...f, gst })} options={[{ value: 'UNREGISTERED', label: 'No' }, { value: 'REGISTERED', label: 'Yes' }, { value: 'COMPOSITION', label: 'Yes, composition' }]} />
      </Field>
      {needs && <Field label="GSTIN" required error={err('gstin')}><GstinInput value={f.gstin} onChange={(gstin) => setF({ ...f, gstin })} placeholder="15 characters" /></Field>}
      <Problem error={save.error} />
      <div className="flex justify-end"><Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save and go on'}</Button></div>
    </form>
  )
}

function Doctor({ onSaved }: { onSaved: () => void }) {
  const q = useQuery({ queryKey: ['doctor-profiles'], queryFn: () => api<Doc[]>('/doctor-profiles') }), { me } = useAuth()
  return (
    <Load q={q} what="The doctors">{(all) => {
      const doctors = [...all].sort((a, b) => Number(b.id === me?.user.id && me.user.roles.includes('DOCTOR')) - Number(a.id === me?.user.id && me.user.roles.includes('DOCTOR')) || Number(a.schedules.length > 0) - Number(b.schedules.length > 0))
      return doctors.length === 0 ? <Empty action={<ButtonLink to="/settings?tab=team">Add a doctor</ButtonLink>}>Nobody here has a doctor’s role yet. Add your doctors to the team first.</Empty> : <DoctorForm doctors={doctors} onSaved={onSaved} />
    }}</Load>
  )
}
function DoctorForm({ doctors, onSaved }: { doctors: Doc[]; onSaved: () => void }) {
  const { branchId, branch } = useAuth()
  const [id, setId] = useState(doctors[0]!.id), d = doctors.find((x) => x.id === id)!
  const [f, setF] = useState({ specialty: d.specialty ?? '', fee: d.feeInPersonPaise === null ? '' : String(d.feeInPersonPaise / 100), days: [1, 2, 3, 4, 5, 6], hours: [{ from: '10:00', to: '13:00' }] }), [tried, setTried] = useState(false)
  const wrong = { fee: f.fee === '' ? 'Enter the fee, or 0 when there is none.' : null, days: f.days.length === 0 ? 'Choose at least one day.' : null, hours: f.hours.some((h) => !h.from || !h.to || mins(h.to) <= mins(h.from)) ? 'Each end time must be after its start.' : f.hours.length > 1 && mins(f.hours[1]!.from) < mins(f.hours[0]!.to) ? 'The second session starts before the first one ends.' : null }
  const save = useMutation({
    mutationFn: async () => {
      await api(`/doctor-profiles/${id}`, { method: 'PUT', body: JSON.stringify({ displayName: d.name ?? 'Doctor', specialty: f.specialty.trim() || undefined, qualification: d.qualification ?? undefined, registrationNo: d.registrationNo ?? undefined, feeInPersonPaise: Math.round(Number(f.fee) * 100), feeTelePaise: d.feeTelePaise, slotMinutes: d.slotMinutes || 15, active: true }) })
      await api(`/doctor-profiles/${id}/schedule`, { method: 'PUT', body: JSON.stringify({ branchId, slots: f.days.flatMap((weekday) => f.hours.map((h) => ({ weekday, startMinute: mins(h.from), endMinute: mins(h.to) }))) }) })
    }, onSuccess: onSaved,
  })
  const submit = (e: FormEvent) => { e.preventDefault(); setTried(true); if (Object.values(wrong).every((x) => !x)) save.mutate() }
  const hour = (i: number, p: Partial<{ from: string; to: string }>) => setF({ ...f, hours: f.hours.map((h, j) => (j === i ? { ...h, ...p } : h)) })
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {doctors.length > 1 && <Field label="Doctor"><Select ariaLabel="Doctor" value={id} onChange={setId} options={doctors.map((x) => ({ value: x.id, label: drName(x.name) }))} /></Field>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={doctors.length > 1 ? 'Specialty (optional)' : `Specialty of ${drName(d.name)} (optional)`}><input className={inputCls} value={f.specialty} maxLength={80} onChange={(e) => setF({ ...f, specialty: e.target.value })} placeholder="General medicine" autoFocus /></Field>
        <Field label="Consultation fee (₹)" required error={tried ? wrong.fee : null}><input className={inputCls} inputMode="decimal" value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value.replace(/[^\d.]/g, '').slice(0, 7) })} /></Field>
      </div>
      <Field label={`Days${branch ? ` at ${branch.name}` : ''}`} group required error={tried ? wrong.days : null}>
        <div className="flex flex-wrap gap-1.5">{DAYS.map((x) => { const on = f.days.includes(x); return <button key={x} type="button" aria-pressed={on} aria-label={DAY[x]} onClick={() => setF({ ...f, days: on ? f.days.filter((y) => y !== x) : [...f.days, x] })} className={clsx('h-11 min-w-13 rounded-xl px-3 text-sm font-semibold outline-none ring-1 transition focus-visible:ring-4 focus-visible:ring-brand-200', on ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-muted ring-line hover:bg-surface')}>{DAY[x]!.slice(0, 3)}</button> })}</div>
      </Field>
      <Field label="Hours" group required error={tried ? wrong.hours : null} hint="Different hours on some days can be set later under Settings, Doctors.">
        <div className="space-y-2">{f.hours.map((h, i) => (
          <div key={i} className="flex items-center gap-2"><input type="time" aria-label={`Session ${i + 1} from`} className={`${inputCls} !w-36`} value={h.from} onChange={(e) => hour(i, { from: e.target.value })} /><span className="text-sm font-normal text-muted">to</span><input type="time" aria-label={`Session ${i + 1} to`} className={`${inputCls} !w-36`} value={h.to} onChange={(e) => hour(i, { to: e.target.value })} />
            {i > 0 && <button type="button" aria-label="Remove the second session" className="rounded-lg p-2.5 text-muted outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200" onClick={() => setF({ ...f, hours: f.hours.slice(0, 1) })}><X size={16} /></button>}</div>
        ))}{f.hours.length === 1 && <Button type="button" variant="quiet" size="sm" onClick={() => setF({ ...f, hours: [...f.hours, { from: '17:00', to: '20:00' }] })}><Plus size={14} /> Evening session</Button>}</div>
      </Field>
      <Problem error={save.error} />
      <div className="flex justify-end"><Button type="submit" disabled={save.isPending || !branchId || branchId === 'all'}>{save.isPending ? 'Saving…' : 'Save and open the front desk'}</Button></div>
    </form>
  )
}
