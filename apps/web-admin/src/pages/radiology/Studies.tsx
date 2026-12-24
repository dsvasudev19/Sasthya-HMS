import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MODALITIES, type Modality } from '@hms/contracts'
import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Empty, LoadError, Loading, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import type { Study } from '../../lib/imaging'

function Form({ s, onClose }: { s: Study | null; onClose: () => void }) {
  const qc = useQueryClient(), { me } = useAuth()
  const [f, setF] = useState({ code: s?.code ?? '', name: s?.name ?? '', modality: s?.modality ?? ('DX' as Modality), bodyPart: s?.bodyPart ?? '', price: s ? String(s.pricePaise / 100) : '', preparation: s?.preparation ?? '', contrast: s?.contrast ?? false, obstetric: s?.obstetric ?? false, minutes: String(s?.durationMinutes ?? 15), hours: String(s?.turnaroundHours ?? 24), template: s?.template ?? '', branchId: s?.branchId ?? 'ALL', active: s?.active ?? true })
  const save = useMutation({
    mutationFn: () => api(s ? `/radiology/studies/${s.id}` : '/radiology/studies', { method: s ? 'PATCH' : 'POST', body: JSON.stringify({ ...(s ? { active: f.active } : { code: f.code }), name: f.name, modality: f.modality, bodyPart: f.bodyPart || null, pricePaise: Math.round(Number(f.price || 0) * 100), preparation: f.preparation || null, contrast: f.contrast, obstetric: f.modality === 'US' && f.obstetric, durationMinutes: Number(f.minutes), turnaroundHours: Number(f.hours), template: f.template || null, branchId: f.branchId === 'ALL' ? null : f.branchId }) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['scan-studies'] }); void qc.invalidateQueries({ queryKey: ['scan-studies-all'] }); onClose() },
  })
  const tick = (k: 'contrast' | 'obstetric' | 'active', label: string) => <label className="flex min-h-10 items-center gap-2.5 text-sm font-medium"><input type="checkbox" className="size-4 accent-brand-700" checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} />{label}</label>
  return (
    <Modal title={s ? `Change ${s.name}` : 'Add a scan'} onClose={onClose} size="lg">
      <form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} placeholder="X-ray chest PA" autoFocus /></Field>
          <Field label="Short code"><input className={inputCls} disabled={!!s} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') })} maxLength={20} placeholder="XCHEST" /></Field>
          <Field label="Kind"><Select value={f.modality} onChange={(modality) => setF({ ...f, modality })} options={Object.entries(MODALITIES).map(([value, label]) => ({ value: value as Modality, label }))} /></Field>
          <Field label="Body part"><input className={inputCls} value={f.bodyPart} onChange={(e) => setF({ ...f, bodyPart: e.target.value })} maxLength={60} /></Field>
          <Field label="Price (₹)"><input className={inputCls} inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label="Takes (minutes)"><input className={inputCls} inputMode="numeric" value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Report expected within (hours)"><input className={inputCls} inputMode="numeric" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value.replace(/\D/g, '') })} /></Field>
          {(me?.branches.length ?? 0) > 1 && <Field label="Offered at"><Select value={f.branchId} onChange={(branchId) => setF({ ...f, branchId })} options={[{ value: 'ALL', label: 'Every branch' }, ...me!.branches.map((b) => ({ value: b.id, label: b.name }))]} /></Field>}
        </div>
        {tick('contrast', 'Contrast is given')}{f.modality === 'US' && tick('obstetric', 'Ultrasound of a pregnancy (Form F is needed)')}{s && tick('active', 'Can be ordered')}
        <Field label="What the patient has to do before"><textarea className={inputCls} rows={2} value={f.preparation} onChange={(e) => setF({ ...f, preparation: e.target.value })} maxLength={1000} placeholder="Nothing to eat for 6 hours" /></Field>
        <Field label="Report template"><textarea className={inputCls} rows={5} value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })} maxLength={5000} placeholder={'Lungs:\nHeart:\nBones:'} /></Field>
        {f.obstetric && <p className="text-sm text-amber-800">A template for this scan cannot have a line for the sex of the foetus.</p>}
        <Problem error={save.error} /><Button type="submit" className="w-full" disabled={f.name.trim().length < 2 || f.code.length < 2 || !Number(f.minutes) || !Number(f.hours) || save.isPending}>Save</Button>
      </form>
    </Modal>
  )
}

export default function Studies() {
  const { can } = useAuth(), edit = can('radiology:catalogue')
  const [open, setOpen] = useState<Study | null | undefined>(undefined)
  const { data, error, refetch } = useQuery({ queryKey: ['scan-studies-all'], queryFn: () => api<Study[]>('/radiology/studies?all=true') })
  if (error) return <LoadError error={error} retry={() => void refetch()} what="The list of scans" />
  if (!data) return <Loading />
  return (
    <div className="space-y-4">
      {edit && <Button onClick={() => setOpen(null)}><Plus size={16} /> Add a scan</Button>}
      {data.length === 0 ? <Empty>No scans yet. Add what this hospital offers, with its price.</Empty> : <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[640px] text-left text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{['Scan', 'Kind', 'Price', 'Time', 'Report within', ''].map((h) => <th key={h} className="px-4 py-3">{h || <span className="sr-only">Change</span>}</th>)}</tr></thead>
        <tbody className="divide-y divide-line">{data.map((s) => <tr key={s.id} className={s.active ? undefined : 'text-muted'}><td className="px-4 py-3"><b className="font-semibold">{s.name}</b><div className="text-xs text-muted">{[s.code, s.contrast && 'contrast', s.obstetric && 'Form F', !s.active && 'not offered now'].filter(Boolean).join(' · ')}</div></td><td className="px-4 py-3">{MODALITIES[s.modality]}</td><td className="px-4 py-3">{s.pricePaise ? rupees(s.pricePaise) : <span className="font-semibold text-amber-700">No price</span>}</td><td className="px-4 py-3">{s.durationMinutes} min</td><td className="px-4 py-3">{s.turnaroundHours} h</td><td className="px-4 py-3 text-right">{edit && <button type="button" className="rounded-full p-2 text-muted hover:bg-surface hover:text-ink" aria-label={`Change ${s.name}`} onClick={() => setOpen(s)}><Pencil size={15} /></button>}</td></tr>)}</tbody></table></div>}
      {open !== undefined && <Form s={open} onClose={() => setOpen(undefined)} />}
    </div>
  )
}
