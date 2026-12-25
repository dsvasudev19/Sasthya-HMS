import { ConfirmModal, Empty, Load, Pill, Problem, RowMenu, toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Pencil, Plus, Power, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { onlyAmount } from '../../lib/money'
import { fieldError, restOf } from '../../lib/unsaved'
import { useRoles, type RoleRow } from './Roles'

interface Cond { attr: string; op: string; value: number | string | (string | number)[] }
interface PolicyRow { id: string; name: string; description?: string | null; enabled: boolean; permission: string; appliesToRoles: string[]; exceptRoles: string[]; match: 'ALL' | 'ANY'; conditions: Cond[]; validFrom: string | null; validUntil: string | null; message: string }
interface Catalog { permissions: { key: string; group: string; label: string }[]; attributes: { attr: string; label: string; type: 'number' | 'list' | 'text'; hint: string }[] }

const OPS: Record<string, string> = { gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most', eq: 'is', ne: 'is not', in: 'is one of', notIn: 'is none of', containsAny: 'include any of', notContainsAny: 'include none of' }
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
/** The same things the server checks, in the words a hospital uses for them. */
const WORDS: Record<string, string> = { amountPaise: 'the amount (₹)', discountPercent: 'the discount (%)', quantity: 'the quantity', hour: 'the hour of the day', weekday: 'the day of the week', roles: 'the person’s roles', branchCode: 'the branch', userId: 'the person', date: 'the date' }
const opsFor = (attr: string) => (['amountPaise', 'discountPercent', 'quantity', 'hour', 'weekday'].includes(attr) ? ['gt', 'gte', 'lt', 'lte', 'eq', 'ne'] : attr === 'roles' ? ['containsAny', 'notContainsAny'] : ['eq', 'ne', 'in', 'notIn'])
const hour = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`

interface Names { roles: RoleRow[]; branches: { code: string; name: string }[]; people: { identityId: string; name: string | null }[] }
function useNames(): Names {
  const { can } = useAuth()
  const roles = useRoles()
  const branches = useQuery({ queryKey: ['branches-manage'], queryFn: () => api<Names['branches']>('/branches/manage'), enabled: can('branches:manage') })
  const team = useQuery({ queryKey: ['team'], queryFn: () => api<{ members: Names['people'] }>('/team'), enabled: can('team:manage') })
  return { roles: roles.data ?? [], branches: branches.data ?? [], people: team.data?.members ?? [] }
}
function valueText(c: Cond, n: Names) {
  const one = (v: string | number) => c.attr === 'amountPaise' ? rupees(Number(v)) : c.attr === 'discountPercent' ? `${v}%` : c.attr === 'hour' ? hour(Number(v)) : c.attr === 'weekday' ? DAYS[Number(v)] ?? v : c.attr === 'roles' ? n.roles.find((r) => r.key === v)?.name ?? v : c.attr === 'branchCode' ? n.branches.find((b) => b.code === v)?.name ?? v : c.attr === 'userId' ? n.people.find((p) => p.identityId === v)?.name ?? 'someone who has left' : c.attr === 'date' ? fmtDate(String(v)) : v
  return Array.isArray(c.value) ? c.value.map(one).join(', ') : one(c.value)
}
function describe(p: PolicyRow, cat: Catalog, n: Names) {
  const perm = cat.permissions.find((x) => x.key === p.permission)?.label ?? 'an action', role = (k: string) => n.roles.find((r) => r.key === k)?.name ?? k
  const when = p.conditions.map((c) => `${(WORDS[c.attr] ?? c.attr).replace(/ \(.*/, '')} ${OPS[c.op] ?? c.op} ${valueText(c, n)}`).join(p.match === 'ANY' ? ' or ' : ' and ')
  return `Stops “${perm}” for ${p.appliesToRoles.length ? p.appliesToRoles.map(role).join(', ') : 'everyone'}${p.exceptRoles.length ? `, except ${p.exceptRoles.map(role).join(', ')}` : ''}${when ? `, when ${when}` : ''}${p.validFrom ? `, from ${fmtDate(p.validFrom)}` : ''}${p.validUntil ? `, until ${fmtDate(p.validUntil)}` : ''}.`
}

const chip = (on: boolean) => clsx('rounded-full border px-3 py-1.5 text-xs font-semibold outline-none focus-visible:ring-4 focus-visible:ring-brand-200', on ? 'border-brand-800 bg-brand-800 text-white' : 'border-line bg-white')
function Pick({ items, value, onChange }: { items: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  return <div className="flex flex-wrap gap-1.5">{items.map((r) => { const on = value.includes(r.value); return <button key={r.value} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== r.value) : [...value, r.value])} className={chip(on)}>{r.label}</button> })}</div>
}

interface Draft { attr: string; op: string; text: string; list: string[] }
const many = (d: Pick<Draft, 'op'>) => ['in', 'notIn', 'containsAny', 'notContainsAny'].includes(d.op)
const toDraft = (c: Cond): Draft => ({ attr: c.attr, op: c.op, text: Array.isArray(c.value) ? '' : c.attr === 'amountPaise' ? String(Number(c.value) / 100) : String(c.value), list: Array.isArray(c.value) ? c.value.map(String) : [] })
const toCond = (d: Draft): Cond => ({ attr: d.attr, op: d.op, value: many(d) ? d.list : d.attr === 'amountPaise' ? Math.round(Number(d.text) * 100) : opsFor(d.attr).includes('gt') ? Number(d.text) : d.text.trim() })
const filled = (d: Draft) => (many(d) ? d.list.length > 0 : d.text.trim() !== '')

function Value({ d, names, onChange }: { d: Draft; names: Names; onChange: (p: Partial<Draft>) => void }) {
  const items = d.attr === 'roles' ? names.roles.map((r) => ({ value: r.key, label: r.name })) : d.attr === 'branchCode' ? names.branches.map((b) => ({ value: b.code, label: b.name })) : d.attr === 'userId' ? names.people.map((p) => ({ value: p.identityId, label: p.name ?? 'No name' })) : d.attr === 'weekday' ? DAYS.map((label, i) => ({ value: String(i), label })) : d.attr === 'hour' ? Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hour(h) })) : null
  if (d.attr === 'date') return many(d) ? <input className={inputCls} aria-label="Dates" placeholder="2026-12-25, 2027-01-01" value={d.list.join(', ')} onChange={(e) => onChange({ list: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /> : <input type="date" className={inputCls} aria-label="Date" value={d.text} onChange={(e) => onChange({ text: e.target.value })} />
  if (items) return many(d) ? <Pick items={items} value={d.list} onChange={(list) => onChange({ list })} /> : <Select value={d.text} ariaLabel="Value" placeholder="Choose" onChange={(text) => onChange({ text })} options={items} />
  return <input className={inputCls} aria-label="Value" inputMode="decimal" value={d.text} onChange={(e) => onChange({ text: onlyAmount(e.target.value) })} />
}

function Builder({ cat, names, policy, onClose }: { cat: Catalog; names: Names; policy: PolicyRow | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState<Omit<PolicyRow, 'id' | 'conditions'>>(policy ?? { name: '', description: '', enabled: true, permission: 'billing:refund', appliesToRoles: [], exceptRoles: [], match: 'ALL', validFrom: null, validUntil: null, message: '' })
  const [conds, setConds] = useState<Draft[]>(() => policy?.conditions.map(toDraft) ?? [{ attr: 'amountPaise', op: 'gt', text: '', list: [] }])
  const set = (i: number, p: Partial<Draft>) => setConds(conds.map((x, j) => (j === i ? { ...x, ...p } : x)))
  const day = (x: string | null) => (x ? x.slice(0, 10) : '')
  const body = { ...f, description: f.description || undefined, validFrom: f.validFrom ? new Date(f.validFrom).toISOString() : null, validUntil: f.validUntil ? new Date(f.validUntil).toISOString() : null, conditions: conds.map(toCond) }
  const save = useMutation({ mutationFn: () => policy ? api(`/policies/${policy.id}`, { method: 'PUT', body: JSON.stringify(body) }) : api('/policies', { method: 'POST', body: JSON.stringify(body) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['policies'] }); toast('Policy saved'); onClose() } })
  const roles = names.roles.map((r) => ({ value: r.key, label: r.name }))
  const ready = f.name.trim().length >= 3 && f.message.trim().length >= 3 && conds.every(filled)
  return (
    <Modal title={policy ? 'Change this policy' : 'New policy'} onClose={onClose} size="lg">
      <form className="space-y-5" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate() }}>
        <Field label="Name" required error={fieldError(save.error, 'name')}><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Large refunds need the owner" autoFocus /></Field>
        <Field label="What it stops"><Select value={f.permission} ariaLabel="What it stops" onChange={(permission) => setF({ ...f, permission })} options={cat.permissions.map((p) => ({ value: p.key, label: p.label, hint: p.group }))} /></Field>
        <Field label="For these roles" group hint="Choose none for everyone"><Pick items={roles} value={f.appliesToRoles} onChange={(appliesToRoles) => setF({ ...f, appliesToRoles })} /></Field>
        <Field label="Never for these roles" group><Pick items={roles} value={f.exceptRoles} onChange={(exceptRoles) => setF({ ...f, exceptRoles })} /></Field>
        <fieldset className="space-y-2">
          <legend className="mb-2 flex flex-wrap items-center gap-2 text-sm font-medium">Only when
            {conds.length > 1 && <span role="group" aria-label="How the conditions go together" className="inline-flex gap-1">{(['ALL', 'ANY'] as const).map((m) => <button key={m} type="button" aria-pressed={f.match === m} onClick={() => setF({ ...f, match: m })} className={chip(f.match === m)}>{m === 'ALL' ? 'all are true' : 'any one is true'}</button>)}</span>}</legend>
          {conds.length === 0 && <p className="text-sm text-muted">Always, whatever the amount or time.</p>}
          {conds.map((c, i) => (
            <div key={i} className="grid items-start gap-2 rounded-xl bg-surface p-2 sm:grid-cols-[1fr_1fr_1.2fr_auto]">
              <Select value={c.attr} ariaLabel="What is looked at" onChange={(attr) => set(i, { attr, op: opsFor(attr)[0]!, text: '', list: [] })} options={cat.attributes.map((a) => ({ value: a.attr, label: WORDS[a.attr] ?? a.label }))} />
              <Select value={c.op} ariaLabel="How it is compared" onChange={(op) => set(i, { op })} options={opsFor(c.attr).map((o) => ({ value: o, label: OPS[o]! }))} />
              <Value d={c} names={names} onChange={(p) => set(i, p)} />
              <button type="button" className="rounded-lg p-2.5 text-muted outline-none hover:text-red-600 focus-visible:ring-4 focus-visible:ring-brand-200" aria-label="Remove this condition" onClick={() => setConds(conds.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
            </div>
          ))}
          <Button type="button" variant="quiet" size="sm" disabled={conds.length >= 8} onClick={() => setConds([...conds, { attr: 'amountPaise', op: 'gt', text: '', list: [] }])}><Plus size={14} /> Add a condition</Button>
        </fieldset>
        <Field label="What the person is told" required error={fieldError(save.error, 'message')}><input className={inputCls} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} placeholder="Refunds above ₹5,000 are made by the owner" /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Starts on (optional)"><input type="date" className={inputCls} value={day(f.validFrom)} onChange={(e) => setF({ ...f, validFrom: e.target.value || null })} /></Field>
          <Field label="Ends before (optional)"><input type="date" className={inputCls} value={day(f.validUntil)} min={day(f.validFrom)} onChange={(e) => setF({ ...f, validUntil: e.target.value || null })} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Switched on</label>
        <Problem error={restOf(save.error, 'name', 'message')} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending || !ready}>{save.isPending ? 'Saving…' : 'Save policy'}</Button></div>
      </form>
    </Modal>
  )
}

function TryIt({ cat, names, onClose }: { cat: Catalog; names: Names; onClose: () => void }) {
  const [f, setF] = useState({ permission: 'billing:refund', role: 'RECEPTIONIST', discount: '', amount: '', at: '' })
  const run = useMutation({
    mutationFn: () => api<{ allowed: boolean; policy?: string; message?: string }>('/policies/simulate', { method: 'POST', body: JSON.stringify({ permission: f.permission, roles: [f.role], at: f.at ? new Date(f.at).toISOString() : undefined, attrs: { ...(f.discount ? { discountPercent: Number(f.discount) } : {}), ...(f.amount ? { amountPaise: Math.round(Number(f.amount) * 100) } : {}) } }) }),
  })
  const set = (p: Partial<typeof f>) => { setF({ ...f, ...p }); run.reset() }
  return (
    <Modal title="Try the policies" onClose={onClose} dirty={false}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); run.mutate() }}>
        <p className="text-sm text-muted">See whether your policies would stop somebody. Nothing is changed.</p>
        <Field label="Who"><Select value={f.role} ariaLabel="Who" onChange={(role) => set({ role })} options={names.roles.map((r) => ({ value: r.key, label: r.name }))} /></Field>
        <Field label="Wants to"><Select value={f.permission} ariaLabel="Wants to" onChange={(permission) => set({ permission })} options={cat.permissions.map((p) => ({ value: p.key, label: p.label, hint: p.group }))} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount (₹)"><input className={inputCls} inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: onlyAmount(e.target.value) })} /></Field>
          <Field label="Discount (%)"><input className={inputCls} inputMode="decimal" value={f.discount} onChange={(e) => set({ discount: onlyAmount(e.target.value) })} /></Field>
        </div>
        <Field label="At" hint="Leave empty for now"><input type="datetime-local" className={inputCls} value={f.at} onChange={(e) => set({ at: e.target.value })} /></Field>
        {run.data && <p role="status" className={`rounded-xl px-4 py-3 text-sm font-medium ${run.data.allowed ? 'bg-brand-100 text-brand-800' : 'bg-red-50 text-red-700'}`}>{run.data.allowed ? 'Allowed. No policy stops this.' : `Stopped by “${run.data.policy}”: ${run.data.message}`}</p>}
        <Problem error={run.error} />
        <Button type="submit" className="w-full" disabled={run.isPending}>Check</Button>
      </form>
    </Modal>
  )
}

/** Limits on top of roles. A policy only ever stops something; it never allows more. */
export default function Policies() {
  const qc = useQueryClient(), names = useNames()
  const list = useQuery({ queryKey: ['policies'], queryFn: () => api<PolicyRow[]>('/policies') })
  const cat = useQuery({ queryKey: ['permissions'], queryFn: () => api<Catalog>('/permissions') })
  const [editing, setEditing] = useState<PolicyRow | 'new' | null>(null)
  const [asking, setAsking] = useState<{ what: 'off' | 'delete'; p: PolicyRow } | null>(null)
  const [trying, setTrying] = useState(false)
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['policies'] }) }
  const turn = (p: PolicyRow) => api(`/policies/${p.id}`, { method: 'PUT', body: JSON.stringify({ ...p, description: p.description || undefined, enabled: !p.enabled }) }).then(() => { refresh(); toast(p.enabled ? 'Policy switched off' : 'Policy switched on') })
  const on = useMutation({ mutationFn: turn })
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <p className="mr-auto max-w-2xl text-sm text-muted">Roles say what people may do. Policies add limits, such as no refund above an amount or no stock write-offs at night. How much discount each role may give is set under Settings, Money limits.</p>
        <Button variant="ghost" onClick={() => setTrying(true)} disabled={!list.data?.length || !cat.data}>Try them</Button>
        <Button onClick={() => setEditing('new')} disabled={!cat.data}><Plus size={16} /> New policy</Button>
      </div>
      <Problem error={on.error} />
      <Load q={cat} what="The permissions">{(c) => <Load q={list} what="The policies">{(rows) => rows.length === 0 ? <div className="rounded-2xl bg-surface ring-1 ring-line"><Empty>No policies. Everything a role allows is allowed at any time and for any amount.</Empty></div> : (
        <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">
          {rows.map((p) => (
            <li key={p.id} className="flex items-start gap-3 px-4 py-3.5">
              <div className="min-w-0 flex-1 text-sm"><p className="font-semibold">{p.name} <Pill className={p.enabled ? 'ml-1 bg-brand-100 text-brand-700' : 'ml-1 bg-slate-200 text-slate-600'}>{p.enabled ? 'On' : 'Off'}</Pill></p><p className="mt-1">{describe(p, c, names)}</p><p className="mt-0.5 text-muted">The person is told: {p.message}</p></div>
              <RowMenu label={`Actions for ${p.name}`} items={[{ label: 'Change', icon: <Pencil size={16} />, onSelect: () => setEditing(p) }, { label: p.enabled ? 'Switch off' : 'Switch on', icon: <Power size={16} />, onSelect: () => (p.enabled ? setAsking({ what: 'off', p }) : on.mutate(p)) }, { label: 'Delete', icon: <Trash2 size={16} />, danger: true, onSelect: () => setAsking({ what: 'delete', p }) }]} />
            </li>
          ))}
        </ul>
      )}</Load>}</Load>
      {asking && <ConfirmModal title={`${asking.what === 'off' ? 'Switch off' : 'Delete'} “${asking.p.name}”?`} action={asking.what === 'off' ? 'Switch it off' : 'Delete the policy'} danger={asking.what === 'delete'} onClose={() => setAsking(null)} onConfirm={() => asking.what === 'off' ? turn(asking.p) : api(`/policies/${asking.p.id}`, { method: 'DELETE' }).then(() => { refresh(); toast('Policy deleted') })}><p>What it stops is allowed again from now on.</p></ConfirmModal>}
      {trying && cat.data && <TryIt cat={cat.data} names={names} onClose={() => setTrying(false)} />}
      {editing && cat.data && <Builder cat={cat.data} names={names} policy={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  )
}
