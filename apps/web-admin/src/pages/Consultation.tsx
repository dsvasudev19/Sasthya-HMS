import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeft, BookOpen, Camera, FileDown, Plus, Sparkles, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../auth'
import PatientAllergies from '../components/AllergyEditor'
import LabAlerts from '../components/LabAlerts'
import MedicineSearch from '../components/MedicineSearch'
import PatientRecord from '../components/PatientRecord'
import { AlertAnswers, AlertNote, SafetyScope } from '../components/Safety'
import ScanModal from '../components/ScanModal'
import TeleCall from '../components/TeleCall'
import Select from '../components/Select'
import { api, downloadFile, openFile } from '../lib/api'
import { Avatar, Button, Field, inputCls, Modal, StatusBadge } from '../components/ui'
import { CLINICAL_TEMPLATES, COMMON_ICD10_CODES, QUICK_DOSES, QUICK_INSTRUCTIONS } from '../lib/clinicalTemplates'
import { ageOf, fmtDate, rupees } from '../lib/format'
import { useMoney } from '../lib/money'
import { MoneyNotice } from '../components/Money'
import { alertsIn, toAcknowledgements, unanswered, type Answers, type SafetyResult } from '../lib/safety'
import type { ConsultationBundle, LabTest, RxItem, Vitals } from '../lib/types'

const FREQ = ['1-0-0', '0-1-0', '0-0-1', '1-0-1', '1-1-1', 'SOS'].map((f) => ({ value: f, label: f === 'SOS' ? 'SOS (when needed)' : `${f} (morning-noon-night)` }))
const doses = (f: string | null | undefined) => (f && f !== 'SOS' ? f.split('-').reduce((a, b) => a + Number(b || 0), 0) : 0)
const num = (v: string) => (v === '' ? undefined : Number(v))
const VITAL_FIELDS: { key: keyof Vitals; label: string; unit: string }[] = [
  { key: 'bpSystolic', label: 'BP high', unit: 'mmHg' }, { key: 'bpDiastolic', label: 'BP low', unit: 'mmHg' }, { key: 'pulse', label: 'Pulse', unit: '/min' },
  { key: 'tempC', label: 'Temp', unit: '°C' }, { key: 'spo2', label: 'SpO₂', unit: '%' }, { key: 'weightKg', label: 'Weight', unit: 'kg' }, { key: 'heightCm', label: 'Height', unit: 'cm' },
]
const FLAG = { NORMAL: 'text-brand-700', LOW: 'text-amber-700', HIGH: 'text-amber-700', CRITICAL_LOW: 'font-bold text-red-600', CRITICAL_HIGH: 'font-bold text-red-600' } as const

