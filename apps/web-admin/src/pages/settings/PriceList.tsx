import { FEE_CATEGORIES, type FeeCategory } from '@hms/contracts'
import { numCls, Pill, RowMenu, SearchBox, Table, toast, Toolbar } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { Fragment, useState, type FormEvent } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import Select from '../../components/Select'
import { Empty, Load, Loading, LoadError, MoneyInput, Notice, Problem, toPaise } from '../../components/States'
import { HSN_HINT, HsnInput, hsnReady } from '../../components/TaxFields'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { taxText, treatmentInput, treatmentOf, treatmentOptions, type Treatment } from '../../lib/tax'
import type { FeeItem, TaxSetup } from '../../lib/types'
import { fieldError, restOf } from '../../lib/unsaved'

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
    onSuccess: () => { toast(item ? `${f.name.trim()} saved` : `${f.name.trim()} added to the price list`); onSaved(); onClose() },
  })
  const e = (k: string) => fieldError(save.error, k), newTax = !!item && tax !== treatmentOf(item)
  const ready = f.name.trim().length >= 2 && tax !== '' && hsnReady(f.sac)
  return (
    <Modal title={item ? `Change ${item.name}` : 'Add to the price list'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        <Field label="Name, as it appears on the bill" required error={e('name')}><input className={inputCls} required minLength={2} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus={!item} placeholder="Wound dressing, small" /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {!item?.required && <Field label="Kind"><Select value={f.category} onChange={(category) => setF({ ...f, category })} options={options} ariaLabel="Kind" /></Field>}
          <Field label="Price (₹), with any GST included" error={e('pricePaise')}><MoneyInput value={f.price} onChange={(price) => setF({ ...f, price })} autoFocus={!!item} placeholder={item?.required ? '0 if visits are free' : 'Empty if not decided yet'} /></Field>
          <Field label="GST" required error={e('taxCategory') ?? e('gstPercent')}><Select value={tax} onChange={setTax} placeholder="Choose how it is taxed" ariaLabel="GST" options={treatmentOptions(setup.serviceRates, { goods: false, saved: item ? treatmentOf(item) : undefined, undecided: true })} /></Field>
          <Field label="Service code (SAC), optional" error={e('sacCode')}><HsnInput value={f.sac} onChange={(sac) => setF({ ...f, sac })} list="sac-choices" placeholder="999312" /></Field>
        </div>
        <datalist id="sac-choices">{setup.sacChoices.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</datalist>
        <p className="text-xs text-muted">{!hsnReady(f.sac) ? HSN_HINT : setup.sacChoices.find((c) => c.code === f.sac)?.label ?? 'Diagnosis, treatment and care by a hospital are exempt. Cosmetic surgery, hair transplant, food for visitors and other sales are not. If you are not sure, choose “Not decided” and ask your accountant.'}</p>
        {newTax && <Notice title="This changes the GST on every new bill with this item">The price stays the same for the patient. What changes is how much of it is GST. Ask your accountant if you are not sure.</Notice>}
        <p className="text-xs text-muted">Bills already made keep their price and their GST.{!item?.required && ' An item without a price cannot be charged.'}</p>
        <Problem error={restOf(save.error, 'name', 'pricePaise', 'taxCategory', 'gstPercent', 'sacCode')} />
        <Button type="submit" className="w-full" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : item ? 'Save' : 'Add item'}</Button>
      </form>
    </Modal>
  )
}

