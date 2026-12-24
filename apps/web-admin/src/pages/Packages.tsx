import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { contents, Progress, SaleModal } from '../components/PatientPackages'
import Select from '../components/Select'
import { Empty, Problem, Loading, LoadError, MoneyInput, Pill, Tabs, toPaise } from '../components/States'
import { HSN_HINT, HsnInput, hsnReady } from '../components/TaxFields'
import { Button, Field, inputCls, Modal } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { KIND_LABEL, SALE_STATE, WARD_KIND, type CarePackage, type ItemKind, type Sale } from '../lib/packages'
import { fmtDay, isoDay } from '../lib/payers'
import { treatmentInput, treatmentOf, treatmentOptions, type Treatment } from '../lib/tax'
import type { FeeItem, LabTest, TaxSetup } from '../lib/types'

interface Row { kind: ItemKind; ref: string; value: string }
const ITEM_KIND: { value: ItemKind; label: string }[] = [{ value: 'FEE', label: 'Service or visit' }, { value: 'LAB_TEST', label: 'Lab test' }, { value: 'ROOM_DAY', label: 'Room days' }, { value: 'MEDICINE', label: 'Medicines up to' }]

function Editor({ pack: p, onClose }: { pack?: CarePackage; onClose: () => void }) {
  const qc = useQueryClient()
  const { me, can, hasFeature } = useAuth()
  const fees = useQuery({ queryKey: ['fee-items'], queryFn: () => api<FeeItem[]>('/fee-items') })
  const tests = useQuery({ queryKey: ['lab-tests'], queryFn: () => api<LabTest[]>('/lab/tests'), enabled: can('lab:read') && hasFeature('lab') })
  const [f, setF] = useState({ code: p?.code ?? '', name: p?.name ?? '', kind: p?.kind ?? 'PROCEDURE', price: p ? String(p.pricePaise / 100) : '', sac: p?.sacCode ?? '', days: String(p?.validDays ?? 30), fee: String(p?.cancelFeePercent ?? 0), from: p?.onSaleFrom?.slice(0, 10) ?? '', until: p?.onSaleUntil?.slice(0, 10) ?? '', terms: p?.terms ?? '', branches: p?.branchIds ?? [], active: p?.active ?? true })
  const setup = useQuery({ queryKey: ['tax-setup'], queryFn: () => api<TaxSetup>('/billing/tax-setup') })
  const [tax, setTax] = useState<Treatment>(p ? treatmentOf(p) : 'UNSPECIFIED')
  const [rows, setRows] = useState<Row[]>(p?.items.map((i) => ({ kind: i.kind, ref: i.feeItemId ?? i.labTestId ?? i.wardKind ?? '', value: i.kind === 'MEDICINE' ? String((i.limitPaise ?? 0) / 100) : String(i.quantity) })) ?? [{ kind: 'FEE', ref: '', value: '1' }])
  const row = (i: number, x: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...x } : r)))
  const digits = (key: 'days' | 'fee', max: number) => <input className={inputCls} inputMode="numeric" value={f[key]} onChange={(e) => { const v = e.target.value.replace(/\D/g, ''); if (Number(v) <= max) setF({ ...f, [key]: v }) }} />
  const priceOf = (r: Row) => (r.kind === 'FEE' ? fees.data?.find((x) => x.id === r.ref)?.pricePaise : r.kind === 'LAB_TEST' ? tests.data?.find((x) => x.id === r.ref)?.pricePaise : r.kind === 'ROOM_DAY' ? p?.items.find((x) => x.wardKind === r.ref)?.listPaise : undefined) ?? 0
  const list = rows.reduce((a, r) => a + (r.kind === 'MEDICINE' ? toPaise(r.value) : Number(r.value || 0) * priceOf(r)), 0)
  const save = useMutation({
    mutationFn: () => {
      const items = rows.map((r) => (r.kind === 'MEDICINE' ? { kind: r.kind, limitPaise: toPaise(r.value) } : { kind: r.kind, quantity: Number(r.value), ...(r.kind === 'FEE' ? { feeItemId: r.ref } : r.kind === 'LAB_TEST' ? { labTestId: r.ref } : { wardKind: r.ref }) }))
      const body = { name: f.name.trim(), pricePaise: toPaise(f.price), ...(p && tax === treatmentOf(p) ? {} : treatmentInput(tax)), sacCode: f.sac || null, validDays: Number(f.days), cancelFeePercent: Number(f.fee || 0), onSaleFrom: f.from || null, onSaleUntil: f.until || null, terms: f.terms.trim() || null, branchIds: f.branches, items, ...(p ? { active: f.active } : { code: f.code.trim(), kind: f.kind }) }
      return api(p ? `/packages/${p.id}` : '/packages', { method: p ? 'PATCH' : 'POST', body: JSON.stringify(body) })
    }, onSuccess: () => { void qc.invalidateQueries({ queryKey: ['packages'] }); onClose() },
  })
  const ok = f.name.trim().length > 2 && (p || f.code.trim().length > 1) && f.price !== '' && hsnReady(f.sac) && Number(f.days) > 0 && rows.length > 0 && rows.every((r) => Number(r.value) > 0 && (r.kind === 'MEDICINE' || r.ref))
  return (
    <Modal title={p ? p.name : 'New package'} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        {p && p.sold > 0 && <p className="rounded-xl bg-surface px-3 py-2 text-sm text-muted ring-1 ring-line">Sold {p.sold} time{p.sold > 1 ? 's' : ''}. Those keep the price and items they were sold with. Changes here apply to new sales.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><input className={inputCls} autoFocus={!p} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Code"><input className={inputCls} disabled={!!p} value={f.code} placeholder="Such as KNEE-01" onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '') })} /></Field>
          <Field label="Type">{p ? <input className={inputCls} disabled value={KIND_LABEL[p.kind]} /> : <Select ariaLabel="Type" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={[{ value: 'PROCEDURE', label: 'Procedure', hint: 'With a stay or day care' }, { value: 'CHECKUP', label: 'Health check', hint: 'Its tests go to the lab when sold' }]} />}</Field>
          <Field label="Price (₹)"><MoneyInput value={f.price} onChange={(price) => setF({ ...f, price })} /></Field>
        </div>
        <fieldset className="space-y-2"><legend className="mb-1.5 text-sm font-medium">What is included</legend>
          {fees.error && <LoadError what="Your price list" error={fees.error} retry={() => void fees.refetch()} />}
          {rows.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <div className="w-44 shrink-0"><Select ariaLabel="Kind of item" value={r.kind} onChange={(kind) => row(i, { kind, ref: '', value: kind === 'MEDICINE' ? '' : '1' })} options={ITEM_KIND.filter((k) => k.value !== 'LAB_TEST' || !!tests.data || r.kind === 'LAB_TEST')} /></div>
              {r.kind !== 'MEDICINE' && <div className="min-w-0 flex-1 basis-full sm:basis-auto"><Select ariaLabel="Item" value={r.ref} onChange={(ref) => row(i, { ref })} placeholder={r.kind === 'ROOM_DAY' ? 'Kind of room' : 'Choose'} options={r.kind === 'FEE' ? (fees.data ?? []).map((x) => ({ value: x.id, label: x.name, hint: rupees(x.pricePaise) })) : r.kind === 'LAB_TEST' ? (tests.data ?? []).map((x) => ({ value: x.id, label: x.name, hint: rupees(x.pricePaise) })) : Object.entries(WARD_KIND).map(([value, label]) => ({ value, label }))} /></div>}
              <MoneyInput label={r.kind === 'MEDICINE' ? 'Limit in rupees' : 'How many'} className={r.kind === 'MEDICINE' ? '!w-32' : '!w-20'} placeholder={r.kind === 'MEDICINE' ? '₹' : ''} value={r.value} onChange={(v) => row(i, { value: r.kind === 'MEDICINE' ? v : v.replace(/\D/g, '') })} />
              <button type="button" aria-label="Remove this item" className="rounded-lg p-2 text-muted hover:text-red-600 focus-visible:ring-2 focus-visible:ring-brand-300" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
            </div>
          ))}
          <button type="button" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700" onClick={() => setRows([...rows, { kind: 'FEE', ref: '', value: '1' }])}><Plus size={14} /> Add an item</button>
          {list > 0 && <p className="text-sm text-muted">At your price list these come to {rupees(list)}{rows.some((r) => r.kind === 'ROOM_DAY' && !priceOf(r)) ? ', without the room days' : ''}.</p>}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="GST, included in the price"><Select ariaLabel="GST" value={tax} onChange={setTax} options={treatmentOptions(setup.data?.serviceRates ?? [], { goods: false, saved: p ? treatmentOf(p) : undefined, undecided: true })} /></Field>
          <Field label="Service code (SAC), optional"><HsnInput value={f.sac} onChange={(sac) => setF({ ...f, sac })} list="package-sac" placeholder="999312" /></Field>
        </div>
        <datalist id="package-sac">{setup.data?.sacChoices.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</datalist>
        <p className="text-xs text-muted">{!hsnReady(f.sac) ? HSN_HINT : tax === 'UNSPECIFIED' ? 'GST is not decided, so none is shown on its bills. Treatment by a hospital is exempt; cosmetic work is not. Ask your accountant.' : 'The whole package is billed as one line with this tax.'}</p>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Good for (days)">{digits('days', 730)}</Field><Field label="Cancellation fee (%)">{digits('fee', 100)}</Field><Field label="On sale from"><input type="date" className={inputCls} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field><Field label="On sale until"><input type="date" className={inputCls} min={f.from} value={f.until} onChange={(e) => setF({ ...f, until: e.target.value })} /></Field>
        </div>
        {(me?.branches.length ?? 0) > 1 && <fieldset><legend className="mb-1.5 text-sm font-medium">Offered at</legend><div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">{me?.branches.map((b) => <label key={b.id} className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={f.branches.includes(b.id)} onChange={(e) => setF({ ...f, branches: e.target.checked ? [...f.branches, b.id] : f.branches.filter((x) => x !== b.id) })} />{b.name}</label>)}</div><p className="mt-1 text-xs text-muted">{f.branches.length ? 'Only at the ticked branches.' : 'None ticked means every branch.'}</p></fieldset>}
        <Field label="Terms told to the patient"><textarea className={inputCls} rows={2} value={f.terms} onChange={(e) => setF({ ...f, terms: e.target.value })} /></Field>
        {p && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />On offer</label>}
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={!ok || save.isPending}>{save.isPending ? 'Saving…' : 'Save package'}</Button>
      </form>
    </Modal>
  )
}

