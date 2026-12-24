import { istDate, MDAE, type DeviceForm } from '@hms/contracts'
import { useQuery } from '@tanstack/react-query'
import { Plus, Printer } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import { Empty, Load, LoadError, Loading, Notice, Pill, Problem } from '../../components/States'
import { Button, Fact, Field, inputCls, Modal, rowCls, Table, Toolbar } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { useOlder } from '../../lib/older'
import type { PatientRow } from '../../lib/types'
import { CodeField, DownloadButton, PILL, useSend } from './parts'

const KIND = { ADVERSE_EVENT: 'Adverse event: a patient or somebody else was harmed', NEAR_MISS: 'Near miss: it could have harmed somebody', PRODUCT_PROBLEM: 'Product problem: a defect or malfunction' } as const
type Kind = keyof typeof KIND
interface Row { id: string; createdAt: string; eventNo: string; eventOn: string; eventKind: Kind; serious: boolean; description: string; device: string | null; status: string; sentOn: string | null; byName: string | null }
interface Full extends Row { form: DeviceForm; asset: { assetNo: string; name: string } | null; patient: { fullName: string; patientNo: string } | null; surgeryItem: { name: string } | null; sentReference: string | null; sentByName: string | null }
type Key = keyof DeviceForm

/** The rest of the official form, a part at a time. What is known about the device is already filled in. */
const TEXT: { title: string; keys: [Key, string, ('date' | 'long' | 'number')?][] }[] = [
  { title: 'Device', keys: [['deviceName', 'Name'], ['brand', 'Brand'], ['maker', 'Manufacturer and address'], ['importer', 'Importer and address'], ['distributor', 'Distributor and address'], ['licenceNo', 'Licence number'], ['model', 'Model'], ['catalogueNo', 'Catalogue number'], ['lotNo', 'Lot or batch'], ['serialNo', 'Serial number'], ['softwareVersion', 'Software version'], ['udi', 'UDI'], ['installedOn', 'Installed on', 'date'], ['expiresOn', 'Expires on', 'date'], ['lastMaintenanceOn', 'Last maintenance', 'date'], ['lastCalibrationOn', 'Last calibration', 'date'], ['madeInYear', 'Year made', 'number'], ['usedFor', 'In use for'], ['accessories', 'Accessories used with it']] },
  { title: 'Patient, without the name', keys: [['patientInitials', 'Initials'], ['patientAge', 'Age'], ['patientWeightKg', 'Weight (kg)', 'number'], ['history', 'Relevant history', 'long'], ['outcomeOn', 'Date of the outcome', 'date']] },
  { title: 'More about the event', keys: [['implantedOn', 'Implanted on', 'date'], ['explantedOn', 'Taken out on', 'date'], ['returnedOn', 'Returned to the company on', 'date'], ['otherDevices', 'Other devices at the same time'], ['notAsDirectedHow', 'If not used as directed, how']] },
  { title: "The hospital's assessment", keys: [['immediateAction', 'Done at once', 'long'], ['suspectedCause', 'Suspected cause', 'long'], ['investigation', 'Investigation', 'long'], ['rootCause', 'Root cause', 'long'], ['prevention', 'To prevent it again', 'long']] },
  { title: 'Reporter', keys: [['reporterName', 'Name'], ['reporterRole', 'Role'], ['reporterPhone', 'Phone'], ['reporterEmail', 'Email']] },
]
const CHOICE: { title: string; key: Key; label: string; options: Record<string, string> }[] = [
  { title: 'Device', key: 'purpose', label: 'Purpose', options: MDAE.purpose }, { title: 'Device', key: 'riskClass', label: 'Risk class', options: { A: 'A', B: 'B', C: 'C', D: 'D' } },
  { title: 'Patient, without the name', key: 'patientGender', label: 'Gender', options: { FEMALE: 'Female', MALE: 'Male', TRANSGENDER: 'Transgender' } }, { title: 'Patient, without the name', key: 'outcome', label: 'Outcome', options: MDAE.outcome },
  { title: 'More about the event', key: 'place', label: 'Where it happened', options: MDAE.place }, { title: 'More about the event', key: 'operator', label: 'Who was using it', options: MDAE.operator }, { title: 'More about the event', key: 'whereNow', label: 'Where the device is now', options: MDAE.whereNow }, { title: 'More about the event', key: 'stoppedAfter', label: 'Stopped when use stopped', options: MDAE.yesNo }, { title: 'More about the event', key: 'cameBack', label: 'Came back when used again', options: MDAE.yesNo },
  { title: "The hospital's assessment", key: 'causality', label: 'Link to the device', options: MDAE.causality }, { title: 'Reporter', key: 'reportType', label: 'Type of report', options: MDAE.reportType },
]
const YESNO: { title: string; key: Key; label: string }[] = [
  ...([['implantable', 'Implantable'], ['invasive', 'Invasive'], ['singleUse', 'Single use'], ['reusedSingleUse', 'Single-use device used again'], ['sterile', 'Sterile'], ['refurbished', 'Refurbished'], ['usedAsDirected', 'Used as the maker directs'], ['availableForCheck', 'Can be examined']] as [Key, string][]).map(([key, label]) => ({ title: 'Device', key, label })),
  { title: 'More about the event', key: 'stillInUse', label: 'Still in use' }, { title: 'Reporter', key: 'makerTold', label: 'Manufacturer informed' },
]