function VideoVisits() {
  const { can } = useAuth()
  const qc = useQueryClient()
  const charging = useQuery({ queryKey: ['charging'], queryFn: () => api<{ teleBillAt: 'BOOKING' | 'START' }>('/settings/charging') })
  const tele = useMutation({ mutationFn: (teleBillAt: 'BOOKING' | 'START') => api('/settings/charging', { method: 'PUT', body: JSON.stringify({ teleBillAt }) }), onSuccess: () => { toast('Saved'); void qc.invalidateQueries({ queryKey: ['charging'] }) } })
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
  const { can } = useAuth(), ask = useAsk()
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const edits = can('billing:close')
  const [open, setOpen] = useState<Item | 'new' | null>(null)
  const [off, setOff] = useState(false)
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['price-list'], queryFn: () => api<{ items: Item[] }>('/price-list') })
  const setup = useQuery({ queryKey: ['tax-setup'], queryFn: () => api<TaxSetup>('/billing/tax-setup') })
  const fresh = () => { for (const k of ['price-list', 'charge-items', 'fee-items', 'tax-setup']) void qc.invalidateQueries({ queryKey: [k] }) }
  const toggle = useMutation({ mutationFn: (i: Item) => api(`/price-list/${i.id}`, { method: 'PATCH', body: JSON.stringify({ active: !i.active }) }), onSuccess: (_, i) => { toast(i.active ? `${i.name} switched off` : `${i.name} can be charged again`); fresh() } })
  const switchOff = async (i: Item) => { if ((await ask({ title: `Switch off ${i.name}?`, body: 'Doctors, nurses and the desk can no longer pick it. Bills already made keep it, and you can switch it on again.', yes: 'Switch off' })) !== null) toggle.mutate(i) }
  if (isLoading || setup.isLoading) return <Loading />
  if (error || !data) return <LoadError error={error} retry={() => void refetch()} what="The price list" />
  if (!setup.data) return <LoadError error={setup.error} retry={() => void setup.refetch()} what="The GST rates" />
  const s = setup.data
  const find = q.trim().toLowerCase(), items = data.items.filter((i) => (off || i.active) && (!find || `${i.name} ${i.sacCode ?? ''}`.toLowerCase().includes(find))), hidden = data.items.length - data.items.filter((i) => i.active).length
  const unpriced = data.items.filter((i) => i.active && i.pricePaise === 0 && !i.required).length
  return (
    <div className="max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <p className="mr-auto max-w-2xl text-sm text-muted">What doctors and nurses pick from when they note what was done, and the desk when it makes a bill. The GST you choose here goes with each item. Lab tests have their prices in Laboratory, beds in Inpatients, medicines in Pharmacy.</p>
        {edits && <Button onClick={() => setOpen('new')}><Plus size={16} /> Add an item</Button>}
      </div>
      {unpriced > 0 && <Notice title={`${unpriced} ${unpriced === 1 ? 'item has' : 'items have'} no price yet`}>{unpriced === 1 ? 'It is' : 'They are'} not charged.{edits ? ' Set a price, or switch off what your hospital does not charge for.' : ' An administrator can set it.'}</Notice>}
      {s.undecidedItems > 0 && <Notice title={`${s.undecidedItems} ${s.undecidedItems === 1 ? 'item has' : 'items have'} no GST decision`}>No GST is added for {s.undecidedItems === 1 ? 'it' : 'them'}. Ask your accountant, then choose exempt or a rate.</Notice>}
      <div>
        <Toolbar>
          <SearchBox value={q} onChange={setQ} placeholder="Name or service code" label="Find an item" className="w-72 max-sm:w-full" />
          {hidden > 0 && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={off} onChange={(e) => setOff(e.target.checked)} /> Show what is switched off ({hidden})</label>}
        </Toolbar>
        <Problem error={toggle.error} />
        {items.length === 0 ? <Empty>{find ? `Nothing on the price list matches “${q.trim()}”.` : 'The price list is empty. Add what you charge for most often.'}</Empty> : (
          <Table label="Price list" minWidth={640} dense head={['Item', { label: 'Price', right: true }, 'GST', 'Service code', ...(edits ? [{ label: '', sr: 'Actions' }] : [])]}>
            {options.map(({ value, label }) => { const rows = items.filter((i) => i.category === value); return rows.length > 0 && (
              <Fragment key={value}>
                <tr><th scope="rowgroup" colSpan={edits ? 5 : 4} className="bg-surface px-4 py-2 text-left text-xs font-semibold text-muted">{label}</th></tr>
                {rows.map((i) => (
                  <tr key={i.id} className={i.active ? '' : 'text-muted'}>
                    <td className="px-4 py-2.5 font-medium">{edits ? <button type="button" className="text-left text-brand-700 hover:underline" onClick={() => setOpen(i)}>{i.name}</button> : i.name}{!i.active && <Pill className="ml-2 bg-surface text-muted ring-1 ring-line">Switched off</Pill>}</td>
                    <td className={`${numCls} ${i.pricePaise === 0 && !i.required ? 'text-amber-700' : ''}`}>{i.pricePaise === 0 ? (i.required ? 'Free' : 'No price yet') : rupees(i.pricePaise)}</td>
                    <td className="whitespace-nowrap px-4 py-2.5">{i.taxCategory === 'UNSPECIFIED' ? <Pill className="bg-amber-100 text-amber-800">Not decided</Pill> : taxText(i)}</td>
                    <td className="px-4 py-2.5 text-muted" title={s.sacChoices.find((c) => c.code === i.sacCode)?.label}>{i.sacCode ?? '–'}</td>
                    {edits && <td className="px-3 py-1 text-right"><RowMenu label={`Actions for ${i.name}`} items={[{ label: 'Change', onSelect: () => setOpen(i) }, !i.required && (i.active ? { label: 'Switch off', onSelect: () => void switchOff(i) } : { label: 'Switch on again', onSelect: () => toggle.mutate(i) })]} /></td>}
                  </tr>
                ))}
              </Fragment>
            ) })}
          </Table>
        )}
      </div>
      {s.roomRent && <p className="rounded-xl bg-surface px-4 py-3 text-xs text-muted ring-1 ring-line">Room rent is worked out by itself on the final bill: {s.roomRent.ratePercent}% GST when a room costs more than {rupees(s.roomRent.thresholdPaise)} a day, except intensive care. Set the type of each ward under Inpatients. Source: {s.roomRent.source}</p>}
      <VideoVisits />
      {open && <ItemModal item={open === 'new' ? null : open} setup={s} onClose={() => setOpen(null)} onSaved={fresh} />}
    </div>
  )
}
