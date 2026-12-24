import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { useState, type FormEvent } from 'react'
import { Button, Empty, Field, fieldError, GstinInput, gstinReady, HSN_HINT, HsnInput, hsnReady, inputCls, Load, Modal, Notice, numCls, PageHeader, Problem, restOf, Select, StateSelect, Table, Tabs, toast, Toolbar, useLeaveWarning } from '@hms/ui-web'
import { api } from '../lib/api'
import { fmtDate, rupees, ymd } from '../lib/format'

interface Operator { legalName: string; address: string; stateCode: string; gstin: string | null; sacCode: string | null; gstPercent: number | null; email: string | null; phone: string | null; invoiceSeries: string }
interface OperatorAnswer { profile: Operator | null; states: Record<string, string>; serviceRates: number[] }
type Kind = 'GOODS_RATE' | 'SERVICE_RATE' | 'ROOM_RENT' | 'NIL_MEDICINE'
interface Rule { id: string; kind: Kind; label: string; ratePercent: number | null; thresholdPaise: number | null; exemptWardKinds: string[]; effectiveFrom: string; effectiveTo: string | null; source: string; sourceUrl: string | null }
const KIND: Record<Kind, string> = { GOODS_RATE: 'Medicines and goods', SERVICE_RATE: 'Services', ROOM_RENT: 'Hospital rooms', NIL_MEDICINE: 'Nil-rated medicines' }
const today = () => ymd()
const state = (r: Rule) => (r.effectiveTo && r.effectiveTo.slice(0, 10) < today() ? 'Ended' : r.effectiveFrom.slice(0, 10) > today() ? 'Not started' : r.effectiveTo ? 'Ends soon' : 'In force')

export default function Tax() {
  const [params, setParams] = useSearchParams(), tab = params.get('tab') === 'rules' ? 'rules' : 'us'
  return (
    <div>
      <PageHeader title="GST and our details" sub="What our own invoices say, and the GST rates every hospital can choose from." />
      <div className="mb-5"><Tabs value={tab} onChange={(t) => setParams(t === 'us' ? {} : { tab: t }, { replace: true })} tabs={[{ key: 'us', label: 'Our details' }, { key: 'rules', label: 'GST rates and rules' }]} /></div>
      {tab === 'us' ? <OurDetails /> : <Rules />}
    </div>
  )
}

function OurDetails() {
  const q = useQuery({ queryKey: ['operator-profile'], queryFn: () => api<OperatorAnswer>('/platform/operator-profile') })
  return <Load q={q} what="Our details">{(d) => <OurForm key={d.profile ? 'saved' : 'new'} saved={d} />}</Load>
}

