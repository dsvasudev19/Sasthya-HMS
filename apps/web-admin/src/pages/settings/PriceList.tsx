import { FEE_CATEGORIES, type FeeCategory } from '@hms/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Empty, Load, Loading, LoadError, MoneyInput, Notice, Problem, toPaise } from '../../components/States'
import { HSN_HINT, HsnInput, hsnReady } from '../../components/TaxFields'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { taxText, treatmentInput, treatmentOf, treatmentOptions, type Treatment } from '../../lib/tax'
import type { FeeItem, TaxSetup } from '../../lib/types'

interface Item extends FeeItem { category: FeeCategory; active: boolean; required: boolean }
const options = (Object.entries(FEE_CATEGORIES) as [FeeCategory, string][]).map(([value, label]) => ({ value, label }))

function ItemModal({ item, setup, onClose, onSaved }: { item: Item | null; setup: TaxSetup; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: item?.name ?? '', category: item?.category ?? ('PROCEDURE' as FeeCategory), price: item && item.pricePaise > 0 ? String(item.pricePaise / 100) : '', sac: item?.sacCode ?? '' })
  const [tax, setTax] = useState<Treatment>(item ? treatmentOf(item) : '')
  const save = useMutation({
    mutationFn: () => {
      const base = { name: f.name.trim(), pricePaise: toPaise(f.price), ...(item?.required ? {} : { category: f.category }) }
      return item
        // A rate that has ended is only sent again when it was changed, so an old item can still get a new name or price.
        ? api(`/price-list/${item.id}`, { method: 'PATCH', body: JSON.stringify({ ...base, sacCode: f.sac, ...(tax === treatmentOf(item) ? {} : treatmentInput(tax)) }) })
        : api('/price-list', { method: 'POST', body: JSON.stringify({ ...base, ...treatmentInput(tax), sacCode: f.sac || undefined }) })
    },
    onSuccess: () => { onSaved(); onClose() },
  })
  const ready = f.name.trim().length >= 2 && tax !== '' && hsnReady(f.sac)
  return (
    <Modal title={item ? `Change ${item.name}` : 'Add to the price list'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate() }}>
        <Field label="Name, as it appears on the bill"><input className={inputCls} required minLength={2} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus={!item} placeholder="Wound dressing, small" /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {!item?.required && <Field label="Kind"><Select value={f.category} onChange={(category) => setF({ ...f, category })} options={options} ariaLabel="Kind" /></Field>}
          <Field label="Price (₹), with any GST included"><MoneyInput value={f.price} onChange={(price) => setF({ ...f, price })} autoFocus={!!item} placeholder={item?.required ? '0 if visits are free' : 'Empty if not decided yet'} /></Field>
          <Field label="GST"><Select value={tax} onChange={setTax} placeholder="Choose how it is taxed" ariaLabel="GST" options={treatmentOptions(setup.serviceRates, { goods: false, saved: item ? treatmentOf(item) : undefined, undecided: true })} /></Field>
          <Field label="Service code (SAC), optional"><HsnInput value={f.sac} onChange={(sac) => setF({ ...f, sac })} list="sac-choices" placeholder="999312" /></Field>
        </div>
        <datalist id="sac-choices">{setup.sacChoices.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</datalist>
        <p className="text-xs text-muted">{!hsnReady(f.sac) ? HSN_HINT : setup.sacChoices.find((c) => c.code === f.sac)?.label ?? 'Diagnosis, treatment and care by a hospital are exempt. Cosmetic surgery, hair transplant, food for visitors and other sales are not. If you are not sure, choose “Not decided” and ask your accountant.'}</p>
        <p className="text-xs text-muted">Bills already made keep their price and their GST.{!item?.required && ' An item without a price cannot be charged.'}</p>
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : item ? 'Save' : 'Add item'}</Button>
      </form>
    </Modal>
  )
}

function VideoVisits() {
  const { can } = useAuth()
  const qc = useQueryClient()
  const charging = useQuery({ queryKey: ['charging'], queryFn: () => api<{ teleBillAt: 'BOOKING' | 'START' }>('/settings/charging') })
  const tele = useMutation({ mutationFn: (teleBillAt: 'BOOKING' | 'START') => api('/settings/charging', { method: 'PUT', body: JSON.stringify({ teleBillAt }) }), onSuccess: () => qc.invalidateQueries({ queryKey: ['charging'] }) })
  return (
    <section className="rounded-2xl p-5 text-sm ring-1 ring-line">
      <h2 className="font-semibold">Video visits</h2>
      <p className="mb-3 mt-1 text-muted">When the bill for a video consultation is made. A free visit on the health card is used first either way.</p>
      <Load q={charging} what="This setting">{(now) => (
        <fieldset disabled={!can('settings:write')} className="space-y-2"><legend className="sr-only">When a video visit is billed</legend>
          {([['START', 'When the doctor starts the call', 'Nothing is owed for a call that does not take place.'], ['BOOKING', 'When it is booked', 'The patient can pay beforehand. Cancelling voids an unpaid bill.']] as const).map(([k, l, hint]) => (
            <label key={k} className="flex items-start gap-2.5"><input type="radio" name="tele-bill" className="mt-1" checked={(tele.isPending ? tele.variables : now.teleBillAt) === k} onChange={() => tele.mutate(k)} /><span><span className="font-medium">{l}</span><span className="block text-xs text-muted">{hint}</span></span></label>
          ))}</fieldset>
      )}</Load>
      <Problem error={tele.error} />
    </section>
  )
}

