import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../auth'
import { ApiError, api } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { CodeField, NumberInput, PILL, useSend } from '../pages/plant/parts'
import { useAsk } from './Ask'
import { useChargeItems } from './Charges'
import Select from './Select'
import { Load, Notice, Pill, Problem } from './States'
import { Button, Field, inputCls, Modal, toast } from './ui'

interface Supplies {
  sets: { id: string; setNo: string; name: string; sterileUntil: string | null; cycle: { cycleNo: string; status: string; biological: string }; recalled: boolean; warning: string | null }[]
  items: { id: string; kind: 'CONSUMABLE' | 'IMPLANT'; name: string; maker: string | null; lotNo: string | null; serialNo: string | null; expiresOn: string | null; quantity: number; site: string | null; feeItemId: string | null; voidedAt: string | null; voidReason: string | null; recordedByName: string | null }[]
}

function ItemForm({ base, onClose }: { base: string; onClose: () => void }) {
  const [key] = useState(() => crypto.randomUUID())
  const [f, setF] = useState({ kind: 'IMPLANT', name: '', maker: '', catalogueNo: '', lotNo: '', serialNo: '', udi: '', expiresOn: '', quantity: '1', site: '', feeItemId: '' })
  const fees = useChargeItems(), implant = f.kind === 'IMPLANT'
  const [busy, setBusy] = useState(false), [error, setError] = useState<Error | null>(null)
  const box = (k: 'maker' | 'catalogueNo' | 'lotNo' | 'serialNo' | 'site', label: string, required = false) => <Field label={label} required={required}><input className={inputCls} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>
  // Sent with a key of its own, so that a second press on a slow line is not a second implant and a second charge.
  const save = async () => { setBusy(true); setError(null); try { await api(`${base}/items`, { method: 'POST', headers: { 'idempotency-key': key }, body: JSON.stringify({ ...f, quantity: Number(f.quantity), feeItemId: f.feeItemId || null }) }); toast(`${f.name} added`); onClose() } catch (e) { setError(e as Error) } finally { setBusy(false) } }
  const priced = (fees.data ?? []).filter((x) => x.pricePaise > 0).sort((a, b) => Number(b.category === 'CONSUMABLE') - Number(a.category === 'CONSUMABLE') || a.name.localeCompare(b.name))
  return (
    <Modal title="Add an implant or consumable" onClose={onClose} size="lg"><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <div className="grid gap-3 sm:grid-cols-3"><Field label="Kind"><Select ariaLabel="Kind" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={[{ value: 'IMPLANT', label: 'Implant' }, { value: 'CONSUMABLE', label: 'Consumable' }]} /></Field><Field label="Name" required className="sm:col-span-2"><input className={inputCls} value={f.name} placeholder={implant ? 'Locking plate, 6 holes' : 'Polypropylene mesh 15 × 15'} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field></div>
      <CodeField label="UDI or barcode on the pack" value={f.udi} onChange={(udi) => setF({ ...f, udi })} hint="Kept exactly as printed. Type the lot and the expiry date from the label as well." />
      <div className="grid gap-3 sm:grid-cols-3">{box('lotNo', 'Lot number', implant && !f.serialNo)}{box('serialNo', 'Serial number', implant && !f.lotNo)}<Field label="Expires on"><input type="date" className={inputCls} value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} /></Field>{box('maker', 'Manufacturer')}{box('catalogueNo', 'Catalogue number')}<Field label="How many"><NumberInput value={f.quantity} onChange={(quantity) => setF({ ...f, quantity })} /></Field></div>
      {implant && box('site', 'Where it was put (side, level)')}
      <Field label="Charge for it" hint="Goes on the operation's charges at the price on your list"><Select ariaLabel="Charge for it" value={f.feeItemId} onChange={(feeItemId) => setF({ ...f, feeItemId })} options={[{ value: '', label: 'No charge from here' }, ...priced.map((x) => ({ value: x.id, label: x.name, hint: rupees(x.pricePaise) }))]} /></Field>
      <Problem error={error} /><Button type="submit" className="w-full" disabled={f.name.trim().length < 2 || !Number(f.quantity) || (implant && !f.lotNo.trim() && !f.serialNo.trim()) || busy}>{busy ? 'Adding…' : 'Add it'}</Button>
    </form></Modal>
  )
}

