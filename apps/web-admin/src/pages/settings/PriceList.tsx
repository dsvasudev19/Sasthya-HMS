import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { ConfirmModal, Load, Notice } from '../../components/Load'
import Select from '../../components/Select'
import { HSN_HINT, HsnInput, hsnReady } from '../../components/TaxFields'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { taxText, treatmentInput, treatmentOf, treatmentOptions, type Treatment } from '../../lib/tax'
import type { FeeItem, TaxSetup } from '../../lib/types'

function ItemModal({ item, setup, onClose, onSaved }: { item: FeeItem | null; setup: TaxSetup; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: item?.name ?? '', price: item ? String(item.pricePaise / 100) : '', sac: item?.sacCode ?? '' })
  const [tax, setTax] = useState<Treatment>(item ? treatmentOf(item) : '')
  const save = useMutation({
    mutationFn: () => {
      const base = { name: f.name, pricePaise: Math.round(Number(f.price) * 100) }, t = treatmentInput(tax)
      return item
        ? api(`/fee-items/${item.id}`, { method: 'PATCH', body: JSON.stringify({ ...base, sacCode: f.sac, ...(tax === treatmentOf(item) ? {} : t) }) })
        : api('/fee-items', { method: 'POST', body: JSON.stringify({ ...base, ...t, sacCode: f.sac || undefined }) })
    },
    onSuccess: onSaved,
  })
  const ready = f.name.trim().length >= 2 && f.price !== '' && tax !== '' && hsnReady(f.sac)
  return (
    <Modal title={item ? `Edit ${item.name}` : 'Add to the price list'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate() }}>
        <Field label="Name"><input className={inputCls} required minLength={2} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="Price (₹), with any GST included"><input className={inputCls} inputMode="decimal" required value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
        <Field label="GST"><Select value={tax} onChange={setTax} placeholder="Choose how it is taxed" options={treatmentOptions(setup.serviceRates, { goods: false, saved: item ? treatmentOf(item) : undefined, undecided: true })} /></Field>
        <Field label="Service code (SAC), optional"><HsnInput value={f.sac} onChange={(sac) => setF({ ...f, sac })} list="sac-choices" placeholder="999312" /></Field>
        <datalist id="sac-choices">{setup.sacChoices.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</datalist>
        <p className="text-xs text-muted">{!hsnReady(f.sac) ? HSN_HINT : setup.sacChoices.find((c) => c.code === f.sac)?.label ?? 'Diagnosis, treatment and care by a hospital are exempt. Cosmetic surgery, hair transplant, food for visitors and other sales are not. If you are not sure, choose “Not decided” and ask your accountant.'}</p>
        {save.error && <p role="alert" className="text-sm text-red-600">{(save.error as Error).message}</p>}
        <Button type="submit" className="w-full" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : item ? 'Save' : 'Add item'}</Button>
      </form>
    </Modal>
  )
}

/** Everything the hospital charges for by name, each with its price and its place under GST. */
export default function PriceList() {
  const qc = useQueryClient()
  const items = useQuery({ queryKey: ['fee-items'], queryFn: () => api<FeeItem[]>('/fee-items') })
  const setup = useQuery({ queryKey: ['tax-setup'], queryFn: () => api<TaxSetup>('/billing/tax-setup') })
  const [edit, setEdit] = useState<FeeItem | 'new' | null>(null)
  const [removing, setRemoving] = useState<FeeItem | null>(null)
  const fresh = () => { for (const k of ['fee-items', 'tax-setup']) void qc.invalidateQueries({ queryKey: [k] }) }
  const remove = useMutation({ mutationFn: (id: string) => api(`/fee-items/${id}`, { method: 'PATCH', body: JSON.stringify({ active: false }) }), onSuccess: () => { fresh(); setRemoving(null) } })
  return (
    <Load q={items} what="the price list">{(list) => <Load q={setup} what="the GST rates">{(s) => (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <p className="max-w-2xl text-sm text-muted">Procedures, dressings, meals and other charges with a fixed name and price. Staff pick them on a bill, and the GST you choose here goes with them.</p>
          <Button className="ml-auto" onClick={() => setEdit('new')}><Plus size={18} /> Add item</Button>
        </div>
        {s.undecidedItems > 0 && <Notice title={`${s.undecidedItems} ${s.undecidedItems === 1 ? 'item has' : 'items have'} no GST decision`}>No GST is added for {s.undecidedItems === 1 ? 'it' : 'them'}. Ask your accountant, then choose exempt or a rate.</Notice>}
        {s.roomRent && <p className="rounded-xl bg-surface px-4 py-3 text-xs text-muted ring-1 ring-line">Room rent is worked out by itself at discharge: {s.roomRent.ratePercent}% GST when a room costs more than {rupees(s.roomRent.thresholdPaise)} a day, except intensive care. Set the type of each ward under Inpatients. Source: {s.roomRent.source}</p>}
        <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="bg-surface text-xs font-semibold"><tr>{['Item', 'Price', 'GST', 'SAC'].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}<th className="px-4 py-3.5"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody className="divide-y divide-line">
              {list.map((i) => (
                <tr key={i.id} className="hover:bg-surface/60">
                  <td className="px-4 py-3 font-semibold">{i.name}</td><td className="px-4 py-3">{rupees(i.pricePaise)}</td>
                  <td className="px-4 py-3">{i.taxCategory === 'UNSPECIFIED' ? <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">Not decided</span> : taxText(i)}</td>
                  <td className="px-4 py-3 text-muted" title={s.sacChoices.find((c) => c.code === i.sacCode)?.label}>{i.sacCode ?? '-'}</td>
                  <td className="px-3 py-2 text-right"><span className="inline-flex gap-1"><button className="rounded-full p-2 text-muted hover:bg-surface hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200" aria-label={`Edit ${i.name}`} onClick={() => setEdit(i)}><Pencil size={15} /></button>
                    {i.kind !== 'CONSULTATION' && <button className="rounded-full p-2 text-muted hover:bg-surface hover:text-red-600 focus-visible:ring-4 focus-visible:ring-brand-200" aria-label={`Remove ${i.name}`} onClick={() => { remove.reset(); setRemoving(i) }}><Trash2 size={15} /></button>}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.length === 0 && <p className="py-10 text-center text-sm text-muted">The price list is empty. Add what you charge for most often.</p>}
        </div>
        {edit && <ItemModal item={edit === 'new' ? null : edit} setup={s} onClose={() => setEdit(null)} onSaved={() => { fresh(); setEdit(null) }} />}
        {removing && <ConfirmModal title={`Remove ${removing.name}?`} action="Remove" busy={remove.isPending} error={remove.error} onConfirm={() => remove.mutate(removing.id)} onClose={() => setRemoving(null)}><p>Staff can no longer pick it on a bill. Bills already issued keep it.</p></ConfirmModal>}
      </div>
    )}</Load>}</Load>
  )
}
