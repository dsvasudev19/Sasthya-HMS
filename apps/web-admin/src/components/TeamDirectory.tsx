import { roleName } from '@hms/ui-web'
import { ConfirmModal, CopyBox, Empty, Load, Notice, Pill, Problem, RowMenu, SearchBox, Table, toast, Toolbar } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Building2, KeyRound, Link2, PauseCircle, Pencil, PlayCircle, Plus, ShieldCheck, Trash2, UserCog } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { grants, useAuth } from '../auth'
import { api } from '../lib/api'
import { fmtDate } from '../lib/format'
import { fieldError, restOf } from '../lib/unsaved'
import Access from '../pages/settings/Access'
import { useRoles } from '../pages/settings/Roles'
import Select from './Select'
import { Avatar, Button, Field, inputCls, Modal } from './ui'

export interface Member {
  identityId: string
  name: string | null
  email?: string | null
  phone?: string | null
  roles: string[]
  branchIds: string[]
  mustChangePassword: boolean
  paused: boolean
  lastSignIn: string | null
  /** Joined more than 30 days ago and has not signed in since. */
  idle: boolean
}
interface Invite { id: string; name: string; email: string | null; phone: string | null; roles: string[]; invitedAt: string; expiresAt: string; expired: boolean }
interface Delivery { sent: boolean; to: string[] }
interface Invited { invite: Invite; link: string; temporaryPassword?: string; delivery: Delivery }
interface Team { members: Member[]; invites: Invite[]; seats: { members: number; invited: number; used: number; limit: number | null }; messaging: boolean }

const delivered = (d: Delivery) => (d.sent ? `Sent to ${d.to.join(' and ')}. You can also pass the link on yourself.` : 'Messages are not connected, so pass the link on yourself, for example on WhatsApp.')

/** What to hand over after inviting someone. The link and password are kept only as fingerprints on the server, so this is the one time they can be read. */
function InvitedModal({ r, onClose }: { r: Invited; onClose: () => void }) {
  return (
    <Modal title={`${r.invite.name} is invited`} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p>They join when they open the link and accept. {delivered(r.delivery)}</p>
        <CopyBox label={`Invitation link, works once, until ${fmtDate(r.invite.expiresAt)}. Shown only now.`} value={r.link} />
        {r.temporaryPassword && (
          <>
            <CopyBox label="Or a one-time password. Shown only now." value={r.temporaryPassword} />
            <p className="text-muted">Someone who has never used Swasthya can type {r.invite.phone ?? r.invite.email} and this password at the ordinary sign-in screen, then choose their own. For someone who already uses Swasthya it does nothing: they open the link and sign in as usual.</p>
          </>
        )}
        <Button className="w-full" onClick={onClose}>Done</Button>
      </div>
    </Modal>
  )
}
function ResetModal({ name, r, onClose }: { name: string; r: { link: string; expiresAt: string; delivery: Delivery }; onClose: () => void }) {
  return (
    <Modal title={`Reset link for ${name}`} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p>They open it and choose a new password. Until then their old one still works. {delivered(r.delivery)}</p>
        <CopyBox label="Works once, for one hour. Shown only now." value={r.link} />
        <p className="text-muted">Give it only to {name}, in person or on a number you know. If they use two-step sign-in they still need their code.</p>
        <Button className="w-full" onClick={onClose}>Done</Button>
      </div>
    </Modal>
  )
}