function New({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const { can } = useAuth()
  const [f, setF] = useState({ code: '', eventOn: istDate(), eventKind: 'ADVERSE_EVENT' as Kind, serious: false, description: '', deviceName: '', maker: '', lotNo: '' })
  const [because, setBecause] = useState<string[]>([])
  const [patient, setPatient] = useState<PatientRow | null>(null)
  const [asked, setAsked] = useState('')
  const found = useQuery({ queryKey: ['equipment', 'lookup', asked], queryFn: () => api<{ id: string; name: string; assetNo: string }>(`/equipment/lookup?code=${encodeURIComponent(asked)}`), enabled: asked.length >= 2 })
  const asset = asked && asked === f.code ? found.data : undefined
  const save = useSend<{ id: string; eventNo: string }>('equipment', { said: (r) => `Saved as ${r.eventNo}`, done: (r) => onMade(r.id) })
  return (
    <Modal title="Record a device incident" onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: '/equipment/incidents', body: { eventOn: f.eventOn, eventKind: f.eventKind, serious: f.serious, description: f.description, assetId: asset?.id, patientId: patient?.id, form: { ...(f.serious ? { seriousBecause: because } : {}), ...(asset ? {} : { deviceName: f.deviceName, maker: f.maker, lotNo: f.lotNo }) } } }) }}>
        <CodeField label="Equipment number, if it has a label" value={f.code} onChange={(code) => setF({ ...f, code })} onCode={setAsked} hint={asset ? <span className="font-semibold text-emerald-700">{asset.name}</span> : 'Scan it, or type the number and press Enter. Leave it empty for an implant or a disposable.'} error={asked && asked === f.code && found.error ? found.error.message : null} />
        {!asset && <div className="grid gap-3 sm:grid-cols-3"><Field label="Device" required><input className={inputCls} value={f.deviceName} onChange={(e) => setF({ ...f, deviceName: e.target.value })} /></Field><Field label="Manufacturer"><input className={inputCls} value={f.maker} onChange={(e) => setF({ ...f, maker: e.target.value })} /></Field><Field label="Lot number"><input className={inputCls} value={f.lotNo} onChange={(e) => setF({ ...f, lotNo: e.target.value })} /></Field></div>}
        <div className="grid gap-3 sm:grid-cols-3"><Field label="Date" required><input type="date" max={istDate()} className={inputCls} value={f.eventOn} onChange={(e) => setF({ ...f, eventOn: e.target.value })} /></Field><Field label="What kind of event" className="sm:col-span-2"><Select ariaLabel="Kind of event" value={f.eventKind} onChange={(eventKind) => setF({ ...f, eventKind })} options={Object.entries(KIND).map(([value, label]) => ({ value: value as Kind, label }))} /></Field></div>
        <Field label="What happened?" required hint="Do not write names here"><textarea className={inputCls} rows={4} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-4" checked={f.serious} onChange={(e) => setF({ ...f, serious: e.target.checked })} /> It was serious</label>
        {f.serious && <Field label="Because of" group><div className="grid gap-2 sm:grid-cols-2">{Object.entries(MDAE.seriousBecause).map(([k, l]) => <label key={k} className="flex items-center gap-2 text-sm font-normal"><input type="checkbox" className="size-4" checked={because.includes(k)} onChange={(e) => setBecause(e.target.checked ? [...because, k] : because.filter((x) => x !== k))} /> {l}</label>)}</div></Field>}
        {can('patients:read') && <Field label="Patient, if one was involved" hint="Only linked here. The report itself carries initials."><PatientSearch value={patient} onChange={setPatient} allowCreate={false} /></Field>}
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={f.description.trim().length < 10 || (!asset && f.deviceName.trim().length < 2) || !f.eventOn || save.isPending}>{save.isPending ? 'Saving…' : 'Save and go on to the form'}</Button>
      </form>
    </Modal>
  )
}

