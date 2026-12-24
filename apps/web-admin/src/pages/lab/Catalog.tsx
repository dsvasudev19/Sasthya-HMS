import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Empty, Load, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, numCls, SearchBox, Table, toast, Toolbar } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import type { LabRange, LabTest } from '../../lib/types'

type SampleType = 'BLOOD' | 'URINE' | 'STOOL' | 'SWAB' | 'OTHER'
const SAMPLES: { value: SampleType; label: string }[] = [{ value: 'BLOOD', label: 'Blood' }, { value: 'URINE', label: 'Urine' }, { value: 'STOOL', label: 'Stool' }, { value: 'SWAB', label: 'Swab' }, { value: 'OTHER', label: 'Other' }]
const LIMITS = [['refLow', 'Normal from'], ['refHigh', 'Normal to'], ['critLow', 'Critical at or below'], ['critHigh', 'Critical at or above']] as const
type LimitKey = (typeof LIMITS)[number][0]
type LimitText = Record<LimitKey, string>
const NO_LIMITS: LimitText = { refLow: '', refHigh: '', critLow: '', critHigh: '' }

const limitText = (l: Partial<Record<LimitKey, string | null>>): LimitText => ({ refLow: l.refLow ?? '', refHigh: l.refHigh ?? '', critLow: l.critLow ?? '', critHigh: l.critHigh ?? '' })
const limitBody = (l: LimitText) => Object.fromEntries(LIMITS.map(([k]) => [k, l[k].trim() === '' ? null : Number(l[k])]))
const badNumber = (l: LimitText) => LIMITS.some(([k]) => l[k].trim() !== '' && !Number.isFinite(Number(l[k])))
const onlyNumber = (s: string) => s.replace(/[^\d.-]/g, '')

function LimitFields({ value, onChange, critHint }: { value: LimitText; onChange: (l: LimitText) => void; critHint?: string }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {LIMITS.map(([k, label]) => <Field key={k} label={label}><input className={inputCls} inputMode="decimal" value={value[k]} placeholder={k.startsWith('crit') ? critHint : undefined} onChange={(e) => onChange({ ...value, [k]: onlyNumber(e.target.value) })} /></Field>)}
    </div>
  )
}

interface Band { key: number; sex: 'ANY' | 'MALE' | 'FEMALE'; ageUnit: LabRange['ageUnit']; ageFrom: string; ageTo: string; limits: LimitText }
let seq = 0
const newBand = (): Band => ({ key: ++seq, sex: 'ANY', ageUnit: 'YEARS', ageFrom: '', ageTo: '', limits: NO_LIMITS })
const toBand = (r: LabRange): Band => ({ key: ++seq, sex: r.sex === 'MALE' || r.sex === 'FEMALE' ? r.sex : 'ANY', ageUnit: r.ageUnit, ageFrom: r.ageFrom?.toString() ?? '', ageTo: r.ageTo?.toString() ?? '', limits: limitText(r) })