/** Things to choose any number of, as pressed or unpressed buttons. */
function Chips({ items, value, onChange }: { items: { value: string; label: string; hint?: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((r) => {
        const on = value.includes(r.value)
        return <button key={r.value} type="button" aria-pressed={on} title={r.hint} onClick={() => onChange(on ? value.filter((x) => x !== r.value) : [...value, r.value])} className={clsx('rounded-full border px-3.5 py-2 text-sm font-medium outline-none transition focus-visible:ring-4 focus-visible:ring-brand-200', on ? 'border-brand-800 bg-brand-800 text-white' : 'border-line bg-white text-ink hover:border-brand-300')}>{r.label}</button>
      })}
    </div>
  )
}
/** Only the roles this person may hand out, and the ones already given. What each chosen role is for is said underneath. */
function RoleChips({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const { me } = useAuth()
  const roles = useRoles()
  return (
    <Load q={roles} what="The roles">{(list) => {
      const mine = list.filter((r) => value.includes(r.key) || r.permissions.every((p) => (p === '*' ? !!me?.user.roles.includes('OWNER') : grants(me?.permissions ?? [], p))))
      return <><Chips items={mine.map((r) => ({ value: r.key, label: r.name, hint: r.description ?? undefined }))} value={value} onChange={onChange} />
        {value.length > 0 && <ul className="mt-2 space-y-0.5 text-xs text-muted">{mine.filter((r) => value.includes(r.key) && r.description).map((r) => <li key={r.key}><b className="font-semibold text-ink">{r.name}:</b> {r.description}</li>)}</ul>}</>
    }}</Load>
  )
}

type Asked = { what: 'remove' | 'pause' | 'reset' | 'resume'; m: Member }
type Editing = { what: 'roles' | 'branches' | 'name' | 'access'; m: Member }
interface BranchRow { id: string; name: string; active: boolean }

function InviteModal({ branches, messaging, onClose, onInvited }: { branches: BranchRow[]; messaging: boolean; onClose: () => void; onInvited: (r: Invited) => void }) {
  const [f, setF] = useState({ fullName: '', email: '', phone: '', roles: [] as string[], branchIds: [] as string[], oneTimePassword: false })
  const add = useMutation({
    mutationFn: () => api<Invited>('/team', { method: 'POST', body: JSON.stringify({ fullName: f.fullName, email: f.email.trim() || undefined, phone: f.phone || undefined, roles: f.roles, branchIds: f.branchIds.length ? f.branchIds : undefined, oneTimePassword: f.oneTimePassword }) }),
    onSuccess: onInvited,
  })
  const reachable = f.phone.length === 10 || f.email.includes('@')
  return (
    <Modal title="Invite someone" onClose={onClose} size="lg">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate() }} className="space-y-4">
        <Field label="Full name" required error={fieldError(add.error, 'fullName')}><input className={inputCls} required minLength={2} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} autoFocus /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Mobile number" hint="A mobile number or an email is needed" error={fieldError(add.error, 'phone')}><input className={inputCls} inputMode="numeric" maxLength={10} placeholder="10 digits" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Email" error={fieldError(add.error, 'email')}><input className={inputCls} type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        </div>
        <Field label="What they will do" required group><RoleChips value={f.roles} onChange={(roles) => setF({ ...f, roles })} /></Field>
        {branches.length > 1 && <Field label="Branches" group hint="Choose none for the main branch"><Chips items={branches.map((b) => ({ value: b.id, label: b.name }))} value={f.branchIds} onChange={(branchIds) => setF({ ...f, branchIds })} /></Field>}
        {!messaging && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.oneTimePassword} onChange={(e) => setF({ ...f, oneTimePassword: e.target.checked })} /><span>Also make a one-time password, for someone who cannot open a link</span></label>}
        <p className="text-xs text-muted">They choose their own password, or sign in with the one they already have. You will not see it.</p>
        <Problem error={restOf(add.error, 'fullName', 'phone', 'email')} />
        <Button type="submit" className="w-full" disabled={f.roles.length === 0 || !reachable || add.isPending}>{add.isPending ? 'Inviting…' : 'Invite'}</Button>
      </form>
    </Modal>
  )
}

/** One small change to one person: what is chosen, a line on what it does, and Save. */
function EditModal({ title, note, ready, save, onClose, children }: { title: string; note: string; ready: boolean; save: () => Promise<unknown>; onClose: () => void; children: ReactNode }) {
  const m = useMutation({ mutationFn: save, onSuccess: () => { toast('Saved'); onClose() } })
  return (
    <Modal title={title} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); m.mutate() }}>
        {children}<p className="text-xs text-muted">{note}</p><Problem error={m.error} />
        <Button type="submit" className="w-full" disabled={!ready || m.isPending}>{m.isPending ? 'Saving…' : 'Save'}</Button>
      </form>
    </Modal>
  )
}

