import { Button, ConfirmModal, Empty, Field, fieldError, inputCls, Load, Modal, PageHeader, Pill, Problem, restOf, RowMenu, SearchBox, Select, Table, toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api } from '../lib/api'
import { fmtWhen, many } from '../lib/format'

interface Ann { id: string; title: string; body: string; severity: 'INFO' | 'WARNING' | 'CRITICAL'; allTenants: boolean; tenantIds: string[]; startsAt: string; endsAt: string | null }
const TONE = { INFO: ['Information', 'bg-sky-100 text-sky-800', 'bg-sky-50 text-sky-900 ring-sky-200'], WARNING: ['Warning', 'bg-amber-100 text-amber-800', 'bg-amber-50 text-amber-900 ring-amber-200'], CRITICAL: ['Urgent', 'bg-red-100 text-red-700', 'bg-red-50 text-red-800 ring-red-200'] } as const
const useHospitals = () => useQuery({ queryKey: ['hospitals', '', ''], queryFn: () => api<{ id: string; name: string; status: string }[]>('/platform/tenants') })

function NewOne({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(), hospitals = useHospitals()
  const [f, setF] = useState({ title: '', body: '', severity: 'INFO' as Ann['severity'], all: true, ids: [] as string[], endsAt: '' }), [find, setFind] = useState('')
  const add = useMutation({
    mutationFn: () => api('/platform/announcements', { method: 'POST', body: JSON.stringify({ title: f.title, body: f.body, severity: f.severity, allTenants: f.all, tenantIds: f.all ? [] : f.ids, endsAt: f.endsAt ? new Date(f.endsAt).toISOString() : null }) }),
    onSuccess: () => { toast('Announcement published'); void qc.invalidateQueries({ queryKey: ['announcements'] }); onClose() },
  })
  const ready = f.title.trim().length >= 3 && f.body.trim().length >= 3 && (f.all || f.ids.length > 0), e = (k: string) => fieldError(add.error, k)
  const list = (hospitals.data ?? []).filter((h) => h.status !== 'CLOSED' && h.name.toLowerCase().includes(find.trim().toLowerCase()))
  return (
    <Modal title="New announcement" size="lg" onClose={onClose} dirty={!!(f.title || f.body)}>
      <form className="space-y-4 text-sm" onSubmit={(ev: FormEvent) => { ev.preventDefault(); if (ready && !add.isPending) add.mutate() }}>
        <Field label="Title" required error={e('title')}><input className={inputCls} required minLength={3} maxLength={100} value={f.title} onChange={(x) => setF({ ...f, title: x.target.value })} placeholder="Planned maintenance on Sunday night" autoFocus /></Field>
        <Field label="Message" required error={e('body')}><textarea className={inputCls} rows={3} required minLength={3} maxLength={600} value={f.body} onChange={(x) => setF({ ...f, body: x.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="How important"><Select value={f.severity} onChange={(severity) => setF({ ...f, severity })} ariaLabel="How important" options={(Object.keys(TONE) as Ann['severity'][]).map((k) => ({ value: k, label: TONE[k][0] }))} /></Field>
          <Field label="Show it until" hint="Empty means until you remove it" error={e('endsAt')}><input type="datetime-local" className={inputCls} value={f.endsAt} onChange={(x) => setF({ ...f, endsAt: x.target.value })} /></Field>
        </div>
        <Field label="Who sees it" group><div className="flex flex-wrap gap-x-6 gap-y-2 font-normal"><label className="flex items-center gap-2"><input type="radio" checked={f.all} onChange={() => setF({ ...f, all: true })} /> Every hospital</label><label className="flex items-center gap-2"><input type="radio" checked={!f.all} onChange={() => setF({ ...f, all: false })} /> Only some{!f.all && f.ids.length > 0 && ` (${f.ids.length} chosen)`}</label></div></Field>
        {!f.all && <div className="space-y-2"><SearchBox value={find} onChange={setFind} placeholder="Name of the hospital" label="Find a hospital" /><ul className="max-h-48 overflow-y-auto rounded-xl p-2 ring-1 ring-line">{list.map((h) => <li key={h.id}><label className="flex min-h-9 items-center gap-2.5 rounded-lg px-2 hover:bg-surface"><input type="checkbox" checked={f.ids.includes(h.id)} onChange={(x) => setF({ ...f, ids: x.target.checked ? [...f.ids, h.id] : f.ids.filter((y) => y !== h.id) })} /> {h.name}</label></li>)}{list.length === 0 && <li className="px-2 py-3 text-muted">No hospital matches.</li>}</ul></div>}
        {(f.title || f.body) && <div><p className="mb-1.5 text-xs text-muted">How staff will see it, at the top of every page</p><div className={`rounded-xl px-4 py-3 ring-1 ${TONE[f.severity][2]}`}><b>{f.title || 'Title'}</b> {f.body}</div></div>}
        <Problem error={restOf(add.error, 'title', 'body', 'endsAt')} />
        <Button type="submit" className="w-full" disabled={!ready || add.isPending}>{add.isPending ? 'Publishing…' : f.all ? 'Publish to every hospital' : `Publish to ${many(f.ids.length, 'hospital')}`}</Button>
      </form>
    </Modal>
  )
}

export default function Announcements() {
  const qc = useQueryClient(), hospitals = useHospitals()
  const q = useQuery({ queryKey: ['announcements'], queryFn: () => api<Ann[]>('/platform/announcements') })
  const [adding, setAdding] = useState(false), [removing, setRemoving] = useState<Ann | null>(null)
  const over = (a: Ann) => !!a.endsAt && new Date(a.endsAt) < new Date()
  const to = (a: Ann) => (a.allTenants ? 'Every hospital' : a.tenantIds.length <= 2 ? a.tenantIds.map((id) => hospitals.data?.find((h) => h.id === id)?.name ?? 'One hospital').join(', ') : many(a.tenantIds.length, 'hospital'))
  return (
    <div>
      <PageHeader title="Announcements" sub="A line at the top of every page for the staff of the hospitals you choose."><Button onClick={() => setAdding(true)}><Plus size={16} /> New announcement</Button></PageHeader>
      <Load q={q} what="The announcements">{(list) => list.length === 0 ? <Empty>Nothing has been announced yet.</Empty> : (
        <Table label="Announcements" minWidth={680} head={['Announcement', 'Who sees it', 'Shown', { label: '', sr: 'Actions' }]}>
          {list.map((a) => (
            <tr key={a.id} className={over(a) ? 'text-muted' : ''}>
              <td className="max-w-lg break-words"><span className="flex flex-wrap items-center gap-2"><b>{a.title}</b><Pill className={TONE[a.severity][1]}>{TONE[a.severity][0]}</Pill></span><span className="mt-1 block text-muted">{a.body}</span></td>
              <td>{to(a)}</td><td className="whitespace-nowrap text-xs">from {fmtWhen(a.startsAt)}<span className="block">{a.endsAt ? `${over(a) ? 'ended' : 'until'} ${fmtWhen(a.endsAt)}` : 'until you remove it'}</span></td>
              <td className="text-right"><RowMenu label={`Actions for ${a.title}`} items={[{ label: 'Remove', danger: true, onSelect: () => setRemoving(a) }]} /></td>
            </tr>
          ))}
        </Table>
      )}</Load>
      {adding && <NewOne onClose={() => setAdding(false)} />}
      {removing && <ConfirmModal title="Remove this announcement?" action="Remove" danger onClose={() => setRemoving(null)} onConfirm={() => api(`/platform/announcements/${removing.id}`, { method: 'DELETE' }).then(() => { toast('Announcement removed'); void qc.invalidateQueries({ queryKey: ['announcements'] }) })}><p>“{removing.title}” disappears from the screens of the hospitals that see it.</p></ConfirmModal>}
    </div>
  )
}