export default function Consultation() {
  const { appointmentId } = useParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const { can } = useAuth()
  const isDoctor = can('clinical:write')
  const canVitals = can('vitals:write')
  const { data, isLoading } = useQuery({ queryKey: ['consult', appointmentId], queryFn: () => api<ConsultationBundle>(`/appointments/${appointmentId}/consultation`) })
  const tests = useQuery({ queryKey: ['lab-tests'], queryFn: () => api<LabTest[]>('/lab/tests'), enabled: isDoctor })

  const [vitals, setVitals] = useState<Record<string, string>>({})
  const [complaints, setComplaints] = useState('')
  const [diagnosis, setDiagnosis] = useState('')
  const [advice, setAdvice] = useState('')
  const [followUp, setFollowUp] = useState('')
  const [items, setItems] = useState<RxItem[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [loaded, setLoaded] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [icdQuery, setIcdQuery] = useState('')
  const [answers, setAnswers] = useState<Answers>({})

  const filteredIcd = useMemo(() => {
    if (!icdQuery.trim()) return COMMON_ICD10_CODES.slice(0, 14)
    const q = icdQuery.toLowerCase()
    return COMMON_ICD10_CODES.filter((c) => c.code.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))
  }, [icdQuery])

  const historyQuery = useQuery({
    queryKey: ['patient-alert-summary', data?.appointment?.patient?.id],
    queryFn: () => api<{ patient: { chronicConditions: string[] } }>(`/patients/${data!.appointment.patient.id}/history`),
    enabled: !!data?.appointment?.patient?.id,
  })
  const patientAlerts = historyQuery.data?.patient

  useEffect(() => {
    if (!data || loaded) return
    const c = data.consultation
    setVitals(Object.fromEntries(Object.entries(c?.vitals ?? {}).map(([k, v]) => [k, String(v)])))
    setComplaints(c?.complaints ?? data.appointment.reason ?? '')
    setDiagnosis(c?.diagnosis ?? '')
    setAdvice(c?.advice ?? '')
    setFollowUp(c?.followUpOn?.slice(0, 10) ?? '')
    setItems(c?.items ?? [])
    setLoaded(true)
  }, [data, loaded])

  const locked = !!data?.consultation?.completedAt || !['CHECKED_IN', 'IN_PROGRESS'].includes(data?.appointment.status ?? '')
  // The names and stock links decide what the check says; doses and notes do not, so typing those does not ask again.
  const checkKey = JSON.stringify(items.map((i) => ({ medicineId: i.medicineId ?? undefined, name: i.name })))
  const [checked, setChecked] = useState('[]')
  useEffect(() => { const t = setTimeout(() => setChecked(checkKey), 300); return () => clearTimeout(t) }, [checkKey])
  const safety = useQuery({
    queryKey: ['safety-check', appointmentId, checked],
    queryFn: () => api<SafetyResult>(`/appointments/${appointmentId}/safety-check`, { method: 'POST', body: `{"items":${checked}}` }),
    enabled: isDoctor && loaded && !locked && checked !== '[]',
    placeholderData: (prev) => prev,
  })
  // Notes point at lines by position, so they are shown only while they describe the list on screen.
  const live = items.length > 0 && checked === checkKey && !safety.isPlaceholderData ? safety.data : undefined
  const vitalsPayload = useMemo(() => Object.fromEntries(Object.entries(vitals).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)])), [vitals])
  const refresh = () => { qc.invalidateQueries({ queryKey: ['consult', appointmentId] }); qc.invalidateQueries({ queryKey: ['today'] }); qc.invalidateQueries({ queryKey: ['appointments'] }) }

  const save = useMutation({
    mutationFn: () => api(`/appointments/${appointmentId}/consultation`, {
      method: 'PUT',
      body: JSON.stringify({
        complaints, vitals: vitalsPayload, diagnosis, advice, followUpOn: followUp || null,
        items: items.map((i) => ({ medicineId: i.medicineId ?? undefined, name: i.name, dose: i.dose || undefined, frequency: i.frequency || undefined, durationDays: i.durationDays || undefined, instructions: i.instructions || undefined, quantity: i.quantity })),
      }),
    }),
    onSuccess: refresh,
  })
  const saveVitals = useMutation({ mutationFn: () => api(`/appointments/${appointmentId}/vitals`, { method: 'PUT', body: JSON.stringify(vitalsPayload) }), onSuccess: refresh })
  const complete = useMutation({
    mutationFn: async (overrides: { key: string; reason?: string }[]) => { await save.mutateAsync(); return api(`/appointments/${appointmentId}/consultation/complete`, { method: 'POST', body: JSON.stringify({ overrides }) }) },
    onSuccess: () => { refresh(); nav('/') },
  })
  // The server decides at the moment of signing. What it refused with is what has to be answered.
  const refused = alertsIn(complete.error)
  const printRx = useMutation({
    mutationFn: async () => { const c = await save.mutateAsync() as { id: string }; await openFile(`/consultations/${c.id}/prescription.pdf`) },
  })
  const exportFhir = useMutation({ mutationFn: () => downloadFile(`/consultations/${data!.consultation!.id}/fhir`, `${data!.consultation!.rxNo ?? 'draft-visit'}.fhir.json`) })
  const order = useMoney({
    scope: `visit-lab:${appointmentId}`, label: 'Lab tests for this visit', path: `/appointments/${appointmentId}/lab-orders`, body: () => ({ testIds: picked }),
    onSuccess: () => { setPicked([]); refresh() },
  })

  if (isLoading || !data) return <p className="py-10 text-sm text-muted">Loading…</p>
  const { appointment: a, consultation: c } = data
  const p = a.patient
  const age = ageOf(p.dateOfBirth)
  const err = (save.error || (refused ? null : complete.error) || saveVitals.error || printRx.error || exportFhir.error) as Error | null
  const setItem = (i: number, patch: Partial<RxItem>) => setItems((xs) => xs.map((x, j) => {
    if (j !== i) return x
    const next = { ...x, ...patch }
    if ('frequency' in patch || 'durationDays' in patch) { const d = doses(next.frequency) * (next.durationDays ?? 0); if (d > 0) next.quantity = d }
    return next
  }))
  const total = picked.reduce((s, id) => s + (tests.data?.find((t) => t.id === id)?.pricePaise ?? 0), 0)

  return (
    <div className="space-y-6">
      <Link to="/" className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-ink print:hidden"><ArrowLeft size={16} /> Back to workspace</Link>

      <div className="flex flex-wrap items-center gap-5 rounded-2xl border border-line bg-white p-5 shadow-sm">
        <Avatar name={p.fullName} className="size-14 text-lg" />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight"><Link to={`/patients/${p.id}`} className="hover:underline">{p.fullName}</Link></h1>
          <p className="text-sm text-muted">{p.patientNo}{age !== null ? ` · ${age} y` : ''}{p.gender ? ` · ${p.gender.toLowerCase()}` : ''} · Token #{a.tokenNo} · {a.channel === 'TELE' ? 'Tele-consultation' : 'In person'}</p>
        </div>
        {can('documents:write') && <Button variant="ghost" className="print:hidden" onClick={() => setScanning(true)}><Camera size={16} /> Scan prescription</Button>}
        <StatusBadge status={a.status} />
        {a.feeWaived && <span className="rounded-full bg-brand-100 px-3 py-1 text-xs font-semibold text-brand-700">Card covered</span>}
      </div>

      <div className="print:hidden">
        <PatientAllergies patientId={p.id} canEdit={canVitals}>
          {!!patientAlerts?.chronicConditions?.length && <p className="text-xs">Long-term conditions: <b>{patientAlerts.chronicConditions.join(', ')}</b></p>}
        </PatientAllergies>
      </div>

      {can('lab:read') && <div className="print:hidden empty:hidden"><LabAlerts patientId={p.id} /></div>}

      {!locked && isDoctor && (
        <div className="rounded-2xl border border-brand-200 bg-brand-50/60 p-4 shadow-sm print:hidden">
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-brand-800 mb-2">
            <Sparkles size={14} className="text-brand-600" /> One-Click Clinical Note Templates:
          </div>
          <div className="flex flex-wrap gap-2">
            {CLINICAL_TEMPLATES.map((tmpl) => (
              <button
                key={tmpl.name}
                type="button"
                onClick={() => {
                  setComplaints(tmpl.complaints)
                  setDiagnosis(tmpl.diagnosis)
                  setAdvice(tmpl.advice)
                }}
                className="rounded-full border border-brand-200 bg-white px-3 py-1 text-xs font-semibold text-brand-800 hover:border-brand-500 hover:bg-brand-100 transition shadow-xs"
              >
                + {tmpl.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {a.channel === 'TELE' && <TeleCall appointmentId={a.id} locked={!!c?.completedAt} />}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
      <div className="grid gap-6 lg:grid-cols-2 xl:items-start">
        <div className="space-y-5">
          <section className="rounded-2xl p-5 ring-1 ring-line">
            <h2 className="mb-3 text-sm font-semibold">Vitals</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {VITAL_FIELDS.map((f) => (
                <label key={f.key} className="text-xs text-muted">{f.label} <span className="opacity-60">({f.unit})</span>
                  <input className={`${inputCls} mt-1 !py-2`} inputMode="decimal" disabled={locked || !canVitals} value={vitals[f.key] ?? ''} onChange={(e) => setVitals((v) => ({ ...v, [f.key]: e.target.value.replace(/[^\d.]/g, '') }))} />
                </label>
              ))}
            </div>
            {!isDoctor && canVitals && !locked && <Button className="mt-3" variant="ghost" disabled={saveVitals.isPending} onClick={() => saveVitals.mutate()}>Save vitals</Button>}
          </section>

          <section className="space-y-4 rounded-2xl p-5 ring-1 ring-line">
            <Field label="Complaints"><textarea className={`${inputCls} min-h-20`} disabled={locked || !isDoctor} value={complaints} onChange={(e) => setComplaints(e.target.value)} placeholder="Patient complaints, symptoms, duration..." /></Field>
            <Field label="Diagnosis (ICD-10 / Clinical)">
              <div className="space-y-2">
                <textarea className={`${inputCls} min-h-16`} disabled={locked || !isDoctor} value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} placeholder="e.g. Essential hypertension (I10), Acute pharyngitis (J02.9)..." />
                {!locked && isDoctor && (
                  <div className="rounded-xl border border-line bg-surface p-2.5 print:hidden">
                    <div className="flex items-center justify-between text-xs font-semibold text-muted mb-1.5">
                      <span className="flex items-center gap-1 text-slate-700"><BookOpen size={13} className="text-brand-700" /> Standard ICD-10 Diagnosis Codes:</span>
                      <input
                        value={icdQuery}
                        onChange={(e) => setIcdQuery(e.target.value)}
                        placeholder="Search ICD-10 code/condition..."
                        className="rounded-lg border border-line bg-white px-2 py-0.5 text-xs outline-none focus:border-brand-500 w-48"
                      />
                    </div>
                    <div className="flex flex-wrap gap-1 max-h-32 overflow-y-auto pt-0.5">
                      {filteredIcd.map((c) => (
                        <button
                          key={c.code}
                          type="button"
                          onClick={() => {
                            const snippet = `${c.code} - ${c.description}`
                            setDiagnosis((d) => (d.trim() ? `${d.trim()}; ${snippet}` : snippet))
                          }}
                          className="rounded-lg border border-line bg-white px-2 py-1 text-[11px] text-ink hover:border-brand-500 hover:bg-brand-50 transition text-left"
                          title={`Add ${c.code} (${c.category})`}
                        >
                          <span className="font-mono font-bold text-brand-700">{c.code}</span> {c.description}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </Field>
            <Field label="Advice & Instructions"><textarea className={`${inputCls} min-h-16`} disabled={locked || !isDoctor} value={advice} onChange={(e) => setAdvice(e.target.value)} placeholder="Dietary restrictions, precautions, lifestyle advice..." /></Field>
            <Field label="Follow-up on"><input type="date" className={inputCls} disabled={locked || !isDoctor} value={followUp} onChange={(e) => setFollowUp(e.target.value)} /></Field>
          </section>

        </div>

        <div className="space-y-5">
          <section id="receipt" className="rounded-2xl p-5 ring-1 ring-line">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Prescription</h2>
              <div className="flex items-center gap-2">
                {(c?.completedAt || (isDoctor && items.length > 0)) && (
                  <button
                    disabled={printRx.isPending}
                    onClick={() => (c?.completedAt ? void openFile(`/consultations/${c.id}/prescription.pdf`) : printRx.mutate())}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-800 print:hidden"
                  >
                    <FileDown size={14} /> {c?.completedAt ? `Print Rx ${c.rxNo ?? ''}` : 'Save and preview Rx'}
                  </button>
                )}
                {c?.id && can('abdm:write') && (
                  <button type="button" disabled={exportFhir.isPending} onClick={() => exportFhir.mutate()} title="This visit's notes, vital signs, diagnosis and medicines as an HL7 FHIR R4 file" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-800 print:hidden">
                    <FileDown size={14} /> {c.completedAt ? 'Export FHIR file' : 'Export draft FHIR file'}
                  </button>
                )}
              </div>
            </div>
            <div className="space-y-3">
              {items.map((it, i) => (
                <div key={i} className="rounded-xl bg-surface p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0"><p className="truncate text-sm font-semibold">{it.name}</p>{it.medicineId ? <p className="text-xs text-muted">In pharmacy stock</p> : <p className="text-xs text-amber-700">Not in stock list</p>}</div>
                    {!locked && isDoctor && <button onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))} className="rounded-full p-1 text-muted hover:text-red-600 print:hidden" aria-label="Remove"><Trash2 size={15} /></button>}
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <input className={`${inputCls} !py-2`} placeholder="Dose (1 tab)" disabled={locked} value={it.dose ?? ''} onChange={(e) => setItem(i, { dose: e.target.value })} />
                    <Select value={it.frequency ?? ''} onChange={(v) => setItem(i, { frequency: v })} placeholder="Frequency" options={FREQ} disabled={locked} className="!py-2" />
                    <input className={`${inputCls} !py-2`} placeholder="Days" inputMode="numeric" disabled={locked} value={it.durationDays ?? ''} onChange={(e) => setItem(i, { durationDays: num(e.target.value.replace(/\D/g, '')) })} />
                    <input className={`${inputCls} !py-2`} placeholder="Qty" inputMode="numeric" disabled={locked} value={it.quantity} onChange={(e) => setItem(i, { quantity: Math.max(1, Number(e.target.value.replace(/\D/g, '')) || 1) })} />
                  </div>
                  <input className={`${inputCls} mt-2 !py-2`} placeholder="Instructions (after food…)" disabled={locked} value={it.instructions ?? ''} onChange={(e) => setItem(i, { instructions: e.target.value })} />
                  {live && <div className="mt-2 space-y-1.5 empty:hidden print:hidden">{live.alerts.filter((x) => x.lines.includes(i)).map((x) => <AlertNote key={x.key} alert={x} />)}</div>}
                  {!locked && (
                    <div className="mt-2 space-y-1.5 pt-1 border-t border-slate-100 print:hidden">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[10px] text-muted font-medium">Quick Dose:</span>
                        {QUICK_DOSES.map((qd) => (
                          <button
                            key={qd}
                            type="button"
                            onClick={() => setItem(i, { dose: qd })}
                            className={clsx('rounded px-1.5 py-0.5 text-[10px] transition', it.dose === qd ? 'bg-brand-700 text-white font-bold' : 'bg-white border border-line text-slate-600 hover:bg-slate-100')}
                          >
                            {qd}
                          </button>
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[10px] text-muted font-medium">Instructions:</span>
                        {QUICK_INSTRUCTIONS.map((qi) => (
                          <button
                            key={qi}
                            type="button"
                            onClick={() => setItem(i, { instructions: qi })}
                            className={clsx('rounded px-1.5 py-0.5 text-[10px] transition', it.instructions === qi ? 'bg-brand-700 text-white font-bold' : 'bg-white border border-line text-slate-600 hover:bg-slate-100')}
                          >
                            {qi}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}
              {items.length === 0 && <p className="text-sm text-muted">No medicines yet.</p>}
            </div>
            {live && <div className="mt-3 space-y-1.5 print:hidden">{live.alerts.filter((x) => x.lines.length === 0).map((x) => <AlertNote key={x.key} alert={x} />)}<SafetyScope rules={live.rules} /></div>}
            {!locked && isDoctor && items.length > 0 && safety.error && <p role="alert" className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200 print:hidden">The safety check is not answering, so nothing here has been compared with the allergies. It runs again when you complete the visit.</p>}
            {!!c?.overrides?.length && (
              <div className="mt-3 space-y-1 rounded-xl bg-amber-50 p-3 text-xs text-amber-800 ring-1 ring-amber-200"><p className="font-semibold">Safety notes at signing</p>{c.overrides.map((o) => <p key={o.id}>{o.title}.{o.reason ? ` Reason: ${o.reason}` : ' Checked by the doctor.'}</p>)}</div>
            )}
            {!locked && isDoctor && (
              <div className="mt-3 print:hidden">
                <MedicineSearch placeholder="Add medicine" onPick={(m) => setItems((xs) => [...xs, { medicineId: m.id, name: `${m.name}${m.strength ? ` ${m.strength}` : ''}`, quantity: 1 }])} onFreeText={(t) => setItems((xs) => [...xs, { name: t, quantity: 1 }])} />
              </div>
            )}
          </section>

          {isDoctor && (
            <section className="rounded-2xl p-5 ring-1 ring-line print:hidden">
              <h2 className="mb-3 text-sm font-semibold">Lab tests</h2>
              {(c?.labOrders ?? []).map((o) => (
                <div key={o.id} className="mb-3 rounded-xl bg-surface p-3 text-sm">
                  <div className="flex items-center justify-between"><b>{o.orderNo}</b><span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-semibold ring-1 ring-line">{o.status !== 'RELEASED' && o.items.some((i) => i.resultedAt) ? 'PROVISIONAL' : o.reportVersion > 1 ? `AMENDED, version ${o.reportVersion}` : o.status}</span></div>
                  <ul className="mt-1 space-y-0.5 text-xs">
                    {o.items.map((i) => <li key={i.id} className="flex justify-between"><span>{i.testName}</span><span className={i.flag ? FLAG[i.flag] : 'text-muted'}>{o.status === 'RELEASED' || i.resultedAt ? `${i.resultValue ?? i.resultText} ${i.unit ?? ''}` : 'pending'}</span></li>)}
                  </ul>
                  {o.reportVersion > 1 && <p className="mt-1 text-xs text-red-700">Amended: {o.versions[o.versions.length - 1]?.reason}. The previous values are in the patient record.</p>}
                </div>
              ))}
              {!locked && (
                <>
                  <div className="flex flex-wrap gap-2">
                    {tests.data?.map((t) => {
                      const on = picked.includes(t.id)
                      return <button key={t.id} type="button" onClick={() => setPicked((x) => (on ? x.filter((y) => y !== t.id) : [...x, t.id]))} className={clsx('rounded-full border px-3 py-1.5 text-xs font-semibold transition', on ? 'border-brand-800 bg-brand-800 text-white' : 'border-line bg-white hover:border-brand-300')}>{t.name}</button>
                    })}
                  </div>
                  {picked.length > 0 && <Button className="mt-3" variant="ghost" disabled={order.isPending || order.unsure} onClick={() => order.send()}><Plus size={16} /> Order {picked.length} test{picked.length > 1 ? 's' : ''} · {rupees(total)}</Button>}
                  <div className="mt-2 empty:hidden"><MoneyNotice m={order} /></div>
                </>
              )}
            </section>
          )}
        </div>
      </div>

      <aside className="space-y-3 xl:sticky xl:top-0 xl:max-h-[calc(100vh-9rem)] xl:overflow-y-auto xl:pr-1 print:hidden">
        <h2 className="text-sm font-semibold">Patient record</h2>
        <PatientRecord patientId={p.id} excludeAppointmentId={a.id} />
      </aside>
      </div>

      {scanning && <ScanModal patientId={p.id} appointmentId={a.id} onClose={() => setScanning(false)} />}
      {err && <p className="text-sm text-red-600">{err.message}</p>}
      {isDoctor && !locked && (
        <div className="sticky bottom-0 -mx-1 flex justify-end gap-3 bg-white/90 py-3 backdrop-blur print:hidden">
          <Button variant="ghost" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save draft'}</Button>
          <Button disabled={complete.isPending} onClick={() => complete.mutate([])}>{complete.isPending ? 'Checking and signing…' : 'Complete visit'}</Button>
        </div>
      )}
      {refused && (
        <Modal title="Before you sign" onClose={() => complete.reset()} size="lg">
          <div className="space-y-4">
            <p className="text-sm">The prescription is not signed yet. Change it, or say why you are going ahead. Your reasons are kept with the prescription and shown to the pharmacist.</p>
            <AlertAnswers alerts={refused.alerts} answers={answers} onAnswer={(k, v) => setAnswers((x) => { const next = { ...x }; if (v === undefined) delete next[k]; else next[k] = v; return next })} autoFocus />
            <SafetyScope rules={refused.rules} />
            <div className="flex flex-wrap justify-end gap-3">
              <Button variant="ghost" onClick={() => complete.reset()}>Go back and change</Button>
              <Button disabled={complete.isPending || unanswered(refused.alerts, answers).length > 0} onClick={() => complete.mutate(toAcknowledgements(refused.alerts, answers))}>{complete.isPending ? 'Signing…' : 'Sign with these reasons'}</Button>
            </div>
          </div>
        </Modal>
      )}
      {c?.completedAt && (
        <p className="rounded-2xl bg-brand-50/70 p-4 text-sm text-brand-800 ring-1 ring-brand-200 print:hidden">
          Visit completed on {fmtDate(c.completedAt)}. Notes are locked.{c.items.length > 0 && ' The prescription is waiting at the pharmacy counter.'}
        </p>
      )}
    </div>
  )
}
