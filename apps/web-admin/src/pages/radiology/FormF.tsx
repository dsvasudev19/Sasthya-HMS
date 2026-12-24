import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, Printer, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { FORM_F_DOCTOR, FORM_F_INDICATIONS, FORM_F_WOMAN, PCPNDT_NOTICE } from '@hms/contracts'
import { Choice } from '../../components/ScanOrder'
import Select from '../../components/Select'
import { Problem } from '../../components/States'
import { Button, Field, inputCls } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { ageOf } from '../../lib/format'
import { refreshScans, type ScanDetail } from '../../lib/imaging'
import { when } from '../../lib/lab'

interface Data { ageYears?: number; children?: { sex: 'FEMALE' | 'MALE'; ageYears: number }[]; relativeName?: string; address?: string; contact?: string; selfReferral?: boolean; referredBy?: string; lmp?: string; weeks?: number; indications?: number[]; indicationNote?: string; womanDeclared?: { how: 'SIGNATURE' | 'THUMB'; witness?: string }; resultConveyedTo?: string; resultConveyedOn?: string; mtpIndication?: string }

/** The particulars of Form F for an ultrasound of a pregnancy. Nothing on it, or anywhere else, asks for the sex of the foetus. */
export default function FormF({ o }: { o: ScanDetail }) {
  const qc = useQueryClient(), saved = o.formF, d = (saved?.data ?? {}) as Data
  const [editing, setEditing] = useState(!saved)
  const [f, setF] = useState({ age: String(d.ageYears ?? ageOf(o.patient.dateOfBirth) ?? ''), relative: d.relativeName ?? '', address: d.address ?? '', contact: d.contact ?? o.patient.phone ?? '', self: d.selfReferral ?? false, referredBy: d.referredBy ?? o.referredBy ?? '', lmp: d.lmp ?? '', weeks: String(d.weeks ?? ''), note: d.indicationNote ?? '', signed: (d.womanDeclared?.how ?? 'NOT_YET') as 'NOT_YET' | 'SIGNATURE' | 'THUMB', witness: d.womanDeclared?.witness ?? '', toldTo: d.resultConveyedTo ?? '', toldOn: d.resultConveyedOn ?? '', mtp: d.mtpIndication ?? '', reason: '' })
  const [children, setChildren] = useState(d.children ?? []), [why, setWhy] = useState<number[]>(d.indications ?? []), [regNo, setRegNo] = useState('')
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const save = useMutation({
    mutationFn: () => api(`/radiology/orders/${o.id}/form-f`, { method: 'PUT', body: JSON.stringify({ ageYears: Number(f.age), children, relativeName: f.relative, address: f.address, contact: f.contact || undefined, selfReferral: f.self, referredBy: f.self ? undefined : f.referredBy, lmp: f.lmp || undefined, weeks: f.weeks ? Number(f.weeks) : undefined, indications: why, indicationNote: f.note || undefined, womanDeclared: f.signed === 'NOT_YET' ? undefined : { how: f.signed, witness: f.witness || undefined }, resultConveyedTo: f.toldTo || undefined, resultConveyedOn: f.toldOn || undefined, mtpIndication: f.mtp || undefined, reason: f.reason || undefined }) }),
    onSuccess: () => { setEditing(false); setF({ ...f, reason: '' }); refreshScans(qc) },
  })
  const sign = useMutation({ mutationFn: () => api(`/radiology/orders/${o.id}/form-f/declare`, { method: 'POST', body: JSON.stringify({ registrationNo: regNo }) }), onSuccess: () => refreshScans(qc) })
  const print = useMutation({ mutationFn: () => openFile(`/radiology/orders/${o.id}/form-f.pdf`) })
  const mayFill = (o.may.perform || (o.may.schedule && !o.performedAt)) && o.status !== 'CANCELLED'
  if (!o.registration) return <p role="alert" className="rounded-2xl bg-red-50 p-4 text-sm text-red-800 ring-1 ring-red-200">This branch's registration under the PC-PNDT Act is not entered, so this scan cannot be booked or done here. Add it under Radiology, Rooms and settings.</p>
  if (!editing && saved) return (
    <section className="space-y-3 rounded-2xl p-4 text-sm ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-2"><h3 className="mr-auto font-semibold">Form F <span className="font-normal text-muted">version {saved.revision}, {when(saved.savedAt)}{saved.savedByName ? ` by ${saved.savedByName}` : ''}</span></h3>
        {(o.may.findings || o.may.schedule) && <Button variant="ghost" className="!py-2" disabled={print.isPending} onClick={() => print.mutate()}><Printer size={15} /> Print for signing</Button>}{mayFill && <Button variant="ghost" className="!py-2" onClick={() => setEditing(true)}>Change</Button>}</div>
      <p>Registration {saved.centreRegNo} · {d.ageYears} years · {d.weeks ? `${d.weeks} weeks` : `last period ${d.lmp}`} · {d.selfReferral ? 'came by herself' : `referred by ${d.referredBy}`}</p>
      <ul className="list-disc pl-5 text-muted">{(d.indications ?? []).map((n) => <li key={n}>({n}) {FORM_F_INDICATIONS[n - 1]}</li>)}</ul>
      <p className={saved.declaredAt ? 'text-brand-700' : 'font-semibold text-red-700'}>{saved.declaredAt ? `She signed her declaration, ${when(saved.declaredAt)}.` : 'She has not signed her declaration yet. The scan cannot be done before that.'}</p>
      {saved.doctorDeclaredAt ? <p className="text-brand-700">{saved.doctorDeclaredByName} signed the doctor's declaration, {when(saved.doctorDeclaredAt)}.</p> : !o.performedAt ? <p className="text-muted">The doctor signs after the scan.</p> : (o.may.report || o.may.verify) ? (
        <form onSubmit={(e) => { e.preventDefault(); sign.mutate() }} className="space-y-3 rounded-xl bg-surface p-3"><p>“{FORM_F_DOCTOR}.”</p><Field label="Your medical registration number"><input className={inputCls} value={regNo} onChange={(e) => setRegNo(e.target.value)} maxLength={40} /></Field><Problem error={sign.error} /><Button type="submit" disabled={regNo.trim().length < 3 || sign.isPending}>I did this scan and declare this</Button></form>
      ) : <p className="font-semibold text-amber-800">The doctor who did the scan still has to sign the declaration.</p>}
      <Problem error={print.error} /><p className="text-xs text-muted">{PCPNDT_NOTICE} Sending the monthly report to the Appropriate Authority is the hospital's own step.</p>
    </section>
  )
  if (!mayFill) return <p className="rounded-2xl bg-surface p-4 text-sm text-muted">{o.performedAt && !o.may.findings ? 'The scan is done. Form F is with the imaging department now.' : 'Form F has not been filled in yet.'}</p>
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-4 rounded-2xl p-4 text-sm ring-1 ring-line">
      <div><h3 className="font-semibold">Form F, {o.patient.fullName}</h3><p className="text-xs text-muted">Registration {o.registration.regNo}, valid until {o.registration.validUntil}. For scans without an invasive procedure: use the paper form for amniocentesis and similar.</p></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Age (years)"><input className={inputCls} inputMode="numeric" value={f.age} onChange={set('age')} /></Field><Field label="Husband's, wife's, father's or mother's name"><input className={inputCls} value={f.relative} onChange={set('relative')} maxLength={120} /></Field>
        <Field label="Full postal address"><textarea className={inputCls} rows={2} value={f.address} onChange={set('address')} maxLength={400} /></Field><Field label="Phone or email"><input className={inputCls} value={f.contact} onChange={set('contact')} maxLength={60} /></Field>
        <Field label="First day of the last period"><input type="date" className={inputCls} value={f.lmp} onChange={set('lmp')} /></Field><Field label="or weeks of pregnancy"><input className={inputCls} inputMode="decimal" value={f.weeks} onChange={set('weeks')} /></Field>
      </div>
      <div><p className="mb-1.5 font-medium">Living children</p>
        <div className="space-y-2">{children.map((c, i) => <div key={i} className="flex items-center gap-2"><div className="w-32"><Select ariaLabel={`Child ${i + 1}`} value={c.sex} onChange={(sex) => setChildren(children.map((x, j) => (j === i ? { ...x, sex } : x)))} options={[{ value: 'FEMALE', label: 'Girl' }, { value: 'MALE', label: 'Boy' }]} /></div><input aria-label={`Age of child ${i + 1}`} className={`${inputCls} !w-28`} inputMode="decimal" value={c.ageYears} onChange={(e) => setChildren(children.map((x, j) => (j === i ? { ...x, ageYears: Number(e.target.value.replace(/[^\d.]/g, '')) } : x)))} /><span className="text-muted">years</span><button type="button" aria-label={`Remove child ${i + 1}`} className="rounded-full p-2 text-muted hover:text-red-600" onClick={() => setChildren(children.filter((_, j) => j !== i))}><Trash2 size={15} /></button></div>)}</div>
        <button type="button" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand-700" onClick={() => setChildren([...children, { sex: 'FEMALE', ageYears: 0 }])}><Plus size={13} /> Add a child</button></div>
      <label className="flex min-h-10 items-center gap-2.5 font-medium"><input type="checkbox" className="size-4 accent-brand-700" checked={f.self} onChange={(e) => setF({ ...f, self: e.target.checked })} />She came by herself, without a referral</label>
      {!f.self && <Field label="Doctor or centre that referred her, with the address"><input className={inputCls} value={f.referredBy} onChange={set('referredBy')} maxLength={300} /></Field>}
      <fieldset><legend className="mb-1.5 font-medium">Why the scan is done</legend><div className="max-h-56 space-y-1 overflow-y-auto rounded-xl p-2 ring-1 ring-line">{FORM_F_INDICATIONS.map((t, i) => <label key={t} className="flex cursor-pointer gap-2.5 rounded-lg px-2 py-1.5 hover:bg-surface"><input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-700" checked={why.includes(i + 1)} onChange={(e) => setWhy(e.target.checked ? [...why, i + 1] : why.filter((x) => x !== i + 1))} /><span>({i + 1}) {t}</span></label>)}</div></fieldset>
      <Field label="Note on the reason (optional)"><input className={inputCls} value={f.note} onChange={set('note')} maxLength={300} /></Field>
      <div className="space-y-3 rounded-xl bg-surface p-3"><p>Her declaration: “{FORM_F_WOMAN}.” She signs the printed form in front of you, before the scan.</p><Choice label="Has she signed?" value={f.signed} onChange={(signed) => setF({ ...f, signed })} options={[['NOT_YET', 'Not yet'], ['SIGNATURE', 'Signed'], ['THUMB', 'Thumb impression']] as const} />{f.signed === 'THUMB' && <Field label="Who attests the thumb impression: name, age, sex, relation, contact"><input className={inputCls} value={f.witness} onChange={set('witness')} maxLength={300} /></Field>}</div>
      {o.performedAt && <div className="grid gap-3 sm:grid-cols-2"><Field label="Result told to"><input className={inputCls} value={f.toldTo} onChange={set('toldTo')} maxLength={120} /></Field><Field label="On"><input type="date" className={inputCls} value={f.toldOn} onChange={set('toldOn')} /></Field><Field label="Reason for ending the pregnancy found in the scan, if any"><input className={inputCls} value={f.mtp} onChange={set('mtp')} maxLength={300} /></Field></div>}
      {saved?.declaredAt && <Field label="Why is the form changed? She has already signed."><input className={inputCls} value={f.reason} onChange={set('reason')} maxLength={300} /></Field>}
      <Problem error={save.error} />
      <div className="flex gap-2"><Button type="submit" disabled={!f.age || !why.length || save.isPending}>{save.isPending ? 'Saving…' : 'Save Form F'}</Button>{saved && <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Go back</Button>}</div>
    </form>
  )
}
