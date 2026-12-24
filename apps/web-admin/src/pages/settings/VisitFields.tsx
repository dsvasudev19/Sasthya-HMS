import { VISIT_FIELD_KINDS, type VisitFieldKind } from '@hms/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import Select from '../../components/Select'
import { Empty, Load, Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, RowMenu, Table, toast } from '../../components/ui'
import { api } from '../../lib/api'
import { SPECIALITIES } from '../../lib/clinicalTemplates'
import type { FieldDef } from '../../lib/visitDraft'

const num = (t: string) => (t.trim() === '' ? null : Number(t))
function FieldForm({ f: had, at, onClose }: { f?: FieldDef; at: number; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ specialty: had?.specialty ?? '', other: '', label: had?.label ?? '', kind: had?.kind ?? ('NUMBER' as VisitFieldKind), unit: had?.unit ?? '', options: had?.options.join('\n') ?? '', min: had?.min?.toString() ?? '', max: had?.max?.toString() ?? '', position: String(had?.position ?? at) })
  const specialty = f.specialty === 'OTHER' ? f.other.trim() : f.specialty, options = f.options.split('\n').map((x) => x.trim()).filter(Boolean)
  const save = useMutation({
    mutationFn: () => api(had ? `/clinical/fields/${had.id}` : '/clinical/fields', { method: had ? 'PATCH' : 'POST', body: JSON.stringify({ ...(had ? {} : { specialty, kind: f.kind }), label: f.label, position: Number(f.position) || 0, ...(f.kind === 'NUMBER' ? { unit: f.unit || null, min: num(f.min), max: num(f.max) } : {}), ...(f.kind === 'CHOICE' ? { options } : {}) }) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['visit-fields'] }); toast('Saved'); onClose() },
  })
  const digits = (v: string) => v.replace(/[^\d.-]/g, '')
  return (
    <Modal title={had ? `Change “${had.label}”` : 'Add a field'} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      {!had && <Field label="Speciality" required><Select ariaLabel="Speciality" value={f.specialty} placeholder="Choose" onChange={(v) => setF({ ...f, specialty: v })} options={[...SPECIALITIES.map((value) => ({ value, label: value })), { value: 'OTHER', label: 'Another one' }]} /></Field>}
      {f.specialty === 'OTHER' && <Field label="Which speciality" required><input className={inputCls} maxLength={60} value={f.other} onChange={(e) => setF({ ...f, other: e.target.value })} /></Field>}
      <Field label="Name of the field" required hint={had ? 'Notes already written keep the old name.' : undefined}><input className={inputCls} maxLength={60} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
      {!had && <Field label="Kind of answer" hint="This cannot be changed later."><Select ariaLabel="Kind of answer" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={(Object.keys(VISIT_FIELD_KINDS) as VisitFieldKind[]).map((value) => ({ value, label: VISIT_FIELD_KINDS[value] }))} /></Field>}
      {f.kind === 'NUMBER' && <div className="grid gap-3 sm:grid-cols-3"><Field label="Unit"><input className={inputCls} maxLength={20} value={f.unit} placeholder="cm" onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field><Field label="Lowest possible"><input className={inputCls} inputMode="decimal" value={f.min} onChange={(e) => setF({ ...f, min: digits(e.target.value) })} /></Field><Field label="Highest possible"><input className={inputCls} inputMode="decimal" value={f.max} onChange={(e) => setF({ ...f, max: digits(e.target.value) })} /></Field></div>}
      {f.kind === 'NUMBER' && <p className="text-xs text-muted">Outside these limits an entry is refused as a typing mistake. They are not a normal range.</p>}
      {f.kind === 'CHOICE' && <Field label="Answers to choose from" required hint="One on each line"><textarea className={inputCls} rows={4} value={f.options} onChange={(e) => setF({ ...f, options: e.target.value })} /></Field>}
      <Field label="Place in the list"><input className={inputCls} inputMode="numeric" value={f.position} onChange={(e) => setF({ ...f, position: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></Field>
      <Problem error={save.error} /><Button type="submit" className="w-full" disabled={specialty.length < 2 || !f.label.trim() || (f.kind === 'CHOICE' && options.length < 2) || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
    </form></Modal>
  )
}

/** The hospital's own fields in the visit note, by speciality. */
export default function VisitFields() {
  const qc = useQueryClient(), q = useQuery({ queryKey: ['visit-fields'], queryFn: () => api<FieldDef[]>('/clinical/fields') }), [open, setOpen] = useState<FieldDef | 'new' | null>(null)
  const flip = useMutation({ mutationFn: (f: FieldDef) => api(`/clinical/fields/${f.id}`, { method: 'PATCH', body: JSON.stringify({ active: !f.active }) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['visit-fields'] }); toast('Saved') }, onError: (e) => toast(e.message, 'bad') })
  const add = <Button onClick={() => setOpen('new')}><Plus size={15} /> Add a field</Button>
  return (
    <div className="max-w-5xl space-y-4">
      <p className="text-sm text-muted">Doctors see the fields of their own speciality in the visit note and can open another. What is filled in is signed, corrected and printed with the note, and numbers can be followed from visit to visit.</p>
      <Load q={q} what="The fields">{(all) => <>
        {all.length > 0 && <div className="flex justify-end">{add}</div>}
        {all.length === 0 ? <Empty action={add}>No fields yet. Add what your doctors write down at every visit, such as the height of the uterus or the eye pressure.</Empty> : (
          <Table label="Fields of the visit note" minWidth={640} head={['Speciality', 'Field', 'Kind', 'Details', { label: '', sr: 'Actions' }]}>{all.map((f) => (
            <tr key={f.id} className={f.active ? '' : 'text-muted'}><td>{f.specialty}</td><td className="font-semibold">{f.label}{!f.active && <Pill className="ml-2 bg-surface text-muted ring-1 ring-line">Switched off</Pill>}</td><td>{VISIT_FIELD_KINDS[f.kind]}</td>
              <td className="text-sm">{f.kind === 'CHOICE' ? f.options.join(', ') : [f.unit, f.min !== null && `from ${f.min}`, f.max !== null && `up to ${f.max}`].filter(Boolean).join(', ') || '-'}</td>
              <td className="text-right"><RowMenu label={`Actions for ${f.label}`} items={[{ label: 'Change', onSelect: () => setOpen(f) }, { label: f.active ? 'Switch off' : 'Switch on', onSelect: () => flip.mutate(f) }]} /></td></tr>
          ))}</Table>)}
      </>}</Load>
      {open && <FieldForm f={open === 'new' ? undefined : open} at={(q.data?.length ?? 0) * 10} onClose={() => setOpen(null)} />}
    </div>
  )
}
