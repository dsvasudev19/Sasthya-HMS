import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Empty, Load, numCls, Pill, Problem, RowMenu, Table, toast } from '@hms/ui-web'
import clsx from 'clsx'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { useAsk } from '../../components/Ask'
import { grants, useAuth } from '../../auth'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fieldError, restOf } from '../../lib/unsaved'

export interface RoleRow { id: string; key: string; name: string; description: string | null; isSystem: boolean; customized: boolean; permissions: string[]; members: number }
interface PermDef { key: string; group: string; label: string }
interface Catalog { permissions: PermDef[] }

export const useRoles = (enabled = true) => useQuery({ queryKey: ['roles'], queryFn: () => api<RoleRow[]>('/roles'), enabled })

/** Tick-box matrix, one card per area. People can only hand out permissions they hold themselves. */
function Matrix({ catalog, value, onChange, disabled }: { catalog: PermDef[]; value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const { me } = useAuth()
  const groups = useMemo(() => [...new Set(catalog.map((p) => p.group))].map((g) => ({ g, items: catalog.filter((p) => p.group === g) })), [catalog])
  const all = value.includes('*')
  const toggle = (k: string) => onChange(value.includes(k) ? value.filter((x) => x !== k) : [...value, k])
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {groups.map(({ g, items }) => (
        <div key={g} className="rounded-2xl bg-surface p-4 ring-1 ring-line">
          <p className="mb-2 text-sm font-semibold">{g}</p>
          <ul className="space-y-1.5">
            {items.map((p) => {
              const mine = grants(me?.permissions ?? [], p.key)
              const on = all || value.includes(p.key)
              return (
                <li key={p.key}>
                  <button type="button" role="checkbox" aria-checked={on} disabled={disabled || all || !mine} onClick={() => toggle(p.key)} className="flex w-full items-start gap-2.5 text-left text-sm disabled:cursor-not-allowed" title={mine ? '' : 'You do not have this permission yourself'}>
                    <span className={clsx('mt-0.5 grid size-4 shrink-0 place-items-center rounded border text-xs font-bold', on ? 'border-brand-800 bg-brand-800 text-white' : 'border-line bg-white', !mine && 'opacity-40')}>{on ? '✓' : ''}</span>
                    <span className={clsx(!mine && 'text-muted')}>{p.label}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </div>
  )
}

function Editor({ role, catalog, onClose }: { role: RoleRow | null; catalog: PermDef[]; onClose: () => void }) {
  const { can } = useAuth()
  const qc = useQueryClient()
  const owner = role?.key === 'OWNER', viewing = !can('roles:manage') || owner
  const [f, setF] = useState({ name: role?.name ?? '', description: role?.description ?? '', permissions: role?.permissions ?? [] })
  const [find, setFind] = useState('')
  const key = role?.key ?? f.name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^[^A-Z]+|_+$/g, '').slice(0, 30)
  const save = useMutation({
    mutationFn: () => role
      ? api(`/roles/${role.id}`, { method: 'PATCH', body: JSON.stringify({ name: f.name, description: f.description, permissions: f.permissions }) })
      : api('/roles', { method: 'POST', body: JSON.stringify({ ...f, key, description: f.description || undefined }) }),
    onSuccess: () => { for (const k of ['roles', 'team']) void qc.invalidateQueries({ queryKey: [k] }); toast(role ? 'Role saved' : 'Role added'); onClose() },
  })
  const q = find.trim().toLowerCase(), shown = q ? catalog.filter((p) => `${p.group} ${p.label}`.toLowerCase().includes(q)) : catalog
  return (
    <Modal title={!role ? 'New role' : viewing ? role.name : `Change ${role.name}`} onClose={onClose} size="xl" dirty={viewing ? false : undefined}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!viewing) save.mutate() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" error={fieldError(save.error, 'name', 'key')}><input className={inputCls} required minLength={2} maxLength={60} value={f.name} disabled={viewing} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus={!role} placeholder="Billing clerk" /></Field>
          <Field label="What it is for" error={fieldError(save.error, 'description')}><input className={inputCls} maxLength={200} value={f.description} disabled={viewing} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Makes bills and takes payments" /></Field>
        </div>
        {owner ? <p className="rounded-2xl bg-surface p-4 text-sm text-muted">This role always has every permission, so a hospital can never lock itself out. It cannot be changed.</p> : (
          <>
            <div className="flex flex-wrap items-center gap-3" data-not-saved><input className={`${inputCls} !w-72`} value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a permission" aria-label="Find a permission" /><span className="text-sm text-muted">{f.permissions.length} chosen</span></div>
            <Matrix catalog={shown} value={f.permissions} disabled={viewing} onChange={(permissions) => setF({ ...f, permissions })} />
            {!viewing && role && role.members > 0 && <p className="text-sm text-muted">{role.members} {role.members === 1 ? 'person has' : 'people have'} this role. The change reaches their screens within seconds.</p>}
          </>
        )}
        <Problem error={restOf(save.error, 'name', 'key', 'description')} />
        {!viewing && <div className="sticky -bottom-6 -mx-6 -mb-6 flex justify-end gap-2 border-t border-line bg-white px-6 py-4"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending || f.name.trim().length < 2 || f.permissions.length === 0 || key.length < 2}>{save.isPending ? 'Saving…' : role ? 'Save role' : 'Add role'}</Button></div>}
      </form>
    </Modal>
  )
}

/** What each role may see and do, how many people have it, and the hospital's own roles. */
export default function Roles() {
  const { can } = useAuth()
  const edits = can('roles:manage')
  const ask = useAsk(), qc = useQueryClient()
  const roles = useRoles()
  const cat = useQuery({ queryKey: ['permissions'], queryFn: () => api<Catalog>('/permissions') })
  const [editing, setEditing] = useState<RoleRow | 'new' | null>(null)
  const remove = (r: RoleRow) => void ask({ title: `Delete the ${r.name} role?`, body: 'It can be deleted only when nobody has it.', yes: 'Delete the role', danger: true, run: () => api(`/roles/${r.id}`, { method: 'DELETE' }) }).then((v) => { if (v !== null) { void qc.invalidateQueries({ queryKey: ['roles'] }); toast('Role deleted') } })
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="mr-auto max-w-2xl text-sm text-muted">A role decides what a person can see and do. Use the built-in ones, or add your own, for example a billing clerk.{!edits && ' Only the organization admin can change them.'}</p>
        {edits && <Button onClick={() => setEditing('new')}><Plus size={16} /> New role</Button>}
      </div>
      <Load q={roles} what="The roles">{(list) => (
        <Table label="Roles" head={['Role', { label: 'Permissions', right: true }, { label: 'People', right: true }, { label: '', sr: 'Actions' }]} empty={list.length ? undefined : <Empty>No roles yet.</Empty>}>
          {list.map((r) => (
            <tr key={r.id}>
              <td><button type="button" className="rounded font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-400" onClick={() => setEditing(r)}>{r.name}</button>{!r.isSystem ? <Pill className="ml-2 bg-sky-100 text-sky-800">Your own</Pill> : r.customized && <Pill className="ml-2 bg-amber-100 text-amber-800">Changed here</Pill>}{r.description && <span className="block text-xs text-muted">{r.description}</span>}</td>
              <td className={numCls}>{r.permissions.includes('*') ? 'All' : r.permissions.length}</td><td className={numCls}>{r.members}</td>
              <td className="w-12 text-right">{edits && r.key !== 'OWNER' && <RowMenu label={`Actions for ${r.name}`} items={[{ label: 'Change', icon: <Pencil size={16} />, onSelect: () => setEditing(r) }, !r.isSystem && { label: 'Delete', icon: <Trash2 size={16} />, danger: true, disabled: r.members > 0, hint: r.members > 0 ? 'Somebody still has it' : undefined, onSelect: () => remove(r) }]} />}</td>
            </tr>
          ))}
        </Table>
      )}</Load>
      {editing && cat.data && <Editor role={editing === 'new' ? null : editing} catalog={cat.data.permissions} onClose={() => setEditing(null)} />}
      {editing && !cat.data && <Problem error={cat.error} retry={() => void cat.refetch()} />}
    </div>
  )
}
