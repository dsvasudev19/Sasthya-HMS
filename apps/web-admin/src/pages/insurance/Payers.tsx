import { fieldError, numCls, restOf, Table, toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Empty, Problem, Loading, LoadError, Pill } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { PackageList } from './Scheme'
import { PAYER_KIND, type ChecklistItem, type Payer } from '../../lib/payers'

function PayerModal({ payer, onClose }: { payer?: Payer; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: payer?.name ?? '', kind: payer?.kind ?? 'INSURER', creditDays: String(payer?.creditDays ?? 30), queryDays: payer?.queryDays === null || payer === undefined ? '' : String(payer.queryDays), preauthHours: payer?.preauthHours?.toString() ?? '', submitDays: payer?.submitDays?.toString() ?? '', contactEmail: payer?.contactEmail ?? '', contactPhone: payer?.contactPhone ?? '', active: payer?.active ?? true })
  const [list, setList] = useState<ChecklistItem[]>(payer?.checklist ?? [])
  const [start] = useState(() => JSON.stringify([f, list])), e = (k: string) => fieldError(save.error, k)
  const save = useMutation({
    mutationFn: () => payer
      ? api(`/insurance/payers/${payer.id}`, { method: 'PATCH', body: JSON.stringify({ name: f.name.trim(), creditDays: Number(f.creditDays), queryDays: f.queryDays === '' ? null : Number(f.queryDays), preauthHours: f.preauthHours === '' ? null : Number(f.preauthHours), submitDays: f.submitDays === '' ? null : Number(f.submitDays), contactEmail: f.contactEmail.trim() || null, contactPhone: f.contactPhone.trim() || null, active: f.active, checklist: list.filter((c) => c.label.trim().length > 1) }) })
      : api('/insurance/payers', { method: 'POST', body: JSON.stringify({ name: f.name.trim(), kind: f.kind, creditDays: Number(f.creditDays), queryDays: f.queryDays === '' ? undefined : Number(f.queryDays), preauthHours: f.preauthHours === '' ? undefined : Number(f.preauthHours), submitDays: f.submitDays === '' ? undefined : Number(f.submitDays), contactEmail: f.contactEmail.trim() || undefined, contactPhone: f.contactPhone.trim() || undefined }) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['payers'] }); void qc.invalidateQueries({ queryKey: ['companies'] }); toast(payer ? `${f.name.trim()} saved` : `${f.name.trim()} added`); onClose() },
  })
  const row = (i: number, p: Partial<ChecklistItem>) => setList(list.map((x, j) => (j === i ? { ...x, ...p } : x)))
  return (
    <Modal title={payer ? payer.name : 'Add an insurer or TPA'} onClose={onClose} size="lg" dirty={JSON.stringify([f, list]) !== start}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!save.isPending) save.mutate() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" required error={e('name')}><input className={inputCls} autoFocus={!payer} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Type">{payer ? <input className={inputCls} disabled value={PAYER_KIND[payer.kind]} /> : <Select ariaLabel="Type" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={(['INSURER', 'TPA', 'GOVERNMENT'] as const).map((value) => ({ value, label: PAYER_KIND[value] }))} />}</Field>
          <Field label="Pays within (days)" required error={e('creditDays')} hint="Claims older than this are shown as late"><input className={inputCls} inputMode="numeric" value={f.creditDays} onChange={(e) => setF({ ...f, creditDays: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></Field>
          <Field label="Queries to be answered within (days)" error={e('queryDays')}><input className={inputCls} inputMode="numeric" value={f.queryDays} placeholder="If they have told you" onChange={(e) => setF({ ...f, queryDays: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></Field>
          {f.kind === 'GOVERNMENT' && <>
            <Field label="Ask for pre-auth within (hours of admission)" error={e('preauthHours')} hint="From your agreement with the scheme"><input className={inputCls} inputMode="numeric" value={f.preauthHours} onChange={(e) => setF({ ...f, preauthHours: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></Field>
            <Field label="Send the claim within (days of discharge)" error={e('submitDays')} hint="Late claims are shown on the claim and in Tasks"><input className={inputCls} inputMode="numeric" value={f.submitDays} onChange={(e) => setF({ ...f, submitDays: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></Field>
          </>}
          <Field label="Email" error={e('contactEmail')}><input type="email" className={inputCls} value={f.contactEmail} onChange={(e) => setF({ ...f, contactEmail: e.target.value })} /></Field>
          <Field label="Phone" error={e('contactPhone')}><input className={inputCls} value={f.contactPhone} onChange={(e) => setF({ ...f, contactPhone: e.target.value })} /></Field>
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
        {payer && !f.active && payer.active && <p className="text-xs text-muted">New claims and policies can no longer choose them. Claims already open go on as before.</p>}
        <Problem error={restOf(save.error, 'name', 'creditDays', 'queryDays', 'preauthHours', 'submitDays', 'contactEmail', 'contactPhone')} />
        <Button type="submit" className="w-full" disabled={f.name.trim().length < 2 || !f.creditDays || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
      </form>
    </Modal>
  )
}

export default function Payers() {
  const { can, canStart } = useAuth()
  const [open, setOpen] = useState<Payer | 'new' | null>(null), [packs, setPacks] = useState<Payer | null>(null)
  const q = useQuery({ queryKey: ['payers'], queryFn: () => api<Payer[]>('/insurance/payers') })
  const manage = can('insurance:manage') && canStart('insurance')
  const rows = (q.data ?? []).filter((p) => p.kind !== 'CORPORATE')
  const add = manage ? <Button onClick={() => setOpen('new')}><Plus size={15} /> Add insurer or TPA</Button> : undefined
  if (q.isLoading) return <Loading />
  if (q.error) return <LoadError what="Insurers" error={q.error} retry={() => void q.refetch()} />
  return (
    <div className="space-y-3">
      {rows.length > 0 && <div className="flex justify-end">{add}</div>}
      {rows.length === 0 ? <Empty action={add}>Add the insurers, TPAs and government schemes you work with.</Empty> : (
        <Table label="Insurers and TPAs" minWidth={700} head={['Name', 'Type', { label: 'Pays within', right: true }, 'Papers they ask for', 'Packages', ...(manage ? [{ label: '', sr: 'Actions' }] : [])]}>{rows.map((p) => (
          <tr key={p.id} className={p.active ? '' : 'text-muted'}>
            <td>{manage ? <button type="button" className="text-left font-semibold text-brand-700 hover:underline" onClick={() => setOpen(p)}>{p.name}</button> : <span className="font-semibold">{p.name}</span>}{!p.active && <Pill className="ml-2 bg-surface text-muted ring-1 ring-line">Switched off</Pill>}</td>
            <td>{PAYER_KIND[p.kind]}</td><td className={numCls}>{p.creditDays} days</td><td>{p.checklist.length ? `${p.checklist.length} on the list` : <span className="text-muted">No list yet</span>}</td>
            <td>{p.kind === 'GOVERNMENT' ? <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => setPacks(p)}>Open the list</button> : <span className="text-muted">-</span>}</td>
            {manage && <td className="text-right"><Button size="sm" variant="ghost" aria-label={`Change ${p.name}`} onClick={() => setOpen(p)}>Change</Button></td>}
          </tr>
        ))}</Table>
      )}
      {packs && <PackageList payer={packs} onClose={() => setPacks(null)} />}
      {open && <PayerModal payer={open === 'new' ? undefined : open} onClose={() => setOpen(null)} />}
    </div>
  )
}