function OurForm({ saved }: { saved: OperatorAnswer }) {
  const qc = useQueryClient()
  const p = saved.profile
  const [f, setF] = useState({ legalName: p?.legalName ?? '', address: p?.address ?? '', stateCode: p?.stateCode ?? '', gstin: p?.gstin ?? '', sacCode: p?.sacCode ?? '', gstPercent: p?.gstPercent ? String(p.gstPercent) : '', email: p?.email ?? '', phone: p?.phone ?? '', invoiceSeries: p?.invoiceSeries ?? 'SWA' })
  const [touched, setTouched] = useState(false)
  const set = (patch: Partial<typeof f>) => { setTouched(true); setF({ ...f, ...patch }) }
  const save = useMutation({
    mutationFn: () => api('/platform/operator-profile', { method: 'PUT', body: JSON.stringify({ ...f, stateCode: f.gstin ? f.gstin.slice(0, 2) : f.stateCode, sacCode: f.gstin ? f.sacCode : '', gstPercent: f.gstin ? Number(f.gstPercent) : null }) }),
    onSuccess: () => { toast('Our details saved'); setTouched(false); void qc.invalidateQueries({ queryKey: ['operator-profile'] }) },
  })
  useLeaveWarning(touched)
  const err = (k: string) => fieldError(save.error, k)
  const ready = f.legalName.trim().length >= 3 && f.address.trim().length >= 5 && /^[A-Z0-9]{1,3}$/.test(f.invoiceSeries) && (f.gstin ? f.gstin.length === 15 && gstinReady(f.gstin) && !!f.gstPercent && !!f.sacCode && hsnReady(f.sacCode) : !!f.stateCode)
  return (
    <form className="max-w-2xl space-y-5" onSubmit={(e: FormEvent) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
      {!p?.gstin && <Notice title="Our own GSTIN is not set">Subscription invoices to hospitals carry no GST and are not tax invoices, so hospitals cannot claim credit on them. Enter the GSTIN if we are registered. If we are not, this is correct as it is.</Notice>}
      <p className="text-sm text-muted">Printed on every invoice we send to a hospital. A change applies to new invoices; old ones keep what they had.</p>
      <Field label="Legal name" required error={err('legalName')}><input className={inputCls} required minLength={3} maxLength={150} value={f.legalName} onChange={(e) => set({ legalName: e.target.value })} /></Field>
      <Field label="Address" required error={err('address')}><textarea className={`${inputCls} min-h-20`} required minLength={5} maxLength={300} value={f.address} onChange={(e) => set({ address: e.target.value })} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="GSTIN" hint="Leave it empty if we are not registered" error={err('gstin')}><GstinInput value={f.gstin} onChange={(gstin) => set({ gstin })} /></Field>
        <Field label="State" error={err('stateCode')}>{f.gstin ? <StateSelect value={gstinReady(f.gstin) ? f.gstin.slice(0, 2) : ''} onChange={() => undefined} disabled placeholder="From the GSTIN" /> : <StateSelect value={f.stateCode} onChange={(stateCode) => set({ stateCode })} />}</Field>
        {f.gstin && <>
          <Field label="GST rate on the subscription" required error={err('gstPercent')}><Select value={f.gstPercent} onChange={(gstPercent) => set({ gstPercent })} placeholder="Choose the rate" options={saved.serviceRates.map((r) => ({ value: String(r), label: `${r}%` }))} /></Field>
          <Field label="Service code (SAC)" required error={err('sacCode')}><HsnInput value={f.sacCode} onChange={(sacCode) => set({ sacCode })} /></Field>
        </>}
        <Field label="Billing email" error={err('email')}><input type="email" className={inputCls} maxLength={120} value={f.email} onChange={(e) => set({ email: e.target.value })} /></Field>
        <Field label="Phone" error={err('phone')}><input className={inputCls} maxLength={20} value={f.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
        <Field label="Invoice numbers start with" required error={err('invoiceSeries')} hint="Up to 3 letters or digits"><input className={`${inputCls} font-mono`} maxLength={3} value={f.invoiceSeries} onChange={(e) => set({ invoiceSeries: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} /></Field>
      </div>
      {f.gstin && <p className="text-xs text-muted">{!hsnReady(f.sacCode) ? HSN_HINT : 'Ask your accountant for the service code and rate of a software subscription. We do not fill them in for you.'}</p>}
      <Problem error={restOf(save.error, 'legalName', 'address', 'gstin', 'stateCode', 'gstPercent', 'sacCode', 'email', 'phone', 'invoiceSeries')} />
      <Button type="submit" disabled={!touched || !ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save our details'}</Button>
    </form>
  )
}

function Rules() {
  const q = useQuery({ queryKey: ['gst-rules'], queryFn: () => api<Rule[]>('/platform/gst-rules') })
  const [kind, setKind] = useState<Kind>('GOODS_RATE')
  const [adding, setAdding] = useState(false)
  const [ending, setEnding] = useState<Rule | null>(null)
  return (
    <div className="space-y-4">
      <Notice title="These apply to every hospital">Add a rule only from an official notification. A rate is never rewritten: end the old one and add the new one with its dates. Medicines on an ended rate go into each hospital's tax check; nothing on them changes by itself.</Notice>
      <Toolbar>
        <div className="w-56"><Select value={kind} onChange={setKind} ariaLabel="Which rules" options={(Object.keys(KIND) as Kind[]).map((k) => ({ value: k, label: KIND[k] }))} /></div>
        <Button className="ml-auto" onClick={() => setAdding(true)}><Plus size={16} /> Add a rule</Button>
      </Toolbar>
      <Load q={q} what="The GST rules">{(all) => {
        const rows = all.filter((r) => r.kind === kind)
        return rows.length === 0 ? <Empty>There is no rule of this kind yet.</Empty> : (
          <Table label={KIND[kind]} minWidth={760} head={['Rule', { label: 'Rate', right: true }, 'From', 'To', 'Source', { label: '', sr: 'Actions' }]}>
            {rows.map((r) => (
              <tr key={r.id} className={clsx('align-top', state(r) === 'Ended' && 'text-muted')}>
                <td><span className="font-medium">{r.label}</span>{r.kind === 'ROOM_RENT' && <span className="block text-xs text-muted">Above {rupees(r.thresholdPaise ?? 0)} a day, except {r.exemptWardKinds.join(', ') || 'none'}</span>}<span className="block text-xs text-muted">{state(r)}</span></td>
                <td className={`${numCls} font-semibold`}>{r.ratePercent === null ? 'Nil' : `${r.ratePercent}%`}</td><td className="whitespace-nowrap">{fmtDate(r.effectiveFrom)}</td><td className="whitespace-nowrap">{r.effectiveTo ? fmtDate(r.effectiveTo) : 'No end'}</td>
                <td className="max-w-sm break-words text-xs">{r.sourceUrl ? <a className="text-brand-700 underline" href={r.sourceUrl} target="_blank" rel="noopener noreferrer">{r.source}</a> : r.source}</td>
                <td className="text-right">{state(r) !== 'Ended' && <Button size="sm" variant="ghost" aria-label={`End ${r.label}`} onClick={() => setEnding(r)}>End</Button>}</td>
              </tr>
            ))}
          </Table>
        )
      }}</Load>
      {adding && <AddRule kind={kind} onClose={() => setAdding(false)} />}
      {ending && <EndRule rule={ending} onClose={() => setEnding(null)} />}
    </div>
  )
}

function EndRule({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const qc = useQueryClient()
  const [last, setLast] = useState('')
  const end = useMutation({ mutationFn: () => api(`/platform/gst-rules/${rule.id}/end`, { method: 'POST', body: JSON.stringify({ effectiveTo: last }) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['gst-rules'] }); toast(`${rule.label} ends on ${fmtDate(last)}`); onClose() } })
  return (
    <Modal title={`End ${rule.label}`} onClose={onClose}>
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); end.mutate() }}>
        <Field label="Last day it applies"><input type="date" className={inputCls} required min={rule.effectiveFrom.slice(0, 10)} value={last} onChange={(e) => setLast(e.target.value)} autoFocus /></Field>
        <p className="text-muted">From the next day no hospital can choose it, and items still on it are marked for their accountant. Bills already issued stay as they are.</p>
        <Problem error={end.error} />
        <div className="flex gap-2"><Button type="button" variant="ghost" className="flex-1" onClick={onClose}>Go back</Button><Button type="submit" className="flex-1" disabled={!last || end.isPending}>End it for every hospital</Button></div>
      </form>
    </Modal>
  )
}

function AddRule({ kind: first, onClose }: { kind: Kind; onClose: () => void }) {
  const qc = useQueryClient()
  const [kind, setKind] = useState<Kind>(first)
  const [f, setF] = useState({ label: '', rate: '', limit: '', from: '', to: '', source: '', url: '' })
  const [wards, setWards] = useState<string[]>(['ICU', 'NICU'])
  const add = useMutation({
    mutationFn: () => api('/platform/gst-rules', { method: 'POST', body: JSON.stringify({
      kind, label: f.label, ratePercent: kind === 'NIL_MEDICINE' ? undefined : Number(f.rate), thresholdPaise: kind === 'ROOM_RENT' ? Math.round(Number(f.limit) * 100) : undefined, exemptWardKinds: kind === 'ROOM_RENT' ? wards : [],
      effectiveFrom: f.from, effectiveTo: f.to || undefined, source: f.source, sourceUrl: f.url || undefined }) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['gst-rules'] }); toast(`${f.label} added for every hospital`); onClose() },
  })
  const ready = f.label.trim().length >= 2 && !!f.from && f.source.trim().length >= 10 && (kind === 'NIL_MEDICINE' || Number(f.rate) > 0) && (kind !== 'ROOM_RENT' || f.limit !== '')
  return (
    <Modal title="Add a GST rule" onClose={onClose} size="lg" dirty={!!(f.label || f.source || f.from)}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); add.mutate() }}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Kind"><Select value={kind} onChange={setKind} options={(Object.keys(KIND) as Kind[]).map((k) => ({ value: k, label: KIND[k] }))} /></Field>
          <Field label={kind === 'NIL_MEDICINE' ? 'Name of the medicine, as in the notification' : 'What it covers'}><input className={inputCls} required maxLength={200} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
          {kind !== 'NIL_MEDICINE' && <Field label="GST rate (%), central and State together"><input className={inputCls} inputMode="numeric" maxLength={3} value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value.replace(/\D/g, '') })} /></Field>}
          {kind === 'ROOM_RENT' && <Field label="Taxed above (₹ a day)"><input className={inputCls} inputMode="numeric" value={f.limit} onChange={(e) => setF({ ...f, limit: e.target.value.replace(/\D/g, '') })} /></Field>}
          <Field label="First day"><input type="date" className={inputCls} required value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label="Last day (optional)"><input type="date" className={inputCls} min={f.from} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        </div>
        {kind === 'ROOM_RENT' && <fieldset className="text-sm"><legend className="mb-1 font-medium">Never taxed</legend><div className="flex flex-wrap gap-4">{['ICU', 'NICU'].map((w) => <label key={w} className="flex items-center gap-2"><input type="checkbox" checked={wards.includes(w)} onChange={(e) => setWards(e.target.checked ? [...wards, w] : wards.filter((x) => x !== w))} /> {w === 'ICU' ? 'ICU, CCU and ICCU wards' : 'NICU wards'}</label>)}</div><p className="mt-2 text-xs text-muted">The room rule in force now ends by itself the day before this one starts.</p></fieldset>}
        <Field label="Notification, with its number and date"><input className={inputCls} required minLength={10} maxLength={500} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} placeholder="Notification 9/2025-Central Tax (Rate), 17 September 2025" /></Field>
        <Field label="Link to the official text (optional)"><input type="url" className={inputCls} maxLength={500} value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://egazette.gov.in/…" /></Field>
        <Problem error={add.error} />
        <Button type="submit" className="w-full" disabled={!ready || add.isPending}>{add.isPending ? 'Adding…' : 'Add for every hospital'}</Button>
      </form>
    </Modal>
  )
}