function Offer() {
  const { can, canStart } = useAuth()
  const [open, setOpen] = useState<CarePackage | 'new' | null>(null)
  const q = useQuery({ queryKey: ['packages', 'all'], queryFn: () => api<CarePackage[]>('/packages?all=true') })
  const manage = can('packages:manage') && canStart()
  const add = manage ? <Button onClick={() => setOpen('new')}><Plus size={15} /> New package</Button> : undefined
  if (q.isLoading) return <Loading />
  if (q.error) return <LoadError what="Packages" error={q.error} retry={() => void q.refetch()} />
  return (
    <div className="space-y-3">
      {!!q.data?.length && add && <div className="flex justify-end">{add}</div>}
      {!q.data?.length ? <Empty action={add}>No packages yet. Put a procedure or a health check together at one price, with what it includes.</Empty> : (
        <ul className="grid gap-3 lg:grid-cols-2">{q.data.map((p) => (
          <li key={p.id} className={clsx('flex flex-col gap-2 rounded-2xl p-4 text-sm ring-1 ring-line', !p.active && 'bg-surface text-muted')}>
            <div className="flex flex-wrap items-center gap-2"><p className="mr-auto font-semibold">{p.name} <span className="font-normal text-muted">{p.code}</span></p><Pill className="bg-surface text-muted ring-1 ring-line">{KIND_LABEL[p.kind]}</Pill>{!p.onSale && <Pill className="bg-stone-200 text-stone-700">{p.active ? 'Not on sale today' : 'Not on offer'}</Pill>}</div>
            <p><span className="text-lg font-bold">{rupees(p.pricePaise)}</span>{p.listPaise > 0 && <span className="ml-2 text-muted">{rupees(p.listPaise)} at your price list</span>}</p>
            <p>{contents(p.items)}</p>
            {p.items.some((i) => !i.live) && <p className="font-medium text-amber-800">{p.items.filter((i) => !i.live).map((i) => i.label).join(', ')} is no longer on your list. Change the package before selling it.</p>}
            <div className="mt-auto flex items-center gap-3 pt-1"><span className="mr-auto text-xs text-muted">Good for {p.validDays} days · sold {p.sold} time{p.sold === 1 ? '' : 's'}{p.onSaleUntil ? ` · on sale until ${fmtDay(p.onSaleUntil)}` : ''}</span>{manage && <Button variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setOpen(p)}>Edit</Button>}</div>
          </li>
        ))}</ul>
      )}
      {open && <Editor pack={open === 'new' ? undefined : open} onClose={() => setOpen(null)} />}
    </div>
  )
}

