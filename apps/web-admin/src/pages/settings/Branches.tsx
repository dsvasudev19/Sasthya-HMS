import { Empty, Pill, Problem, RowMenu, Table, toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ConfirmModal, Load, Notice } from '../../components/States'
import { GstinInput, gstinReady } from '../../components/TaxFields'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { ApiError, api } from '../../lib/api'
import { fieldError, restOf } from '../../lib/unsaved'

interface BranchRow { id: string; code: string; name: string; address: string | null; phone: string | null; isMain: boolean; active: boolean; gstin: string | null; drugLicence: string | null; invoiceSeries: string | null; photoUrl: string | null }
const FIELDS = ['code', 'name', 'address', 'phone', 'gstin', 'drugLicence', 'invoiceSeries', 'photoUrl'] as const

function BranchForm({ b, onClose, onDone }: { b: BranchRow | null; onClose: () => void; onDone: () => void }) {
  const start = { code: b?.code ?? '', name: b?.name ?? '', address: b?.address ?? '', phone: b?.phone ?? '', gstin: b?.gstin ?? '', drugLicence: b?.drugLicence ?? '', invoiceSeries: b?.invoiceSeries ?? '', photoUrl: b?.photoUrl ?? '' }
  const [f, setF] = useState(start)
  const set = (k: (typeof FIELDS)[number], v: string) => setF((o) => ({ ...o, [k]: v }))
  const save = useMutation({
    // An empty GSTIN or licence means "use the hospital's"; an empty series leaves the one in use.
    mutationFn: () => api(b ? `/branches/${b.id}` : '/branches', { method: b ? 'PATCH' : 'POST', body: JSON.stringify({ ...f, code: b ? undefined : f.code, invoiceSeries: f.invoiceSeries || undefined }) }),
    onSuccess: () => { toast(b ? `${f.name} saved` : `${f.name} added`); onDone(); onClose() },
  })
  const e = (k: string) => fieldError(save.error, k), newSeries = !!b?.invoiceSeries && !!f.invoiceSeries && f.invoiceSeries !== b.invoiceSeries
  return (
    <Modal title={b ? `Change ${b.name}` : 'Add a branch'} onClose={onClose} dirty={JSON.stringify(f) !== JSON.stringify(start)}>
      <form onSubmit={(ev: FormEvent) => { ev.preventDefault(); if (!save.isPending) save.mutate() }} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Code" required error={e('code')} hint={b ? 'Cannot be changed' : '2 to 8 letters or digits'}><input className={`${inputCls} font-mono`} required minLength={2} disabled={!!b} maxLength={8} value={f.code} onChange={(x) => set('code', x.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} placeholder="NORTH" autoFocus={!b} /></Field>
          <Field label="Name" required error={e('name')} className="sm:col-span-2"><input className={inputCls} required minLength={2} maxLength={100} value={f.name} onChange={(x) => set('name', x.target.value)} autoFocus={!!b} /></Field>
        </div>
        <Field label="Address" error={e('address')} hint="Printed on this branch’s bills and letters"><input className={inputCls} maxLength={300} value={f.address} onChange={(x) => set('address', x.target.value)} /></Field>
        <Field label="Phone" error={e('phone')}><input className={inputCls} inputMode="tel" maxLength={20} value={f.phone} onChange={(x) => set('phone', x.target.value)} /></Field>
        <Field label="Photo of the building" error={e('photoUrl')} hint="A web address starting with https://. Patients see it when booking."><input className={inputCls} type="url" maxLength={500} value={f.photoUrl} onChange={(x) => set('photoUrl', x.target.value)} placeholder="https://" /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="GSTIN of this branch" error={e('gstin')} hint="Only if it has its own, for example in another State"><GstinInput value={f.gstin} onChange={(gstin) => set('gstin', gstin)} placeholder="Same as the hospital" /></Field>
          <Field label="Drug licence numbers" error={e('drugLicence')} hint="Only if it has its own"><input className={inputCls} maxLength={80} value={f.drugLicence} onChange={(x) => set('drugLicence', x.target.value)} placeholder="Same as the hospital" /></Field>
        </div>
        <Field label="Bill number series" error={e('invoiceSeries')} hint={`Up to 3 letters or digits, different in every branch. Its bills are numbered like ${f.invoiceSeries || 'SUN'}-T2627-00042.${b ? '' : ' Leave it empty and one is chosen.'}`}><input className={`${inputCls} !w-32 font-mono`} maxLength={3} value={f.invoiceSeries} onChange={(x) => set('invoiceSeries', x.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} placeholder="Auto" /></Field>
        {newSeries && <Notice title="The numbers start again from 1">Bills already made keep the number they have. New bills use the series {f.invoiceSeries}. It is cleanest to change this on 1 April, when a new year of numbers starts anyway.</Notice>}
        <Problem error={restOf(save.error, ...FIELDS)} />
        {save.error instanceof ApiError && save.error.code === 'UPGRADE' && <p className="text-sm"><Link className="font-semibold text-brand-700 hover:underline" to="/settings?tab=subscription">See the plans</Link></p>}
        <Button type="submit" className="w-full" disabled={save.isPending || !gstinReady(f.gstin)}>{save.isPending ? 'Saving…' : b ? 'Save changes' : 'Add branch'}</Button>
      </form>
    </Modal>
  )
}

export default function Branches() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['branches-manage'], queryFn: () => api<BranchRow[]>('/branches/manage') })
  const [edit, setEdit] = useState<BranchRow | 'new' | null>(null), [closing, setClosing] = useState<BranchRow | null>(null)
  const done = () => { void qc.invalidateQueries({ queryKey: ['branches-manage'] }); window.dispatchEvent(new Event('hms:refresh-me')) }
  const toggle = useMutation({ mutationFn: (b: BranchRow) => api(`/branches/${b.id}`, { method: 'PATCH', body: JSON.stringify({ active: !b.active }) }), onSuccess: (_, b) => { toast(b.active ? `${b.name} closed` : `${b.name} is open again`); done() } })
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="mr-auto max-w-2xl text-sm text-muted">Staff work in the branches you give them. Owners and administrators can see all of them together.</p>
        <Button onClick={() => setEdit('new')}><Plus size={16} /> Add a branch</Button>
      </div>
      {!closing && <Problem error={toggle.error} />}
      <Load q={q} what="The branches">{(list) => list.length === 0 ? <Empty>There are no branches yet.</Empty> : (
        <Table label="Branches" minWidth={720} head={['Branch', 'Address and phone', 'Bill numbers', 'GSTIN and licence', { label: '', sr: 'Actions' }]}>
          {list.map((b) => (
            <tr key={b.id} className={b.active ? '' : 'text-muted'}>
              <td className="px-4 py-3"><button type="button" className="text-left font-semibold text-brand-700 hover:underline" onClick={() => setEdit(b)}>{b.name}</button><span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted"><span className="font-mono">{b.code}</span>{b.isMain && <Pill className="bg-brand-50 text-brand-800">Main branch</Pill>}{!b.active && <Pill className="bg-surface text-muted ring-1 ring-line">Closed</Pill>}</span></td>
              <td className="max-w-64 break-words px-4 py-3">{b.address || <span className="text-muted">No address</span>}{b.phone && <span className="block text-xs text-muted">{b.phone}</span>}</td>
              <td className="px-4 py-3 font-mono">{b.invoiceSeries ? `${b.invoiceSeries}-…` : '–'}</td>
              <td className="px-4 py-3 text-xs">{b.gstin || b.drugLicence ? <>{b.gstin && <span className="block font-mono">{b.gstin}</span>}{b.drugLicence && <span className="block break-words text-muted">Licence {b.drugLicence}</span>}</> : <span className="text-muted">Same as the hospital</span>}</td>
              <td className="px-3 py-2 text-right"><RowMenu label={`Actions for ${b.name}`} items={[{ label: 'Change details', onSelect: () => setEdit(b) }, !b.isMain && (b.active ? { label: 'Close this branch', danger: true, onSelect: () => { toggle.reset(); setClosing(b) } } : { label: 'Open it again', onSelect: () => toggle.mutate(b) })]} /></td>
            </tr>
          ))}
        </Table>
      )}</Load>
      {closing && <ConfirmModal title={`Close ${closing.name}?`} action="Close branch" onConfirm={() => toggle.mutateAsync(closing)} onClose={() => setClosing(null)}><ul className="list-disc space-y-1 pl-5"><li>Nobody can work in it: no new appointments, bills or stock.</li><li>People who only work there are shown the main branch until you give them another.</li><li>Its records, bills and unpaid amounts stay. You can open it again at any time.</li></ul></ConfirmModal>}
      {edit && <BranchForm b={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={done} />}
    </div>
  )
}