function FormEditor({ e, onClose }: { e: Full; onClose: () => void }) {
  const [form, setForm] = useState<Record<string, unknown>>({ ...e.form })
  const [changed, setChanged] = useState<Set<string>>(new Set())
  const [desc, setDesc] = useState(e.description), [serious, setSerious] = useState(e.serious)
  const [sending, setSending] = useState<null | { sentOn: string; reference: string }>(null)
  const set = (k: string, v: unknown) => { setForm({ ...form, [k]: v }); setChanged(new Set(changed).add(k)) }
  const save = useSend('equipment', { said: 'Saved', done: () => setChanged(new Set()) }), sent = useSend('equipment', { said: 'Marked as sent', done: onClose })
  const closed = e.status === 'SENT', dirty = changed.size > 0 || desc !== e.description || serious !== e.serious, str = (k: string) => (form[k] === null || form[k] === undefined ? '' : String(form[k]))
  const submit = () => save.mutateAsync({ path: `/equipment/incidents/${e.id}`, method: 'PATCH', body: { description: desc, serious, form: Object.fromEntries([...changed].map((k) => [k, form[k]])) } }).catch(() => undefined)
  return (
    <Modal title={`Device incident ${e.eventNo}`} onClose={onClose} size="xl" dirty={dirty}>
      <div className="space-y-6 text-sm">
        <Notice title={closed ? `Sent on ${fmtDate(e.sentOn)}${e.sentReference ? `, reference ${e.sentReference}` : ''}` : 'Sending it is up to the hospital'}><p>{closed ? 'What was sent stays as it was. Record a follow-up as a new report.' : 'This page keeps the record and prints the answers in the order of the Medical Device Adverse Event Reporting Form (Materiovigilance Programme of India). Send it to the Indian Pharmacopoeia Commission yourselves, then note the date here.'}</p></Notice>
        <dl className="grid gap-3 sm:grid-cols-3"><Fact label="Device">{e.asset ? `${e.asset.name} (${e.asset.assetNo})` : e.surgeryItem?.name ?? str('deviceName') ?? '-'}</Fact><Fact label="Date and kind">{fmtDate(e.eventOn)}, {KIND[e.eventKind].split(':')[0]}</Fact><Fact label="Patient">{e.patient ? `${e.patient.fullName}, ${e.patient.patientNo}` : 'Not linked'}</Fact></dl>
        <fieldset disabled={closed} className="space-y-6">
          <Field label="What happened?"><textarea className={inputCls} rows={4} value={desc} onChange={(x) => setDesc(x.target.value)} /></Field>
          <div><label className="flex items-center gap-2 font-medium"><input type="checkbox" className="size-4" checked={serious} onChange={(x) => setSerious(x.target.checked)} /> It was serious</label>
            {serious && <div className="mt-2 grid gap-2 sm:grid-cols-2">{Object.entries(MDAE.seriousBecause).map(([k, l]) => { const list = (form.seriousBecause as string[] | undefined) ?? []; return <label key={k} className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={list.includes(k)} onChange={(x) => set('seriousBecause', x.target.checked ? [...list, k] : list.filter((v) => v !== k))} /> {l}</label> })}</div>}</div>
          {TEXT.map((s) => (
            <fieldset key={s.title}><legend className="mb-3 font-semibold">{s.title}</legend>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {CHOICE.filter((c) => c.title === s.title).map((c) => <Field key={c.key} label={c.label}><Select ariaLabel={c.label} disabled={closed} value={str(c.key)} onChange={(v) => set(c.key, v || null)} options={[{ value: '', label: 'Not filled in' }, ...Object.entries(c.options).map(([value, label]) => ({ value, label }))]} /></Field>)}
                {s.keys.map(([k, label, type]) => <Field key={k} label={label} className={type === 'long' ? 'sm:col-span-2 lg:col-span-3' : ''}>{type === 'long' ? <textarea className={inputCls} rows={2} value={str(k)} onChange={(x) => set(k, x.target.value)} /> : <input type={type === 'date' ? 'date' : 'text'} inputMode={type === 'number' ? 'decimal' : undefined} className={inputCls} value={str(k)} onChange={(x) => { const v = x.target.value; if (type !== 'number') set(k, v); else if (/^\d*\.?\d*$/.test(v)) set(k, v === '' ? null : v.endsWith('.') ? v : Number(v)) }} />}</Field>)}
                {YESNO.filter((c) => c.title === s.title).map((c) => <Field key={c.key} label={c.label}><Select ariaLabel={c.label} disabled={closed} value={form[c.key] === true ? 'yes' : form[c.key] === false ? 'no' : ''} onChange={(v) => set(c.key, v === '' ? null : v === 'yes')} options={[{ value: '', label: 'Not filled in' }, { value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} /></Field>)}
              </div></fieldset>))}
        </fieldset>
        <Problem error={save.error ?? sent.error} />
        <div className="sticky -bottom-6 -mx-6 flex flex-wrap items-center gap-2 border-t border-line bg-white px-6 py-4">
          {!closed && <Button disabled={!dirty || save.isPending || desc.trim().length < 10} onClick={() => void submit()}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
          <Button variant="ghost" disabled={dirty} title={dirty ? 'Save first' : undefined} onClick={() => void openFile(`/equipment/incidents/${e.id}/form.pdf`)}><Printer size={15} /> Print the answers</Button>
          {!closed && <Button variant="ghost" disabled={dirty} title={dirty ? 'Save first' : undefined} onClick={() => setSending({ sentOn: istDate(), reference: '' })}>We have sent it</Button>}
          {dirty && !closed && <span className="text-xs text-muted">Save before you print it or mark it as sent.</span>}
        </div>
      </div>
      {sending && <Modal title="When was it sent?" onClose={() => setSending(null)}><form className="space-y-4" onSubmit={(x) => { x.preventDefault(); sent.mutate({ path: `/equipment/incidents/${e.id}/sent`, body: sending }) }}><Field label="Sent on" required><input type="date" max={istDate()} min={e.eventOn} className={inputCls} value={sending.sentOn} onChange={(x) => setSending({ ...sending, sentOn: x.target.value })} /></Field><Field label="Reference you were given"><input className={inputCls} value={sending.reference} onChange={(x) => setSending({ ...sending, reference: x.target.value })} /></Field><p className="text-sm text-muted">After this the report can no longer be changed here.</p><Problem error={sent.error} /><Button type="submit" className="w-full" disabled={!sending.sentOn || sent.isPending}>Mark as sent</Button></form></Modal>}
    </Modal>
  )
}

function Opened({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['equipment', 'incident', id], queryFn: () => api<Full>(`/equipment/incidents/${id}`) })
  return q.data ? <FormEditor key={q.data.status} e={q.data} onClose={onClose} /> : <Modal title="Device incident" onClose={onClose}><Load q={q} what="This report" /></Modal>
}

export default function Incidents() {
  const { canStart } = useAuth()
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const q = useOlder<Row>(['equipment', 'incidents'], '/equipment/incidents', 200)
  const add = canStart('equipment') ? <Button variant="ghost" onClick={() => setAdding(true)}><Plus size={16} /> Record an incident</Button> : undefined
  return (
    <>
      <Toolbar><p className="mr-auto text-sm text-muted">Harm that a device caused or could have caused, and faults its maker should know about.</p><DownloadButton path="/equipment/incidents.csv" name="device-incidents.csv">Spreadsheet</DownloadButton>{add}</Toolbar>
      {q.isLoading ? <Loading /> : q.error ? <LoadError error={q.error} retry={() => void q.refetch()} what="The incidents" /> : (
        <Table label="Device incidents" minWidth={760} head={['Number', 'Date', 'Device', 'What happened', 'Report']} empty={!q.data?.length && <Empty>No incidents recorded. Record one here when a device harms somebody, nearly does, or has a defect.</Empty>}>
          {q.data?.map((r) => <tr key={r.id} className={rowCls} onClick={() => setOpen(r.id)}><td><button className="font-semibold text-brand-700 hover:underline" onClick={(x) => { x.stopPropagation(); setOpen(r.id) }}>{r.eventNo}</button></td><td className="whitespace-nowrap">{fmtDate(r.eventOn)}</td><td>{r.device ?? '-'}</td><td className="max-w-80"><p className="line-clamp-2">{r.description}</p><p className="mt-1 flex gap-1.5"><Pill className={PILL.plain}>{KIND[r.eventKind].split(':')[0]}</Pill>{r.serious && <Pill className={PILL.bad}>Serious</Pill>}</p></td><td>{r.status === 'SENT' ? <Pill className={PILL.good}>Sent {fmtDate(r.sentOn)}</Pill> : <Pill className={PILL.warn}>Not sent</Pill>}</td></tr>)}
        </Table>)}
      {q.older}
      {adding && <New onClose={() => setAdding(false)} onMade={(id) => { setAdding(false); setOpen(id) }} />}
      {open && <Opened id={open} onClose={() => setOpen(null)} />}
    </>
  )
}