/** On the operation: the sterile sets opened for it, and what was used or left in the patient. */
export default function SurgerySupplies({ surgeryId, status }: { surgeryId: string; status: string }) {
  const { can } = useAuth()
  const ask = useAsk(), qc = useQueryClient()
  const [code, setCode] = useState(''), [adding, setAdding] = useState(false)
  const base = `/cssd/surgeries/${surgeryId}`, use = can('cssd:use')
  const q = useQuery({ queryKey: ['cssd', 'surgery', surgeryId], queryFn: () => api<Supplies>(base) })
  const send = useSend('cssd', { said: 'Saved', done: () => setCode('') }), strike = useSend<{ chargeStays: boolean }>('cssd', { said: (r) => (r.chargeStays ? 'Struck out. Its charge stays until the billing desk removes it.' : 'Struck out') })
  const add = async (c: string) => {
    if (!c.trim() || send.isPending) return
    try { await send.mutateAsync({ path: `${base}/sets`, body: { code: c } }) } catch (e) {
      if ((e as ApiError).code === 'SET_EXPIRED') await ask({ title: 'This set is past its date', body: (e as Error).message, yes: 'Use it all the same', danger: true, input: { label: 'Why is there no other way?', long: true, max: 300 }, run: (warning) => send.mutateAsync({ path: `${base}/sets`, body: { code: c, warning } }) })
    }
  }
  const live = ['SCHEDULED', 'IN_PROGRESS', 'COMPLETED'].includes(status), started = ['IN_PROGRESS', 'COMPLETED'].includes(status)
  return (
    <section className="space-y-3 rounded-2xl p-4 ring-1 ring-line" aria-label="Sterile sets, consumables and implants">
      <h2 className="font-semibold">Sterile sets, consumables and implants</h2>
      <Load q={q} what="What was used">{(d) => <>
        {d.sets.some((s) => s.recalled) && <Notice tone="red" title="A set used here was recalled"><p>{d.sets.filter((s) => s.recalled).map((s) => `${s.name} (${s.setNo}), load ${s.cycle.cycleNo}`).join('; ')}. Tell the surgeon.</p></Notice>}
        {d.sets.length === 0 ? <p className="text-muted">No sterile set noted yet.</p> : <ul className="divide-y divide-line">{d.sets.map((s) => <li key={s.id} className="py-2"><p className="flex flex-wrap items-center gap-2"><span className="mr-auto">{s.name} <span className="text-xs text-muted">{s.setNo}, load {s.cycle.cycleNo}, sterile until {fmtDate(s.sterileUntil)}</span></span>{s.recalled && <Pill className={PILL.bad}>Recalled</Pill>}</p>{s.warning && <p className="text-xs text-amber-800">{s.warning}</p>}</li>)}</ul>}
        {use && live && <><CodeField label="Scan the number on a set" value={code} onChange={setCode} onCode={(c) => void add(c)} />{code.trim() && <Button size="sm" variant="ghost" disabled={send.isPending} onClick={() => void add(code)}>Add this set</Button>}<Problem error={(send.error as ApiError | null)?.code === 'SET_EXPIRED' ? null : send.error} /></>}
        {d.items.length > 0 && <ul className="divide-y divide-line">{d.items.map((i) => <li key={i.id} className={`flex items-start gap-3 py-2 ${i.voidedAt ? 'text-muted' : ''}`}><div className="mr-auto min-w-0"><p className={i.voidedAt ? 'line-through' : 'font-medium'}>{i.quantity > 1 ? `${i.quantity} × ` : ''}{i.name}</p><p className="text-xs text-muted">{[i.kind === 'IMPLANT' ? 'Implant' : 'Consumable', i.lotNo && `lot ${i.lotNo}`, i.serialNo && `serial ${i.serialNo}`, i.expiresOn && `expires ${fmtDate(i.expiresOn)}`, i.site, i.maker].filter(Boolean).join(' · ')}</p>{i.voidedAt && <p className="text-xs">Struck out: {i.voidReason}</p>}</div>{use && !i.voidedAt && <Button size="sm" variant="quiet" className="!text-red-600" onClick={() => void ask({ title: `Strike out ${i.name}?`, body: `It stays readable, crossed out.${i.feeItemId ? ' Its charge is not removed: ask the billing desk.' : ''}`, yes: 'Strike it out', danger: true, input: { label: 'Why?' }, run: (reason) => strike.mutateAsync({ path: `/cssd/items/${i.id}/strike-out`, body: { reason } }) })}>Strike out</Button>}</li>)}</ul>}
        {use && started && <Button variant="ghost" onClick={() => setAdding(true)}><Plus size={15} /> Implant or consumable</Button>}
        {use && !started && live && <p className="text-xs text-muted">Implants and consumables can be added once the operation has started.</p>}
      </>}</Load>
      {adding && <ItemForm base={base} onClose={() => { setAdding(false); void q.refetch(); void qc.invalidateQueries({ queryKey: ['care-charges'] }) }} />}
    </section>
  )
}
