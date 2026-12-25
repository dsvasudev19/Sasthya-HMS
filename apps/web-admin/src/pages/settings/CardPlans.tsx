import { Empty, Pill, Problem, RowMenu, Table, toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Load } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fieldError, restOf } from '../../lib/unsaved'

interface Plan { id: string; name: string; type: 'INDIVIDUAL' | 'FAMILY'; issueFeePaise: number; planPricePaise: number; durationMonths: number; maxMembers: number; inPersonVisits: number; teleVisits: number; active: boolean }
const FIELDS = ['name', 'issueFeePaise', 'planPricePaise', 'durationMonths', 'maxMembers', 'inPersonVisits', 'teleVisits'] as const
const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN')}`
const body = (p: Omit<Plan, 'id'>) => JSON.stringify(p)

function PlanForm({ p, onClose, onDone }: { p: Plan | null; onClose: () => void; onDone: () => void }) {
  const start = { name: p?.name ?? '', type: p?.type ?? ('INDIVIDUAL' as Plan['type']), issue: p ? String(p.issueFeePaise / 100) : '0', price: p ? String(p.planPricePaise / 100) : '', months: String(p?.durationMonths ?? 6), members: String(p?.maxMembers ?? 1), inPerson: String(p?.inPersonVisits ?? 3), tele: String(p?.teleVisits ?? 2) }
  const [f, setF] = useState(start)
  const set = (k: keyof typeof start, v: string) => setF((o) => ({ ...o, [k]: v }))
  const save = useMutation({
    mutationFn: () => api(p ? `/card-plans/${p.id}` : '/card-plans', { method: p ? 'PATCH' : 'POST', body: body({ name: f.name, type: f.type, issueFeePaise: Math.round(+f.issue * 100), planPricePaise: Math.round(+f.price * 100), durationMonths: +f.months, maxMembers: f.type === 'FAMILY' ? +f.members : 1, inPersonVisits: +f.inPerson, teleVisits: +f.tele, active: p?.active ?? true }) }),
    onSuccess: () => { toast(`${f.name} saved`); onDone(); onClose() },
  })
  const e = (k: string) => fieldError(save.error, k)
  const num = (label: string, k: 'issue' | 'price' | 'months' | 'members' | 'inPerson' | 'tele', key: string, min = 0, hint?: string) => <Field label={label} error={e(key)} hint={hint}><input className={inputCls} type="number" required min={min} step={k === 'issue' || k === 'price' ? '0.01' : '1'} value={f[k]} onChange={(x) => set(k, x.target.value)} /></Field>
  return (
    <Modal title={p ? `Change ${p.name}` : 'Add a health card plan'} onClose={onClose} dirty={JSON.stringify(f) !== JSON.stringify(start)}>
      <form onSubmit={(ev: FormEvent) => { ev.preventDefault(); if (!save.isPending) save.mutate() }} className="space-y-4">
        <Field label="Name" required error={e('name')}><input className={inputCls} required minLength={3} maxLength={80} value={f.name} onChange={(x) => set('name', x.target.value)} placeholder="Senior Citizen Card" autoFocus /></Field>
        <Field label="Who it covers"><select className={inputCls} value={f.type} onChange={(x) => set('type', x.target.value)}><option value="INDIVIDUAL">One person</option><option value="FAMILY">A family</option></select></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {num('Plan price (₹)', 'price', 'planPricePaise', 1, 'Paid for each period')}
          {num('Card fee (₹)', 'issue', 'issueFeePaise', 0, 'Paid once, when the card is made')}
          {num('Months it lasts', 'months', 'durationMonths', 1)}
          {f.type === 'FAMILY' ? num('People on it', 'members', 'maxMembers', 2, 'Up to 5') : null}
          {num('Free visits in person', 'inPerson', 'inPersonVisits', 0, 'For each person')}
          {num('Free video visits', 'tele', 'teleVisits', 0, 'For each person')}
        </div>
        <Problem error={restOf(save.error, ...FIELDS)} />
        <Button type="submit" className="w-full" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save plan'}</Button>
      </form>
    </Modal>
  )
}

export default function CardPlans() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['card-plans-manage'], queryFn: () => api<Plan[]>('/card-plans?all=1') })
  const [edit, setEdit] = useState<Plan | 'new' | null>(null)
  const done = () => { void qc.invalidateQueries({ queryKey: ['card-plans-manage'] }); void qc.invalidateQueries({ queryKey: ['card-plans'] }) }
  const toggle = useMutation({ mutationFn: ({ id, ...p }: Plan) => api(`/card-plans/${id}`, { method: 'PATCH', body: body({ name: p.name, type: p.type, issueFeePaise: p.issueFeePaise, planPricePaise: p.planPricePaise, durationMonths: p.durationMonths, maxMembers: p.maxMembers, inPersonVisits: p.inPersonVisits, teleVisits: p.teleVisits, active: !p.active }) }), onSuccess: (_, p) => { toast(p.active ? `${p.name} is no longer sold` : `${p.name} is on sale again`); done() } })
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="mr-auto max-w-2xl text-sm text-muted">Sold at the desk and in the patient app. Changing a plan never changes what someone has already bought.</p>
        <Button onClick={() => setEdit('new')}><Plus size={16} /> Add a plan</Button>
      </div>
      <Problem error={toggle.error} />
      <Load q={q} what="The plans">{(list) => list.length === 0 ? <Empty>There are no health card plans yet.</Empty> : (
        <Table label="Health card plans" minWidth={720} head={['Plan', 'Price', 'Lasts', 'Free visits', { label: '', sr: 'Actions' }]}>
          {list.map((p) => (
            <tr key={p.id} className={p.active ? '' : 'text-muted'}>
              <td className="px-4 py-3"><button type="button" className="text-left font-semibold text-brand-700 hover:underline" onClick={() => setEdit(p)}>{p.name}</button><span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">{p.type === 'FAMILY' ? `Family, up to ${p.maxMembers}` : 'One person'}{!p.active && <Pill className="bg-surface text-muted ring-1 ring-line">Not sold</Pill>}</span></td>
              <td className="px-4 py-3">{rupees(p.planPricePaise)}{p.issueFeePaise > 0 && <span className="block text-xs text-muted">+ {rupees(p.issueFeePaise)} card fee</span>}</td>
              <td className="px-4 py-3">{p.durationMonths} months</td>
              <td className="px-4 py-3">{p.inPersonVisits} in person, {p.teleVisits} video</td>
              <td className="px-3 py-2 text-right"><RowMenu label={`Actions for ${p.name}`} items={[{ label: 'Change details', onSelect: () => setEdit(p) }, p.active ? { label: 'Stop selling', onSelect: () => toggle.mutate(p) } : { label: 'Sell again', onSelect: () => toggle.mutate(p) }]} /></td>
            </tr>
          ))}
        </Table>
      )}</Load>
      {edit && <PlanForm p={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={done} />}
    </div>
  )
}
