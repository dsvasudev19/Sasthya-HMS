import { FEE_CATEGORIES, type FeeCategory } from '@hms/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Empty, LoadError, Loading, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'

interface Item { id: string; code: string; name: string; category: FeeCategory; pricePaise: number; active: boolean; builtIn: boolean; required: boolean }
const options = (Object.entries(FEE_CATEGORIES) as [FeeCategory, string][]).map(([value, label]) => ({ value, label }))
const refresh = ['price-list', 'charge-items', 'fee-items']

function ItemModal({ item, onClose }: { item: Item | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: item?.name ?? '', category: item?.category ?? ('PROCEDURE' as FeeCategory), price: item && item.pricePaise > 0 ? String(item.pricePaise / 100) : '' })
  const body = { name: f.name.trim(), category: f.category, pricePaise: Math.round(Number(f.price || 0) * 100) }
  const save = useMutation({ mutationFn: () => api(item ? `/price-list/${item.id}` : '/price-list', { method: item ? 'PATCH' : 'POST', body: JSON.stringify(item?.required ? { name: body.name, pricePaise: body.pricePaise } : body) }), onSuccess: () => { for (const k of refresh) void qc.invalidateQueries({ queryKey: [k] }); onClose() } })
  return (
    <Modal title={item ? 'Change price list item' : 'Add to the price list'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate() }}>
        <Field label="Name, as it appears on the bill"><input className={inputCls} required minLength={2} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus={!item} placeholder="Wound dressing, small" /></Field>
        {!item?.required && <Field label="Kind"><Select value={f.category} onChange={(category) => setF({ ...f, category })} options={options} ariaLabel="Kind" /></Field>}
        <Field label="Price (₹)"><input className={inputCls} inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(/[^\d.]/g, '') })} autoFocus={!!item} placeholder={item?.required ? '0 if visits are free' : 'Leave empty if not decided yet'} /></Field>
        <p className="text-xs text-muted">Bills already made keep their price.{!item?.required && ' An item without a price cannot be charged.'}</p>
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={f.name.trim().length < 2 || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
      </form>
    </Modal>
  )
}

/** What the hospital charges for, and when a video visit is billed. */
export default function PriceList() {
  const { can } = useAuth()
  const qc = useQueryClient()
  const edits = can('billing:close')
  const [open, setOpen] = useState<Item | 'new' | null>(null)
  const [off, setOff] = useState(false)
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['price-list'], queryFn: () => api<{ items: Item[] }>('/price-list') })
  const charging = useQuery({ queryKey: ['charging'], queryFn: () => api<{ teleBillAt: 'BOOKING' | 'START' }>('/settings/charging') })
  const toggle = useMutation({ mutationFn: (i: Item) => api(`/price-list/${i.id}`, { method: 'PATCH', body: JSON.stringify({ active: !i.active }) }), onSuccess: () => { for (const k of refresh) void qc.invalidateQueries({ queryKey: [k] }) } })
  const tele = useMutation({ mutationFn: (teleBillAt: 'BOOKING' | 'START') => api('/settings/charging', { method: 'PUT', body: JSON.stringify({ teleBillAt }) }), onSuccess: () => qc.invalidateQueries({ queryKey: ['charging'] }) })
  if (isLoading) return <Loading />
  if (error || !data) return <LoadError error={error} retry={() => void refetch()} what="The price list" />
  const items = data.items.filter((i) => off || i.active), hidden = data.items.length - data.items.filter((i) => i.active).length
  const unpriced = data.items.filter((i) => i.active && i.pricePaise === 0 && !i.required).length
  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <p className="mr-auto max-w-xl text-sm text-muted">What doctors and nurses pick from when they note what was done. Lab tests have their prices in Laboratory, beds in Inpatients, medicines in Pharmacy.</p>
        {edits && <Button onClick={() => setOpen('new')}><Plus size={16} /> Add an item</Button>}
      </div>
      {unpriced > 0 && <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{unpriced} {unpriced === 1 ? 'item has' : 'items have'} no price yet, so {unpriced === 1 ? 'it is' : 'they are'} not charged.{edits ? ' Set a price, or switch off what your hospital does not charge for.' : ' An administrator can set it.'}</p>}
      {items.length === 0 ? <Empty>The price list is empty.</Empty> : options.map(({ value, label }) => {
        const rows = items.filter((i) => i.category === value)
        if (rows.length === 0) return null
        return (
          <section key={value} aria-label={label}>
            <h2 className="mb-2 text-sm font-semibold">{label}</h2>
            <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">
              {rows.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
                  <span className={`min-w-40 flex-1 font-medium ${i.active ? '' : 'text-muted line-through'}`}>{i.name}</span>
                  <span className={i.pricePaise === 0 && !i.required ? 'text-amber-700' : 'font-semibold'}>{i.pricePaise === 0 ? (i.required ? 'Free' : 'No price yet') : rupees(i.pricePaise)}</span>
                  {edits && <span className="flex gap-1.5"><Button variant="ghost" className="!px-3 !py-1.5 text-xs" aria-label={`Change ${i.name}`} onClick={() => setOpen(i)}>Change</Button>
                    {!i.required && <Button variant="ghost" className="!px-3 !py-1.5 text-xs" disabled={toggle.isPending} aria-label={`${i.active ? 'Switch off' : 'Switch on'} ${i.name}`} onClick={() => toggle.mutate(i)}>{i.active ? 'Switch off' : 'Switch on'}</Button>}</span>}
                </li>
              ))}
            </ul>
          </section>
        )
      })}
      <Problem error={toggle.error} />
      {hidden > 0 && <button className="rounded text-xs font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-500" onClick={() => setOff(!off)}>{off ? 'Hide' : 'Show'} what is switched off ({hidden})</button>}
      <section className="rounded-2xl p-5 text-sm ring-1 ring-line">
        <h2 className="font-semibold">Video visits</h2>
        <p className="mb-3 mt-1 text-muted">When the bill for a video consultation is made. A free visit on the health card is used first either way.</p>
        {charging.isLoading ? <Loading /> : charging.error || !charging.data ? <LoadError error={charging.error} retry={() => void charging.refetch()} what="This setting" /> : (
          <fieldset disabled={!can('settings:write')} className="space-y-2"><legend className="sr-only">When a video visit is billed</legend>
            {([['START', 'When the doctor starts the call', 'Nothing is owed for a call that does not take place.'], ['BOOKING', 'When it is booked', 'The patient can pay beforehand. Cancelling voids an unpaid bill.']] as const).map(([k, l, hint]) => (
              <label key={k} className="flex items-start gap-2.5"><input type="radio" name="tele-bill" className="mt-1" checked={(tele.isPending ? tele.variables : charging.data!.teleBillAt) === k} onChange={() => tele.mutate(k)} /><span><span className="font-medium">{l}</span><span className="block text-xs text-muted">{hint}</span></span></label>
            ))}</fieldset>
        )}
        <Problem error={tele.error} />
      </section>
      {open && <ItemModal item={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </div>
  )
}