/** Price and limits of one test. Orders already placed keep the limits they were placed with. */
function EditTestModal({ test, onClose }: { test: LabTest; onClose: () => void }) {
  const qc = useQueryClient()
  const [price, setPrice] = useState(String(test.pricePaise / 100))
  const [limits, setLimits] = useState(() => limitText(test)), [delta, setDelta] = useState(test.deltaPercent?.toString() ?? '')
  const [bands, setBands] = useState(() => test.ranges.map(toBand))
  const [touched, setTouched] = useState(false)
  const setBand = (key: number, p: Partial<Band>) => { setTouched(true); setBands((bs) => bs.map((b) => (b.key === key ? { ...b, ...p } : b))) }
  const limitsChanged = LIMITS.some(([k]) => limits[k] !== (test[k] ?? ''))
  const save = useMutation({
    mutationFn: async () => {
      await api(`/lab/tests/${test.id}`, { method: 'PATCH', body: JSON.stringify({ pricePaise: Math.round(Number(price) * 100), deltaPercent: delta === '' ? null : Number(delta), ...(limitsChanged ? limitBody(limits) : {}) }) })
      if (touched) await api(`/lab/tests/${test.id}/ranges`, { method: 'PUT', body: JSON.stringify({ ranges: bands.map((b) => ({ sex: b.sex === 'ANY' ? null : b.sex, ageUnit: b.ageUnit, ageFrom: b.ageFrom === '' ? null : Number(b.ageFrom), ageTo: b.ageTo === '' ? null : Number(b.ageTo), ...limitBody(b.limits) })) }) })
    },
    onSuccess: () => { toast(`${test.name} saved`); onClose() },
    onSettled: () => qc.invalidateQueries({ queryKey: ['lab-tests'] }),
  })
  return (
    <Modal title={test.name} onClose={onClose} size="lg">
      <div className="space-y-5">
        <div className="max-w-48"><Field label="Price (₹)"><input className={inputCls} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ''))} autoFocus /></Field></div>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Limits for everyone{test.unit ? ` (${test.unit})` : ''}</h3>
          <LimitFields value={limits} onChange={setLimits} />
          <p className="text-xs text-muted">A result at or beyond a critical limit alerts the doctor and the laboratory. A change applies to new orders.</p>
        </section>
        <div className="max-w-md"><Field label="Point out a change of more than (%)" hint="Compared with the patient's last result. Your laboratory decides; empty points out nothing."><input className={`${inputCls} !w-28`} inputMode="numeric" value={delta} onChange={(e) => setDelta(e.target.value.replace(/\D/g, '').slice(0, 4))} /></Field></div>
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Ranges by sex and age (optional)</h3>
          <p className="text-xs text-muted">Swasthya supplies none: enter only ranges your laboratory has approved. Ages are completed years, months or days, both ends included. A patient who fits no row, or whose sex or age is not recorded, is judged by the limits above.</p>
          {bands.map((b, i) => (
            <div key={b.key} className="space-y-3 rounded-xl bg-surface p-3 ring-1 ring-line">
              <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[1fr_1fr_1fr_1fr_auto]">
                <Field label="Sex"><Select value={b.sex} onChange={(sex) => setBand(b.key, { sex })} options={[{ value: 'ANY', label: 'Any' }, { value: 'FEMALE', label: 'Female' }, { value: 'MALE', label: 'Male' }]} /></Field>
                <Field label="Age from"><input className={inputCls} inputMode="numeric" value={b.ageFrom} onChange={(e) => setBand(b.key, { ageFrom: e.target.value.replace(/\D/g, '') })} /></Field>
                <Field label="Age to"><input className={inputCls} inputMode="numeric" value={b.ageTo} onChange={(e) => setBand(b.key, { ageTo: e.target.value.replace(/\D/g, '') })} /></Field>
                <Field label="Counted in"><Select value={b.ageUnit} onChange={(ageUnit) => setBand(b.key, { ageUnit })} options={[{ value: 'YEARS', label: 'Years' }, { value: 'MONTHS', label: 'Months' }, { value: 'DAYS', label: 'Days' }]} /></Field>
                <button type="button" onClick={() => { setTouched(true); setBands((bs) => bs.filter((x) => x.key !== b.key)) }} className="grid size-10 place-items-center rounded-xl text-muted transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-200" aria-label={`Remove range ${i + 1}`}><Trash2 size={16} /></button>
              </div>
              <LimitFields value={b.limits} onChange={(l) => setBand(b.key, { limits: l })} critHint="As above" />
            </div>
          ))}
          <Button variant="ghost" className="!py-2" onClick={() => { setTouched(true); setBands((bs) => [...bs, newBand()]) }}><Plus size={15} /> Add a range</Button>
        </section>
        <Problem error={save.error} />
        <Button className="w-full" disabled={(delta !== '' && !(Number(delta) >= 1 && Number(delta) <= 1000)) || !(Number(price) >= 0) || price === '' || badNumber(limits) || bands.some((b) => badNumber(b.limits)) || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save test'}</Button>
      </div>
    </Modal>
  )
}

function NewTestModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: '', code: '', department: 'Biochemistry', method: '', price: '', unit: '', turnaroundHours: '4' })
  const [sampleType, setSampleType] = useState<SampleType>('BLOOD')
  const [limits, setLimits] = useState(NO_LIMITS)
  const create = useMutation({
    mutationFn: () => api<LabTest>('/lab/tests', {
      method: 'POST',
      body: JSON.stringify({
        name: f.name.trim(), code: f.code.trim().toUpperCase(), department: f.department.trim() || undefined, sampleType, method: f.method.trim() || undefined,
        pricePaise: Math.round(Number(f.price) * 100), unit: f.unit.trim() || undefined, ...limitBody(limits), turnaroundHours: Number(f.turnaroundHours) || 4,
      }),
    }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['lab-tests'] }); onClose() },
  })
  const codeOk = /^[A-Za-z0-9_]{2,20}$/.test(f.code.trim())
  const text = (k: keyof typeof f, label: string, placeholder?: string) => <Field label={label}><input className={inputCls} placeholder={placeholder} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>
  return (
    <Modal title="Add a lab test" onClose={onClose} size="lg">
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">{text('name', 'Test name', 'Serum potassium')}{text('code', 'Code (letters, digits, _)', 'POTASSIUM')}</div>
        {f.code !== '' && !codeOk && <p className="text-xs text-red-600">Use 2 to 20 letters, digits or underscores.</p>}
        <div className="grid gap-3 sm:grid-cols-2">{text('department', 'Department')}<Field label="Sample"><Select value={sampleType} onChange={setSampleType} options={SAMPLES} /></Field></div>
        <div className="grid gap-3 sm:grid-cols-2">{text('method', 'Method (optional)')}{text('unit', 'Unit (leave empty for results in words)', 'mg/dL')}</div>
        <LimitFields value={limits} onChange={setLimits} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Price (₹)"><input className={inputCls} inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label="Turnaround (hours)"><input className={inputCls} inputMode="numeric" value={f.turnaroundHours} onChange={(e) => setF({ ...f, turnaroundHours: e.target.value.replace(/\D/g, '') })} /></Field>
        </div>
        <Problem error={create.error} />
        <Button className="mt-2 w-full" disabled={f.name.trim().length < 2 || !codeOk || !(Number(f.price) > 0) || badNumber(limits) || create.isPending} onClick={() => create.mutate()}>{create.isPending ? 'Adding…' : 'Add test'}</Button>
      </div>
    </Modal>
  )
}

const range = (t: LabTest) => (t.refLow === null && t.refHigh === null ? 'In words' : t.refLow === null ? `up to ${t.refHigh}` : t.refHigh === null ? `from ${t.refLow}` : `${t.refLow} - ${t.refHigh}`)

export default function Catalog() {
  const { can } = useAuth()
  const mayEdit = can('lab:catalogue')
  const [edit, setEdit] = useState<LabTest | null>(null)
  const [adding, setAdding] = useState(false)
  const [text, setText] = useState('')
  const q = useQuery({ queryKey: ['lab-tests'], queryFn: () => api<LabTest[]>('/lab/tests') })
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  return (
    <>
      <Toolbar><SearchBox value={text} onChange={setText} label="Find a test" placeholder="Test, code or department" className="w-full sm:w-80" />{mayEdit && <Button variant="ghost" className="ml-auto" onClick={() => setAdding(true)}><Plus size={16} /> Add a test</Button>}</Toolbar>
      <Load q={q} what="The test list">{(all) => {
        const rows = all.filter((t) => words.every((w) => `${t.name} ${t.code} ${t.department ?? ''}`.toLowerCase().includes(w)))
        return (
          <Table label="Lab tests" minWidth={820} head={['Test', 'Sample', 'Normal range', 'Critical', { label: 'Report in', right: true }, { label: 'Price', right: true }, { label: '', sr: 'Action' }]} empty={rows.length === 0 ? <Empty>{all.length ? `No test matches “${text.trim()}”.` : 'No tests yet. Add the ones your laboratory runs.'}</Empty> : undefined}>
            {rows.map((t) => (
              <tr key={t.id}>
                <td><b className="font-semibold">{t.name}</b><span className="block text-xs text-muted">{[t.code, t.department, t.method].filter(Boolean).join(' · ')}</span></td>
                <td>{SAMPLES.find((x) => x.value === t.sampleType)?.label ?? t.sampleType}</td>
                <td>{range(t)} {t.unit ?? ''}{t.ranges.length > 0 && <span className="block text-xs text-muted">and {t.ranges.length} by sex or age</span>}</td>
                <td>{[t.critLow !== null && `${t.critLow} or less`, t.critHigh !== null && `${t.critHigh} or more`].filter(Boolean).join(', ') || <span className="text-muted">{t.refLow === null && t.refHigh === null ? '-' : 'Not set: nobody is alerted'}</span>}</td>
                <td className={numCls}>{t.turnaroundHours ? `${t.turnaroundHours} h` : '-'}</td>
                <td className={numCls}>{rupees(t.pricePaise)}</td>
                <td className="text-right">{mayEdit && <Button type="button" size="sm" variant="quiet" onClick={() => setEdit(t)} aria-label={`Change ${t.name}`}>Change</Button>}</td>
              </tr>
            ))}
          </Table>
        )
      }}</Load>
      {edit && <EditTestModal test={edit} onClose={() => setEdit(null)} />}
      {adding && <NewTestModal onClose={() => setAdding(false)} />}
    </>
  )
}