/** Everyone with a sign-in here, who has been invited, and what can be done about each of them. */
export default function TeamDirectory() {
  const { me, can } = useAuth()
  const qc = useQueryClient()
  const { data: roleList } = useRoles()
  const roleLabel = (r: string) => roleList?.find((x) => x.key === r)?.name ?? roleName(r)
  const { data: allBranches } = useQuery({ queryKey: ['branches-manage'], queryFn: () => api<BranchRow[]>('/branches/manage'), enabled: can('branches:manage') })
  const team = useQuery({ queryKey: ['team'], queryFn: () => api<Team>('/team') })
  const [query, setQuery] = useState(''), [role, setRole] = useState(''), [state, setState] = useState('')
  const [adding, setAdding] = useState(false)
  const [invited, setInvited] = useState<Invited | null>(null)
  const [resetLink, setResetLink] = useState<{ name: string; r: { link: string; expiresAt: string; delivery: Delivery } } | null>(null)
  const [asking, setAsking] = useState<Asked | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [draft, setDraft] = useState<string[]>([]), [name, setName] = useState('')
  const [cancelling, setCancelling] = useState<Invite | null>(null)
  const done = () => { for (const k of ['team', 'organization']) void qc.invalidateQueries({ queryKey: [k] }) }
  const renew = useMutation({ mutationFn: (i: Invite) => api<Invited>(`/team/invites/${i.id}/renew`, { method: 'POST', body: '{}' }), onSuccess: (r) => { done(); setInvited(r) } })
  const branches = (allBranches ?? []).filter((b) => b.active)
  const edit = (what: Editing['what'], m: Member) => { setDraft(what === 'branches' ? m.branchIds : m.roles); setName(m.name ?? ''); setEditing({ what, m }) }
  const put = (m: Member, path: string, body: object, method = 'PUT') => api(`/team/${m.identityId}${path}`, { method, body: JSON.stringify(body) }).then(done)

  if (!team.data) return <Load q={team} what="The staff list" />
  const { members, invites, seats, messaging } = team.data
  const idle = members.filter((m) => m.idle && !m.paused)
  const q = query.toLowerCase().trim()
  const shown = members.filter((m) => (!q || [m.name, m.email, m.phone, ...m.roles.map(roleLabel)].some((x) => x?.toLowerCase().includes(q))) && (!role || m.roles.includes(role)) && (!state || (state === 'idle' ? m.idle && !m.paused : state === 'paused' ? m.paused : !m.paused)))
  const full = seats.limit !== null && seats.used >= seats.limit

  return (
    <div className="space-y-4">
      <Toolbar>
        <SearchBox value={query} onChange={setQuery} placeholder="Name, mobile, email or role" label="Search staff" className="w-72" />
        <div className="w-44"><Select value={role} onChange={setRole} ariaLabel="Role" options={[{ value: '', label: 'Every role' }, ...(roleList ?? []).filter((r) => r.members > 0).map((r) => ({ value: r.key, label: r.name, hint: String(r.members) }))]} /></div>
        <div className="w-52"><Select value={state} onChange={setState} ariaLabel="Access" options={[{ value: '', label: 'Any access' }, { value: 'on', label: 'Can sign in' }, { value: 'paused', label: 'Access paused' }, { value: 'idle', label: 'Unused for 30 days' }]} /></div>
        <span className="ml-auto text-sm text-muted">{members.length} {members.length === 1 ? 'person' : 'people'}{seats.limit !== null && `, ${seats.used} of ${seats.limit.toLocaleString('en-IN')} accounts used`}</span>
        <Button onClick={() => setAdding(true)} disabled={full}><Plus size={16} /> Invite someone</Button>
      </Toolbar>
      {full && <Notice title="Every staff account in your plan is used">Remove someone who has left, cancel an invitation, or change the plan under Settings.</Notice>}
      {idle.length > 0 && !state && <Notice title={`${idle.length} ${idle.length === 1 ? 'account has' : 'accounts have'} not been used for 30 days`}>Remove or pause the ones nobody needs. <button type="button" className="font-semibold underline underline-offset-2" onClick={() => setState('idle')}>Show them</button></Notice>}
      <Problem error={renew.error} />

      {invites.length > 0 && (
        <section aria-label="Invited, not joined yet" className="rounded-2xl ring-1 ring-line">
          <h2 className="px-4 pt-3 text-sm font-semibold">Invited, not joined yet</h2>
          <ul className="divide-y divide-line">
            {invites.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                <div className="min-w-0 flex-1"><p className="font-semibold">{i.name} <span className="font-normal text-muted">· {i.roles.map(roleLabel).join(', ')}</span></p>
                  <p className="text-xs text-muted">{[i.phone, i.email].filter(Boolean).join(' · ')} · {i.expired ? <span className="font-semibold text-amber-700">ran out on {fmtDate(i.expiresAt)}</span> : `open until ${fmtDate(i.expiresAt)}`}</p></div>
                {(!i.roles.includes('OWNER') || me?.user.roles.includes('OWNER')) && <span className="flex gap-2"><Button size="sm" variant="ghost" disabled={renew.isPending} onClick={() => renew.mutate(i)}><Link2 size={14} /> New link</Button><Button size="sm" variant="ghost" onClick={() => setCancelling(i)}>Cancel</Button></span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <Table label="Staff" minWidth={branches.length > 1 ? 820 : 680} head={['Person', 'Contact', 'Roles', ...(branches.length > 1 ? ['Branches'] : []), 'Last signed in', { label: '', sr: 'Actions' }]} empty={shown.length ? undefined : <Empty>Nobody matches. Change the search or the filters.</Empty>}>
        {shown.map((m) => {
          const isMe = m.identityId === me?.user.id, who = m.name ?? 'this person'
          // Only an organization admin changes another admin, and nobody changes themselves here.
          const locked = isMe || (!me?.user.roles.includes('OWNER') && m.roles.some((r) => r === 'OWNER' || r === 'ADMIN'))
          return (
            <tr key={m.identityId} className={clsx(m.paused && 'text-muted')}>
              <td><div className="flex items-center gap-3"><Avatar name={m.name} className="!size-9 !text-xs" /><div><p className="font-semibold">{m.name || 'No name'}{isMe && <span className="font-normal text-muted"> (you)</span>}</p>{m.paused ? <Pill className="bg-red-100 text-red-700">Access paused</Pill> : m.mustChangePassword && <span className="text-xs text-amber-700">Has not chosen a password yet</span>}</div></div></td>
              <td className="text-muted">{m.phone && <span className="block text-ink">{m.phone}</span>}{m.email && <span className="block break-all text-xs">{m.email}</span>}</td>
              <td>{m.roles.map(roleLabel).join(', ')}</td>
              {branches.length > 1 && <td className="text-muted">{m.branchIds.map((id) => allBranches?.find((b) => b.id === id)?.name).filter(Boolean).join(', ') || 'Main branch'}</td>}
              <td className="whitespace-nowrap text-muted">{m.lastSignIn ? fmtDate(m.lastSignIn) : 'Never'}</td>
              <td className="w-12 text-right"><RowMenu label={`Actions for ${who}`} items={[
                { label: 'See what they can do', icon: <ShieldCheck size={16} />, onSelect: () => edit('access', m) },
                !locked && { label: 'Change roles', icon: <UserCog size={16} />, onSelect: () => edit('roles', m) },
                !locked && branches.length > 1 && { label: 'Change branches', icon: <Building2 size={16} />, onSelect: () => edit('branches', m) },
                !locked && { label: 'Correct the name', icon: <Pencil size={16} />, onSelect: () => edit('name', m) },
                !locked && { label: 'Reset the password', icon: <KeyRound size={16} />, hint: 'Makes a link to pass on', onSelect: () => setAsking({ what: 'reset', m }) },
                !locked && (m.paused ? { label: 'Give access back', icon: <PlayCircle size={16} />, onSelect: () => setAsking({ what: 'resume', m }) } : { label: 'Pause access', icon: <PauseCircle size={16} />, onSelect: () => setAsking({ what: 'pause', m }) }),
                !locked && { label: 'Remove from the staff', icon: <Trash2 size={16} />, danger: true, onSelect: () => setAsking({ what: 'remove', m }) },
              ]} /></td>
            </tr>
          )
        })}
      </Table>

      {adding && <InviteModal branches={branches} messaging={messaging} onClose={() => setAdding(false)} onInvited={(r) => { done(); setAdding(false); setInvited(r) }} />}
      {editing?.what === 'roles' && <EditModal title={`Roles for ${editing.m.name ?? 'this person'}`} note="The change reaches their open screens within seconds. They are not signed out." ready={draft.length > 0} save={() => put(editing.m, '/roles', { roles: draft })} onClose={() => setEditing(null)}><RoleChips value={draft} onChange={setDraft} /></EditModal>}
      {editing?.what === 'branches' && <EditModal title={`Branches for ${editing.m.name ?? 'this person'}`} note="With none chosen they work in the main branch. A role that covers all branches is not limited by this." ready save={() => put(editing.m, '/branches', { branchIds: draft })} onClose={() => setEditing(null)}><Chips items={branches.map((b) => ({ value: b.id, label: b.name }))} value={draft} onChange={setDraft} /></EditModal>}
      {editing?.what === 'name' && <EditModal title="Name shown at your hospital" note="The mobile number and email they sign in with are theirs. They change them under Your sign-in." ready={name.trim().length >= 2} save={() => put(editing.m, '', { fullName: name.trim() }, 'PATCH')} onClose={() => setEditing(null)}><Field label="Full name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={100} autoFocus /></Field></EditModal>}
      {editing?.what === 'access' && <Access personId={editing.m.identityId} canEdit={can('roles:manage')} onClose={() => setEditing(null)} />}
      {invited && <InvitedModal r={invited} onClose={() => setInvited(null)} />}
      {resetLink && <ResetModal {...resetLink} onClose={() => setResetLink(null)} />}
      {cancelling && <ConfirmModal title={`Cancel the invitation to ${cancelling.name}?`} action="Cancel invitation" danger onClose={() => setCancelling(null)} onConfirm={() => api(`/team/invites/${cancelling.id}`, { method: 'DELETE' }).then(() => { done(); toast('Invitation cancelled') })}><p>The link they have stops working. You can invite them again later.</p></ConfirmModal>}
      {asking?.what === 'reset' && <ConfirmModal title={`Reset the password for ${asking.m.name}?`} action="Make a link" onClose={() => setAsking(null)} onConfirm={async () => setResetLink({ name: asking.m.name ?? 'them', r: await api(`/team/${asking.m.identityId}/reset-password`, { method: 'POST', body: '{}' }) })}><p>You get a link to pass on, not a password. Be sure it is really {asking.m.name} asking.</p></ConfirmModal>}
      {asking?.what === 'pause' && <ConfirmModal title={`Pause access for ${asking.m.name}?`} action="Pause access" danger reason="Reason (kept in the audit trail)" onClose={() => setAsking(null)} onConfirm={(reason) => put(asking.m, '/paused', { paused: true, reason }).then(() => toast('Access paused'))}><p>They are signed out here within seconds and cannot sign in to your hospital until you give access back. Their roles are kept. Other hospitals they work at are not affected.</p></ConfirmModal>}
      {asking?.what === 'resume' && <ConfirmModal title={`Give access back to ${asking.m.name}?`} action="Give access back" onClose={() => setAsking(null)} onConfirm={() => put(asking.m, '/paused', { paused: false }).then(() => toast('Access given back'))}><p>They can sign in again with the same roles as before.</p></ConfirmModal>}
      {asking?.what === 'remove' && <ConfirmModal title={`Remove ${asking.m.name} from the staff?`} action="Remove" danger onClose={() => setAsking(null)} onConfirm={() => api(`/team/${asking.m.identityId}`, { method: 'DELETE' }).then(() => { done(); toast(`${asking.m.name} removed from the staff`) })}><p>They are signed out here within seconds. What they recorded stays, under their name. To bring them back you invite them again.</p></ConfirmModal>}
    </div>
  )
}
