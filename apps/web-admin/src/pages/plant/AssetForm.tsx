import { ASSET_CATEGORIES } from '@hms/contracts'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import Select from '../../components/Select'
import { MoneyInput, Problem, toPaise } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import type { Asset, Overview } from './equipment'
import { useSend } from './parts'

const TEXT = ['make', 'model', 'serialNo', 'udi', 'licenceNo', 'department', 'location', 'supplier', 'supplierPhone', 'purchasedOn', 'installedOn', 'warrantyUntil', 'contractWith', 'contractPhone', 'contractFrom', 'contractUntil', 'notes'] as const
type Text = (typeof TEXT)[number]

export function AssetForm({ asset: a, onClose, onSaved }: { asset?: Asset; onClose: () => void; onSaved?: (a: Asset) => void }) {
  const [t, setT] = useState(() => Object.fromEntries(TEXT.map((k) => [k, a?.[k] ?? ''])) as Record<Text, string>)
  const [f, setF] = useState({ name: a?.name ?? '', category: a?.category ?? 'OTHER', riskClass: a?.riskClass ?? '', theatreId: a?.theatreId ?? '', stopsTheatre: a?.stopsTheatre ?? false, contractKind: a?.contractKind ?? 'NONE', cost: a?.costPaise ? String(a.costPaise / 100) : '', contract: a?.contractPaise ? String(a.contractPaise / 100) : '' })
  const o = useQuery({ queryKey: ['equipment', 'overview'], queryFn: () => api<Overview>('/equipment/overview') })
  const save = useSend<Asset>('equipment', { said: a ? 'Saved' : (r) => `Added as ${r.assetNo}`, done: (r) => { onClose(); onSaved?.(r) } })
  const box = (k: Text, label: string, o2: { type?: string; hint?: string; placeholder?: string } = {}) => <Field label={label} hint={o2.hint}><input type={o2.type ?? 'text'} className={inputCls} placeholder={o2.placeholder} value={t[k]} onChange={(e) => setT({ ...t, [k]: e.target.value })} /></Field>
  const submit = () => save.mutate({ path: a ? `/equipment/assets/${a.id}` : '/equipment/assets', method: a ? 'PATCH' : 'POST', body: { ...t, name: f.name, category: f.category, riskClass: f.riskClass || null, theatreId: f.theatreId || null, stopsTheatre: !!f.theatreId && f.stopsTheatre, contractKind: f.contractKind, costPaise: f.cost ? toPaise(f.cost) : null, contractPaise: f.contract && f.contractKind !== 'NONE' ? toPaise(f.contract) : null, ...(f.contractKind === 'NONE' ? { contractFrom: null, contractUntil: null } : {}) } })
  return (
    <Modal title={a ? `Change ${a.name}` : 'Add equipment'} onClose={onClose} size="lg">
      <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" required><input className={inputCls} autoFocus={!a} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Anaesthesia workstation" /></Field>
          <Field label="Category"><Select ariaLabel="Category" value={f.category} onChange={(category) => setF({ ...f, category })} options={Object.entries(ASSET_CATEGORIES).map(([value, label]) => ({ value, label }))} /></Field>
          {box('make', 'Make')}{box('model', 'Model')}{box('serialNo', 'Serial number')}
          {box('department', 'Department', { placeholder: 'Theatre' })}{box('location', 'Room or place', { placeholder: 'OT 1' })}
          {!!o.data?.theatres.length && <Field label="Belongs to a theatre"><Select ariaLabel="Theatre" value={f.theatreId} onChange={(theatreId) => setF({ ...f, theatreId })} options={[{ value: '', label: 'No' }, ...o.data.theatres.map((x) => ({ value: x.id, label: x.name }))]} /></Field>}
        </div>
        {f.theatreId && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4" checked={f.stopsTheatre} onChange={(e) => setF({ ...f, stopsTheatre: e.target.checked })} /><span>The theatre cannot work without it. While it is out of order, starting an operation there asks for a reason.</span></label>}
        <fieldset className="grid gap-3 sm:grid-cols-2"><legend className="mb-2 font-semibold">Purchase and warranty</legend>
          <Field label="Price paid (₹)"><MoneyInput value={f.cost} onChange={(cost) => setF({ ...f, cost })} /></Field>{box('supplier', 'Supplier')}{box('supplierPhone', "Supplier's phone")}
          {box('purchasedOn', 'Bought on', { type: 'date' })}{box('installedOn', 'Installed on', { type: 'date' })}{box('warrantyUntil', 'Warranty until', { type: 'date' })}
        </fieldset>
        <fieldset className="grid gap-3 sm:grid-cols-2"><legend className="mb-2 font-semibold">Maintenance contract</legend>
          <Field label="Kind"><Select ariaLabel="Kind of contract" value={f.contractKind} onChange={(contractKind) => setF({ ...f, contractKind })} options={[{ value: 'NONE', label: 'No contract' }, { value: 'AMC', label: 'AMC', hint: 'Labour only' }, { value: 'CMC', label: 'CMC', hint: 'Labour and parts' }]} /></Field>
          {f.contractKind !== 'NONE' && <>{box('contractWith', 'Service company')}{box('contractPhone', 'Phone to call')}<Field label="Price for the whole contract (₹)"><MoneyInput value={f.contract} onChange={(contract) => setF({ ...f, contract })} /></Field>{box('contractFrom', 'From', { type: 'date' })}<Field label="Until" required><input type="date" className={inputCls} value={t.contractUntil} onChange={(e) => setT({ ...t, contractUntil: e.target.value })} /></Field></>}
        </fieldset>
        <details open={!!(a?.udi || a?.riskClass || a?.licenceNo)}><summary className="cursor-pointer text-sm font-semibold text-brand-700">From the maker's label (needed for a device incident report)</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">{box('udi', 'UDI')}{box('licenceNo', 'Licence number')}<Field label="Risk class"><Select ariaLabel="Risk class" value={f.riskClass} onChange={(riskClass) => setF({ ...f, riskClass })} options={[{ value: '', label: 'Not known' }, { value: 'A', label: 'A, low' }, { value: 'B', label: 'B, low to moderate' }, { value: 'C', label: 'C, moderate to high' }, { value: 'D', label: 'D, high' }]} /></Field></div></details>
        <Field label="Notes"><textarea className={inputCls} rows={2} value={t.notes} onChange={(e) => setT({ ...t, notes: e.target.value })} /></Field>
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={f.name.trim().length < 2 || (f.contractKind !== 'NONE' && !t.contractUntil) || save.isPending}>{save.isPending ? 'Saving…' : a ? 'Save' : 'Add equipment'}</Button></div>
      </form>
    </Modal>
  )
}