function Sold() {
  const [state, setState] = useState('ACTIVE')
  const [find, setFind] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['package-sales', state, find], queryFn: () => api<Sale[]>(`/package-sales?${new URLSearchParams({ ...(state ? { state } : {}), ...(find.trim() ? { q: find.trim() } : {}) })}`) })
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2"><input aria-label="Find a package" placeholder="Patient or package number" className={`${inputCls} max-w-xs`} value={find} onChange={(e) => setFind(e.target.value)} /><div className="w-44"><Select ariaLabel="State" value={state} onChange={setState} options={[{ value: '', label: 'All' }, ...Object.entries(SALE_STATE).map(([value, x]) => ({ value, label: x.label }))]} /></div></div>
      {q.isLoading ? <Loading /> : q.error ? <LoadError what="Sold packages" error={q.error} retry={() => void q.refetch()} /> : !q.data?.length ? <Empty>{find || state ? 'No sold package matches.' : 'No package has been sold yet. Sell one from the patient’s page.'}</Empty> : (
        <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[780px] text-left text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{['Patient', 'Package', 'Used', 'Good until', 'Bill', 'State'].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">{q.data.map((s) => (
            <tr key={s.id} className="cursor-pointer hover:bg-surface" onClick={() => setOpen(s.id)}><td className="px-4 py-3"><Link className="font-semibold hover:underline" to={`/patients/${s.patient.id}`} onClick={(e) => e.stopPropagation()}>{s.patient.fullName}</Link><p className="text-xs text-muted">{s.patient.patientNo}</p></td><td className="px-4"><button className="rounded text-left font-medium outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{s.name}</button><p className="text-xs text-muted">{s.saleNo} · {fmtDate(s.soldAt)}</p></td><td className="w-40 px-4"><Progress sale={s} /><p className="mt-1 text-xs text-muted">{s.progressPct}%</p></td><td className="px-4">{fmtDay(s.expiresOn)}</td><td className="px-4">{s.invoice ? <>{s.invoice.invoiceNo}{s.invoice.totalPaise > s.invoice.paidPaise && s.invoice.status !== 'VOID' && <p className="text-xs font-semibold text-red-600">{rupees(s.invoice.totalPaise - s.invoice.paidPaise)} due</p>}</> : 'At discharge'}</td><td className="px-4"><Pill className={SALE_STATE[s.state].cls}>{SALE_STATE[s.state].label}</Pill></td></tr>
          ))}</tbody></table></div>
      )}
      {open && <SaleModal id={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

interface ReportRow { packageId: string; name: string; sold: number; cancelled: number; finished: number; incomePaise: number; usedPaise: number; differencePaise: number; refundedPaise: number; keptOnCancelPaise: number; unusedPaise: number; unused: { label: string; quantity: number }[] }
function Report() {
  const [from, setFrom] = useState(`${isoDay().slice(0, 8)}01`)
  const [to, setTo] = useState(isoDay())
  const q = useQuery({ queryKey: ['package-report', from, to], queryFn: () => api<{ packages: ReportRow[] }>(`/packages/report?from=${from}&to=${to}`), enabled: !!from && !!to && from <= to })
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3"><Field label="Sold from"><input type="date" className={inputCls} max={to} value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="To"><input type="date" className={inputCls} max={isoDay()} value={to} onChange={(e) => setTo(e.target.value)} /></Field></div>
      {q.isLoading ? <Loading /> : q.error ? <LoadError what="The report" error={q.error} retry={() => void q.refetch()} /> : !q.data?.packages.length ? <Empty>No package was sold in these days.</Empty> : (
        <><div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[860px] text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{['Package', 'Sold', 'Cancelled', 'Sold for', 'Used, at list price', 'Difference', 'Kept on cancelling', 'Refunded', 'Never used'].map((h, i) => <th key={h} className={clsx('px-4 py-3', i ? 'text-right' : 'text-left')}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line text-right">{q.data.packages.map((r) => <tr key={r.packageId}><td className="px-4 py-3 text-left font-semibold">{r.name}{r.unused.length > 0 && <p className="text-xs font-normal text-muted">Not used in finished ones: {r.unused.slice(0, 3).map((u) => `${u.label} ${u.quantity}`).join(', ')}</p>}</td><td className="px-4">{r.sold}</td><td className="px-4">{r.cancelled || '-'}</td><td className="px-4">{rupees(r.incomePaise)}</td><td className="px-4">{rupees(r.usedPaise)}</td><td className={clsx('px-4 font-bold', r.differencePaise < 0 && 'text-red-600')}>{rupees(r.differencePaise)}</td><td className="px-4">{r.keptOnCancelPaise ? rupees(r.keptOnCancelPaise) : '-'}</td><td className="px-4">{r.refundedPaise ? rupees(r.refundedPaise) : '-'}</td><td className="px-4">{r.unusedPaise ? rupees(r.unusedPaise) : '-'}</td></tr>)}</tbody></table></div>
          <p className="text-xs text-muted">Used items are valued at your price list. The hospital's own cost of a procedure is not recorded, so this is not profit.</p></>
      )}
    </div>
  )
}

export default function Packages() {
  const [tab, setTab] = useState<'offer' | 'sold' | 'report'>('offer')
  return (
    <div className="space-y-5 pb-6">
      <div><h1 className="text-2xl font-bold tracking-tight">Packages</h1><p className="text-sm text-muted">Procedures and health checks at one price, and how much of each has been used.</p></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'offer', label: 'On offer' }, { key: 'sold', label: 'Sold' }, { key: 'report', label: 'Price against use' }]} />
      {tab === 'offer' ? <Offer /> : tab === 'sold' ? <Sold /> : <Report />}
    </div>
  )
}