/** Everything the hospital charges for by name, each with its price and its place under GST, and when a video visit is billed. */
export default function PriceList() {
  const { can } = useAuth()
  const qc = useQueryClient()
  const edits = can('billing:close')
  const [open, setOpen] = useState<Item | 'new' | null>(null)
  const [off, setOff] = useState(false)
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['price-list'], queryFn: () => api<{ items: Item[] }>('/price-list') })
  const setup = useQuery({ queryKey: ['tax-setup'], queryFn: () => api<TaxSetup>('/billing/tax-setup') })
  const fresh = () => { for (const k of ['price-list', 'charge-items', 'fee-items', 'tax-setup']) void qc.invalidateQueries({ queryKey: [k] }) }
  const toggle = useMutation({ mutationFn: (i: Item) => api(`/price-list/${i.id}`, { method: 'PATCH', body: JSON.stringify({ active: !i.active }) }), onSuccess: fresh })
  if (isLoading || setup.isLoading) return <Loading />
  if (error || !data) return <LoadError error={error} retry={() => void refetch()} what="The price list" />
  if (!setup.data) return <LoadError error={setup.error} retry={() => void setup.refetch()} what="The GST rates" />
  const s = setup.data
  const items = data.items.filter((i) => off || i.active), hidden = data.items.length - data.items.filter((i) => i.active).length
  const unpriced = data.items.filter((i) => i.active && i.pricePaise === 0 && !i.required).length
  return (
    <div className="max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <p className="mr-auto max-w-2xl text-sm text-muted">What doctors and nurses pick from when they note what was done, and the desk when it makes a bill. The GST you choose here goes with each item. Lab tests have their prices in Laboratory, beds in Inpatients, medicines in Pharmacy.</p>
        {edits && <Button onClick={() => setOpen('new')}><Plus size={16} /> Add an item</Button>}
      </div>
      {unpriced > 0 && <Notice title={`${unpriced} ${unpriced === 1 ? 'item has' : 'items have'} no price yet`}>{unpriced === 1 ? 'It is' : 'They are'} not charged.{edits ? ' Set a price, or switch off what your hospital does not charge for.' : ' An administrator can set it.'}</Notice>}
      {s.undecidedItems > 0 && <Notice title={`${s.undecidedItems} ${s.undecidedItems === 1 ? 'item has' : 'items have'} no GST decision`}>No GST is added for {s.undecidedItems === 1 ? 'it' : 'them'}. Ask your accountant, then choose exempt or a rate.</Notice>}
      {items.length === 0 ? <Empty>The price list is empty. Add what you charge for most often.</Empty> : (
        <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="bg-surface text-xs font-semibold"><tr>{['Item', 'Price', 'GST', 'SAC'].map((h) => <th key={h} scope="col" className="px-4 py-3">{h}</th>)}<th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th></tr></thead>
            {options.map(({ value, label }) => {
              const rows = items.filter((i) => i.category === value)
              return rows.length > 0 && (
                <tbody key={value} className="divide-y divide-line border-t border-line">
                  <tr><th scope="rowgroup" colSpan={5} className="bg-surface/60 px-4 py-2 text-xs font-semibold text-muted">{label}</th></tr>
                  {rows.map((i) => (
                    <tr key={i.id} className={i.active ? '' : 'text-muted'}>
                      <td className="px-4 py-2.5 font-medium">{i.name}{!i.active && <span className="ml-2 rounded-full bg-surface px-2 py-0.5 text-xs ring-1 ring-line">Switched off</span>}</td>
                      <td className={`whitespace-nowrap px-4 py-2.5 ${i.pricePaise === 0 && !i.required ? 'text-amber-700' : 'font-semibold'}`}>{i.pricePaise === 0 ? (i.required ? 'Free' : 'No price yet') : rupees(i.pricePaise)}</td>
                      <td className="whitespace-nowrap px-4 py-2.5">{i.taxCategory === 'UNSPECIFIED' ? <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">Not decided</span> : taxText(i)}</td>
                      <td className="px-4 py-2.5 text-muted" title={s.sacChoices.find((c) => c.code === i.sacCode)?.label}>{i.sacCode ?? '-'}</td>
                      <td className="px-3 py-1.5 text-right">{edits && <span className="inline-flex gap-1.5"><Button variant="ghost" className="!px-3 !py-1.5 text-xs" aria-label={`Change ${i.name}`} onClick={() => setOpen(i)}><Pencil size={13} /> Change</Button>
                        {!i.required && <Button variant="ghost" className="!px-3 !py-1.5 text-xs" disabled={toggle.isPending} aria-label={`${i.active ? 'Switch off' : 'Switch on'} ${i.name}`} onClick={() => toggle.mutate(i)}>{i.active ? 'Switch off' : 'Switch on'}</Button>}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              )
            })}
          </table>
        </div>
      )}
      <Problem error={toggle.error} />
      {hidden > 0 && <button className="rounded text-xs font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-500" onClick={() => setOff(!off)}>{off ? 'Hide' : 'Show'} what is switched off ({hidden})</button>}
      {s.roomRent && <p className="rounded-xl bg-surface px-4 py-3 text-xs text-muted ring-1 ring-line">Room rent is worked out by itself on the final bill: {s.roomRent.ratePercent}% GST when a room costs more than {rupees(s.roomRent.thresholdPaise)} a day, except intensive care. Set the type of each ward under Inpatients. Source: {s.roomRent.source}</p>}
      <VideoVisits />
      {open && <ItemModal item={open === 'new' ? null : open} setup={s} onClose={() => setOpen(null)} onSaved={fresh} />}
    </div>
  )
}
