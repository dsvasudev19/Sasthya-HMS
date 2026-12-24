import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Empty, FormError, Loading, LoadError, Pill } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { PAYER_KIND, type ChecklistItem, type Payer } from '../../lib/payers'

function PayerModal({ payer, onClose }: { payer?: Payer; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: payer?.name ?? '', kind: payer?.kind ?? 'INSURER', creditDays: String(payer?.creditDays ?? 30), queryDays: payer?.queryDays === null || payer === undefined ? '' : String(payer.queryDays), contactEmail: payer?.contactEmail ?? '', contactPhone: payer?.contactPhone ?? '', active: payer?.active ?? true })
  const [list, setList] = useState<ChecklistItem[]>(payer?.checklist ?? [])
  const save = useMutation({
    mutationFn: () => payer
      ? api(`/insurance/payers/${payer.id}`, { method: 'PATCH', body: JSON.stringify({ name: f.name.trim(), creditDays: Number(f.creditDays), queryDays: f.queryDays === '' ? null : Number(f.queryDays), contactEmail: f.contactEmail.trim() || null, contactPhone: f.contactPhone.trim() || null, active: f.active, checklist: list.filter((c) => c.label.trim().length > 1) }) })
      : api('/insurance/payers', { method: 'POST', body: JSON.stringify({ name: f.name.trim(), kind: f.kind, creditDays: Number(f.creditDays), queryDays: f.queryDays === '' ? undefined : Number(f.queryDays), contactEmail: f.contactEmail.trim() || undefined, contactPhone: f.contactPhone.trim() || undefined }) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['payers'] }); void qc.invalidateQueries({ queryKey: ['companies'] }); onClose() },
  })
  const row = (i: number, p: Partial<ChecklistItem>) => setList(list.map((x, j) => (j === i ? { ...x, ...p } : x)))
  return (
    <Modal title={payer ? payer.name : 'Add an insurer or TPA'} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><input className={inputCls} autoFocus={!payer} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Type">{payer ? <input className={inputCls} disabled value={PAYER_KIND[payer.kind]} /> : <Select ariaLabel="Type" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={(['INSURER', 'TPA', 'GOVERNMENT'] as const).map((value) => ({ value, label: PAYER_KIND[value] }))} />}</Field>
          <Field label="Pays within (days)"><input className={inputCls} inputMode="numeric" value={f.creditDays} onChange={(e) => setF({ ...f, creditDays: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></Field>
          <Field label="Queries to be answered within (days)"><input className={inputCls} inputMode="numeric" value={f.queryDays} placeholder="If they have told you" onChange={(e) => setF({ ...f, queryDays: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></Field>
          <Field label="Email"><input type="email" className={inputCls} value={f.contactEmail} onChange={(e) => setF({ ...f, contactEmail: e.target.value })} /></Field>
          <Field label="Phone"><input className={inputCls} value={f.contactPhone} onChange={(e) => setF({ ...f, contactPhone: e.target.value })} /></Field>
        </div>
        {f.kind === 'GOVERNMENT' && <p className="rounded-xl bg-surface px-3 py-2 text-xs text-muted ring-1 ring-line">Claims under a government scheme are tracked here, with their package code. They still have to be filed on the scheme's own site.</p>}
        {payer && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Papers they ask for</legend>
            <p className="text-xs text-muted">Your own list, from what {payer.name} asks of you. A claim is held back while a needed paper is missing, unless someone says why.</p>
            {list.map((c, i) => (
              <div key={c.key ?? i} className="flex flex-wrap items-center gap-2">
                <input aria-label="Paper" className={`${inputCls} min-w-40 flex-1`} value={c.label} onChange={(e) => row(i, { label: e.target.value })} />
                <div className="w-40"><Select ariaLabel="When" value={c.stage} onChange={(stage) => row(i, { stage })} options={[{ value: 'CLAIM', label: 'With the claim' }, { value: 'PREAUTH', label: 'For pre-auth' }]} /></div>
                <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" className="size-4" checked={c.required} onChange={(e) => row(i, { required: e.target.checked })} />Needed</label>
                <button type="button" aria-label={`Remove ${c.label}`} className="rounded-lg p-2 text-muted hover:text-red-600 focus-visible:ring-2 focus-visible:ring-brand-300" onClick={() => setList(list.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
              </div>
            ))}
            <button type="button" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700" onClick={() => setList([...list, { label: '', stage: 'CLAIM', required: true }])}><Plus size={14} /> Add a paper</button>
          </fieldset>
        )}
        {payer && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />We work with them now</label>}
        <FormError error={save.error} />
        <Button type="submit" className="w-full" disabled={f.name.trim().length < 2 || !f.creditDays || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
      </form>
    </Modal>
  )
}

export default function Payers() {
  const { can, canStart } = useAuth()
  const [open, setOpen] = useState<Payer | 'new' | null>(null)
  const q = useQuery({ queryKey: ['payers'], queryFn: () => api<Payer[]>('/insurance/payers') })
  const manage = can('insurance:manage') && canStart('insurance')
  const rows = (q.data ?? []).filter((p) => p.kind !== 'CORPORATE')
  const add = manage ? <Button onClick={() => setOpen('new')}><Plus size={15} /> Add insurer or TPA</Button> : undefined
  if (q.isLoading) return <Loading />
  if (q.error) return <LoadError what="Insurers" error={q.error} onRetry={() => void q.refetch()} />
  return (
    <div className="space-y-3">
      {rows.length > 0 && <div className="flex justify-end">{add}</div>}
      {rows.length === 0 ? <Empty action={add}>Add the insurers, TPAs and government schemes you work with.</Empty> : (
        <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{rows.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
            <span className="font-semibold">{p.name}</span><span className="text-muted">{PAYER_KIND[p.kind]}</span>{!p.active && <Pill className="bg-stone-200 text-stone-700">Switched off</Pill>}
            <span className="ml-auto text-muted">pays in {p.creditDays} days · {p.checklist.length ? `${p.checklist.length} paper${p.checklist.length > 1 ? 's' : ''} on the list` : 'no list of papers yet'}</span>
            {manage && <Button variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setOpen(p)}>Edit</Button>}
          </li>
        ))}</ul>
      )}
      {open && <PayerModal payer={open === 'new' ? undefined : open} onClose={() => setOpen(null)} />}
    </div>
  )
}
