import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  Building2,
  Edit2,
  KeyRound,
  Link2,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserCog,
  Users,
} from 'lucide-react'
import { ConfirmModal, CopyBox, Problem } from '@hms/ui-web'
import { useState, type FormEvent } from 'react'
import { grants, useAuth } from '../auth'
import { Button, Field, inputCls, Modal } from './ui'
import { api } from '../lib/api'
import { fmtDate } from '../lib/format'
import Access from '../pages/settings/Access'
import { useRoles } from '../pages/settings/Roles'

export interface Member {
  identityId: string
  name: string | null
  email?: string | null
  phone?: string | null
  roles: string[]
  branchIds: string[]
  mustChangePassword: boolean
  paused: boolean
}
interface Invite { id: string; name: string; email: string | null; phone: string | null; roles: string[]; invitedAt: string; expiresAt: string; expired: boolean }
interface Delivery { sent: boolean; to: string[] }
interface Invited { invite: Invite; link: string; temporaryPassword?: string; delivery: Delivery }
interface Team { members: Member[]; invites: Invite[]; seats: { members: number; invited: number; used: number; limit: number }; messaging: boolean }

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

function RoleChips({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const { me } = useAuth()
  const { data: roles } = useRoles()
  return (
    <div className="flex flex-wrap gap-2">
      {roles
        ?.filter((r) => value.includes(r.key) || r.permissions.every((p) => (p === '*' ? !!me?.user.roles.includes('OWNER') : grants(me?.permissions ?? [], p))))
        .map((r) => {
          const on = value.includes(r.key)
          return (
            <button
              key={r.key}
              type="button"
              aria-pressed={on}
              title={r.description ?? ''}
              onClick={() => onChange(on ? value.filter((x) => x !== r.key) : [...value, r.key])}
              className={clsx(
                'rounded-full border px-3 py-1.5 text-xs font-semibold transition',
                on ? 'border-brand-800 bg-brand-800 text-white' : 'border-line bg-white text-ink hover:border-brand-300',
              )}
            >
              {r.name}
            </button>
          )
        })}
    </div>
  )
}

export default function TeamDirectory() {
  const { me, can } = useAuth()
  const qc = useQueryClient()
  const { data: roleList } = useRoles()
  const roleLabel = (r: string) => roleList?.find((x) => x.key === r)?.name ?? r

  const { data: allBranches } = useQuery({
    queryKey: ['branches-manage'],
    queryFn: () => api<{ id: string; code: string; name: string; active: boolean }[]>('/branches/manage'),
    enabled: can('branches:manage'),
  })

  const { data, error: loadError, refetch } = useQuery({ queryKey: ['team'], queryFn: () => api<Team>('/team') })

  const [query, setQuery] = useState('')
  const [roleFilter, setRoleFilter] = useState<string>('ALL')
  const [inspecting, setInspecting] = useState<Member | null>(null)
  const [placing, setPlacing] = useState<Member | null>(null)
  const [placed, setPlaced] = useState<string[]>([])
  const [editingProfile, setEditingProfile] = useState<Member | null>(null)
  const [displayName, setDisplayName] = useState('')

  const [adding, setAdding] = useState(false)
  const [editingRoles, setEditingRoles] = useState<Member | null>(null)
  const [roles, setRoles] = useState<string[]>([])
  const [invited, setInvited] = useState<Invited | null>(null)
  const [resetLink, setResetLink] = useState<{ name: string; r: { link: string; expiresAt: string; delivery: Delivery } } | null>(null)
  const [asking, setAsking] = useState<{ what: 'remove' | 'pause' | 'reset'; m: Member } | null>(null)
  const [cancelling, setCancelling] = useState<Invite | null>(null)
  const blank = { fullName: '', email: '', phone: '', roles: [] as string[], branchIds: [] as string[], oneTimePassword: false }
  const [f, setF] = useState(blank)

  const done = () => {
    qc.invalidateQueries({ queryKey: ['team'] })
    qc.invalidateQueries({ queryKey: ['team-stats'] })
  }

  const add = useMutation({
    mutationFn: () => api<Invited>('/team', { method: 'POST', body: JSON.stringify({ fullName: f.fullName, email: f.email.trim() || undefined, phone: f.phone || undefined, roles: f.roles, branchIds: f.branchIds.length ? f.branchIds : undefined, oneTimePassword: f.oneTimePassword }) }),
    onSuccess: (r) => { done(); setAdding(false); setF(blank); setInvited(r) },
  })
  const renew = useMutation({ mutationFn: (i: Invite) => api<Invited>(`/team/invites/${i.id}/renew`, { method: 'POST', body: '{}' }), onSuccess: (r) => { done(); setInvited(r) } })
  const resume = useMutation({ mutationFn: (m: Member) => api(`/team/${m.identityId}/paused`, { method: 'PUT', body: JSON.stringify({ paused: false }) }), onSuccess: done })

  const saveRoles = useMutation({
    mutationFn: () => api(`/team/${editingRoles!.identityId}/roles`, { method: 'PUT', body: JSON.stringify({ roles }) }),
    onSuccess: () => {
      done()
      setEditingRoles(null)
    },
  })

  const saveBranches = useMutation({
    mutationFn: () => api(`/team/${placing!.identityId}/branches`, { method: 'PUT', body: JSON.stringify({ branchIds: placed }) }),
    onSuccess: () => {
      done()
      setPlacing(null)
    },
  })

  const updateProfile = useMutation({
    mutationFn: () => api(`/team/${editingProfile!.identityId}`, { method: 'PATCH', body: JSON.stringify({ fullName: displayName.trim() }) }),
    onSuccess: () => { done(); setEditingProfile(null) },
  })

  const members = data?.members ?? []
  const filtered = members.filter((m) => {
    const q = query.toLowerCase().trim()
    const matchesQuery =
      !q ||
      (m.name && m.name.toLowerCase().includes(q)) ||
      (m.email && m.email.toLowerCase().includes(q)) ||
      (m.phone && m.phone.includes(q)) ||
      m.roles.some((r) => r.toLowerCase().includes(q))
    const matchesRole = roleFilter === 'ALL' || m.roles.includes(roleFilter)
    return matchesQuery && matchesRole
  })

  const err = (renew.error || resume.error) as Error | null

  if (!data) return loadError ? <Problem error={loadError as Error} retry={() => void refetch()} /> : <p role="status" className="py-8 text-center text-sm text-muted">Loading the staff list…</p>
  const seats = data.seats

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="relative w-64 sm:w-80">
            <Search className="absolute left-3 top-2.5 text-muted" size={16} />
            <input
              className={`${inputCls} !pl-9`}
              aria-label="Search staff"
              placeholder="Search staff by name, email, phone..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <span className="text-xs text-muted">
            <b>{members.length}</b> staff account{members.length === 1 ? '' : 's'}{seats.invited > 0 && <>, <b>{seats.invited}</b> invited</>} ({seats.limit >= 1000 ? 'no limit' : `${seats.used} of ${seats.limit} in use`})
          </span>
        </div>

        {can('team:manage') && (
          <Button onClick={() => setAdding(true)}>
            <Plus size={16} /> Invite someone
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        <span className="mr-1 text-xs font-semibold text-muted">Role filter:</span>
        {['ALL', 'DOCTOR', 'NURSE', 'RECEPTIONIST', 'PHARMACIST', 'PATHOLOGIST', 'LAB_TECH', 'RADIOLOGIST', 'RADIOGRAPHER', 'MRD', 'ADMIN', 'OWNER'].map((rf) => (
          <button
            key={rf}
            onClick={() => setRoleFilter(rf)}
            className={clsx(
              'rounded-full px-3 py-1 text-xs font-medium transition',
              roleFilter === rf ? 'bg-brand-800 text-white shadow-sm' : 'border border-line bg-surface text-muted hover:text-ink',
            )}
          >
            {rf === 'ALL' ? 'All Roles' : roleLabel(rf)}
          </button>
        ))}
      </div>

      <Problem error={err} />

      {data.invites.length > 0 && (
        <section aria-label="Invitations not yet accepted" className="rounded-2xl ring-1 ring-line">
          <h3 className="px-4 pt-3 text-sm font-semibold">Invited, not joined yet</h3>
          <ul className="divide-y divide-line">
            {data.invites.map((i) => {
              const mine = i.roles.every((k) => (k === 'OWNER' ? me?.user.roles.includes('OWNER') : true))
              return (
                <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                  <div className="min-w-0 flex-1"><p className="font-semibold">{i.name} <span className="font-normal text-muted">· {i.roles.map(roleLabel).join(', ')}</span></p>
                    <p className="text-xs text-muted">{[i.phone, i.email].filter(Boolean).join(' · ')} · {i.expired ? <span className="font-semibold text-amber-700">ran out on {fmtDate(i.expiresAt)}</span> : `open until ${fmtDate(i.expiresAt)}`}</p></div>
                  {mine && <span className="flex gap-2"><Button variant="ghost" className="!px-3 !py-1.5" disabled={renew.isPending} onClick={() => renew.mutate(i)}><Link2 size={15} />New link</Button><Button variant="ghost" className="!px-3 !py-1.5" onClick={() => setCancelling(i)}>Cancel</Button></span>}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
        <table className="w-full min-w-[700px] text-left text-sm">
          <thead className="bg-surface text-xs font-semibold">
            <tr>
              <th className="px-4 py-3.5">Staff Member</th>
              <th className="px-4 py-3.5">Contact Details</th>
              <th className="px-4 py-3.5">Assigned Roles</th>
              <th className="hidden px-4 py-3.5 lg:table-cell">Branches</th>
              <th className="px-4 py-3.5 text-right">Access & Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {filtered.map((m) => {
              const locked = !me?.user.roles.includes('OWNER') && m.roles.some((r) => r === 'OWNER' || r === 'ADMIN')
              const isMe = m.identityId === me?.user.id
              const branchNames = allBranches
                ? m.branchIds.map((bid) => allBranches.find((b) => b.id === bid)?.name).filter(Boolean)
                : []

              return (
                <tr key={m.identityId} className="hover:bg-surface/50">
                  <td className="px-4 py-3.5">
                    <div className="flex items-center gap-2.5">
                      <div className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-100 font-semibold text-brand-800">
                        {m.name ? m.name.charAt(0).toUpperCase() : 'U'}
                      </div>
                      <div>
                        <p className="font-semibold text-ink">
                          {m.name || 'Unnamed staff'}
                          {isMe && (
                            <span className="ml-2 rounded-full bg-brand-100 px-2 py-0.5 text-xs font-semibold text-brand-700">
                              You
                            </span>
                          )}
                        </p>
                        {m.paused ? (
                          <span className="text-xs font-semibold text-red-600">Access paused</span>
                        ) : m.mustChangePassword ? (
                          <span className="text-xs font-medium text-amber-700">Has not chosen a password yet</span>
                        ) : (
                          <span className="flex items-center gap-1 text-xs text-emerald-700">
                            <UserCheck size={11} /> Active
                          </span>
                        )}
                      </div>
                    </div>
                  </td>

                  <td className="px-4 py-3.5 text-xs text-muted">
                    <p className="font-medium text-ink">{m.email || '-'}</p>
                    {m.phone && <p>{m.phone}</p>}
                  </td>

                  <td className="px-4 py-3.5">
                    <div className="flex flex-wrap gap-1.5">
                      {m.roles.map((r) => (
                        <span
                          key={r}
                          className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-ink ring-1 ring-line"
                        >
                          {roleLabel(r)}
                        </span>
                      ))}
                    </div>
                  </td>

                  <td className="hidden px-4 py-3.5 text-xs text-muted lg:table-cell">
                    {branchNames.length > 0 ? (
                      branchNames.join(', ')
                    ) : (
                      <span className="text-muted">Main Branch</span>
                    )}
                  </td>

                  <td className="px-4 py-3.5 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-brand-700"
                        title="Granular Permissions & Exceptions"
                        aria-label="Granular Permissions & Exceptions"
                        onClick={() => setInspecting(m)}
                      >
                        <ShieldCheck size={17} />
                      </button>

                      {!locked && !isMe && can('team:manage') && (
                        <>
                          <button
                            className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-ink"
                            title="Change the name shown here"
                            aria-label={`Change the name shown for ${m.name ?? 'this person'}`}
                            onClick={() => { setEditingProfile(m); setDisplayName(m.name ?? '') }}
                          >
                            <Edit2 size={16} />
                          </button>

                          <button
                            className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-ink"
                            title="Change Roles"
                            aria-label="Change Roles"
                            onClick={() => {
                              setEditingRoles(m)
                              setRoles(m.roles)
                            }}
                          >
                            <UserCog size={17} />
                          </button>

                          {allBranches && allBranches.length > 1 && (
                            <button
                              className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-ink"
                              title="Assign Branches"
                              aria-label="Assign Branches"
                              onClick={() => {
                                setPlacing(m)
                                setPlaced(m.branchIds)
                              }}
                            >
                              <Building2 size={16} />
                            </button>
                          )}

                          <button
                            className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-amber-700"
                            title="Make a password reset link"
                            aria-label={`Make a password reset link for ${m.name ?? 'this person'}`}
                            onClick={() => setAsking({ what: 'reset', m })}
                          >
                            <KeyRound size={16} />
                          </button>

                          <button
                            className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-amber-700"
                            title={m.paused ? 'Give access back' : 'Pause access'}
                            aria-label={`${m.paused ? 'Give access back to' : 'Pause access for'} ${m.name ?? 'this person'}`}
                            onClick={() => (m.paused ? resume.mutate(m) : setAsking({ what: 'pause', m }))}
                          >
                            {m.paused ? <PlayCircle size={17} /> : <PauseCircle size={17} />}
                          </button>

                          <button
                            className="rounded-lg p-1.5 text-muted hover:bg-red-50 hover:text-red-600"
                            title="Remove Member"
                            aria-label="Remove Member"
                            onClick={() => setAsking({ what: 'remove', m })}
                          >
                            <Trash2 size={16} />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>

        {filtered.length === 0 && (
          <div className="py-12 text-center text-sm text-muted">
            <Users className="mx-auto mb-2 text-muted" size={28} />
            <p>No staff members matched your search or filter.</p>
          </div>
        )}
      </div>

      {adding && (
        <Modal title="Invite someone to your staff" onClose={() => setAdding(false)}>
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate() }} className="space-y-4">
            <Field label="Full name"><input className={inputCls} required minLength={2} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} autoFocus /></Field>
            <Field label="Mobile number"><input className={inputCls} inputMode="numeric" maxLength={10} placeholder="10 digits" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value.replace(/\D/g, '') })} /></Field>
            <Field label="Email address (if they have no mobile number, or as well)"><input className={inputCls} type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
            <div><p className="mb-1.5 text-sm font-medium">What they will do</p><RoleChips value={f.roles} onChange={(v) => setF({ ...f, roles: v })} /></div>
            {allBranches && allBranches.filter((b) => b.active).length > 1 && (
              <div><p className="mb-1.5 text-sm font-medium">Branches (none: the main branch)</p>
                <div className="flex flex-wrap gap-2">{allBranches.filter((b) => b.active).map((b) => { const on = f.branchIds.includes(b.id); return <button key={b.id} type="button" aria-pressed={on} onClick={() => setF({ ...f, branchIds: on ? f.branchIds.filter((x) => x !== b.id) : [...f.branchIds, b.id] })} className={clsx('rounded-full border px-3 py-1.5 text-xs font-semibold transition', on ? 'border-brand-800 bg-brand-800 text-white' : 'border-line bg-white hover:border-brand-300')}>{b.name}</button> })}</div></div>
            )}
            {!data.messaging && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.oneTimePassword} onChange={(e) => setF({ ...f, oneTimePassword: e.target.checked })} /><span>Also make a one-time password, for someone who cannot open a link</span></label>}
            <p className="text-xs text-muted">They choose their own password, or sign in with the one they already have. You will not see it.</p>
            <Problem error={add.error as Error | null} />
            <Button type="submit" className="w-full" disabled={f.roles.length === 0 || (f.phone.length !== 10 && !f.email.includes('@')) || add.isPending}>{add.isPending ? 'Please wait…' : 'Invite'}</Button>
          </form>
        </Modal>
      )}

      {editingRoles && (
        <Modal title={`Roles for ${editingRoles.name || 'Staff'}`} onClose={() => setEditingRoles(null)}>
          <div className="space-y-4">
            <RoleChips value={roles} onChange={setRoles} />
            <p className="text-xs text-muted">
              The change reaches their open screens within seconds. They are not signed out.
            </p>
            {saveRoles.error && <p className="text-sm text-red-600">{(saveRoles.error as Error).message}</p>}
            <Button className="w-full" disabled={roles.length === 0 || saveRoles.isPending} onClick={() => saveRoles.mutate()}>
              Save Role Assignments
            </Button>
          </div>
        </Modal>
      )}

      {editingProfile && (
        <Modal title="Name shown at your hospital" onClose={() => setEditingProfile(null)}>
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); updateProfile.mutate() }} className="space-y-4">
            <Field label="Full name"><input className={inputCls} value={displayName} onChange={(e) => setDisplayName(e.target.value)} required minLength={2} maxLength={100} autoFocus /></Field>
            <p className="text-xs text-muted">The mobile number and email they sign in with are theirs. They change them from their own Security page.</p>
            <Problem error={updateProfile.error as Error | null} />
            <Button type="submit" className="w-full" disabled={displayName.trim().length < 2 || updateProfile.isPending}>Save</Button>
          </form>
        </Modal>
      )}

      {placing && allBranches && (
        <Modal title={`Branch Access for ${placing.name || 'Staff'}`} onClose={() => setPlacing(null)}>
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {allBranches
                .filter((b) => b.active)
                .map((b) => {
                  const on = placed.includes(b.id)
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setPlaced(on ? placed.filter((x) => x !== b.id) : [...placed, b.id])}
                      className={clsx(
                        'rounded-full border px-3 py-1.5 text-xs font-semibold transition',
                        on ? 'border-brand-800 bg-brand-800 text-white' : 'border-line bg-white hover:border-brand-300',
                      )}
                    >
                      {b.name}
                    </button>
                  )
                })}
            </div>
            <p className="text-xs text-muted">
              With none selected, the staff member works in the Main branch. Staff members with role permissions for all branches are not limited by this selection.
            </p>
            {saveBranches.error && <p className="text-sm text-red-600">{(saveBranches.error as Error).message}</p>}
            <Button className="w-full" disabled={saveBranches.isPending} onClick={() => saveBranches.mutate()}>
              Save Branch Access
            </Button>
          </div>
        </Modal>
      )}

      {inspecting && (
        <Access personId={inspecting.identityId} canEdit={can('roles:manage')} onClose={() => setInspecting(null)} />
      )}

      {invited && <InvitedModal r={invited} onClose={() => setInvited(null)} />}
      {resetLink && <ResetModal {...resetLink} onClose={() => setResetLink(null)} />}
      {cancelling && <ConfirmModal title={`Cancel the invitation to ${cancelling.name}?`} action="Cancel invitation" danger onClose={() => setCancelling(null)} onConfirm={() => api(`/team/invites/${cancelling.id}`, { method: 'DELETE' }).then(done)}><p>The link they have stops working. You can invite them again later.</p></ConfirmModal>}
      {asking?.what === 'reset' && <ConfirmModal title={`Reset the password for ${asking.m.name}?`} action="Make a link" onClose={() => setAsking(null)} onConfirm={async () => setResetLink({ name: asking.m.name ?? 'them', r: await api(`/team/${asking.m.identityId}/reset-password`, { method: 'POST', body: '{}' }) })}><p>You get a link to pass on, not a password. Be sure it is really {asking.m.name} asking.</p></ConfirmModal>}
      {asking?.what === 'pause' && <ConfirmModal title={`Pause access for ${asking.m.name}?`} action="Pause access" danger reason="Reason (kept in the audit trail)" onClose={() => setAsking(null)} onConfirm={(reason) => api(`/team/${asking.m.identityId}/paused`, { method: 'PUT', body: JSON.stringify({ paused: true, reason }) }).then(done)}><p>They are signed out here within seconds and cannot sign in to your hospital until you give access back. Their roles are kept. Other hospitals they work at are not affected.</p></ConfirmModal>}
      {asking?.what === 'remove' && <ConfirmModal title={`Remove ${asking.m.name}?`} action="Remove" danger onClose={() => setAsking(null)} onConfirm={() => api(`/team/${asking.m.identityId}`, { method: 'DELETE' }).then(done)}><p>They are signed out here within seconds. What they recorded stays, under their name. To bring them back you invite them again.</p></ConfirmModal>}
    </div>
  )
}
