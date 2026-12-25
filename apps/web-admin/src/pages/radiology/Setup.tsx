import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MODALITIES, type Modality } from '@hms/contracts'
import { CopyBox } from '@hms/ui-web'
import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import Select from '../../components/Select'
import { LoadError, Loading, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import type { Room } from '../../lib/imaging'

interface Settings { allowSameVerifier: boolean; criticalEscalateMinutes: number; billAt: 'ORDER' | 'PERFORMED'; maxFileMb: number; serverMaxMb: number; branch: string; pcpndt: { regNo: string; validUntil: string } | null; verifiers: { id: string; name: string | null }[]; worklistKeySet: boolean; pacs: { enabled: boolean; baseUrl: string; auth: 'NONE' | 'BEARER' | 'BASIC'; secretSet: boolean; viewerUrl: string | null } | null }
const patch = (body: object) => api<Settings>('/radiology/settings', { method: 'PATCH', body: JSON.stringify(body) })
const Card = ({ title, text, children }: { title: string; text?: string; children: React.ReactNode }) => <section className="space-y-3 rounded-2xl p-5 text-sm ring-1 ring-line"><div><h2 className="font-semibold">{title}</h2>{text && <p className="mt-0.5 text-muted">{text}</p>}</div>{children}</section>

function RoomForm({ r, onClose }: { r: Room | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: r?.name ?? '', modality: r?.modality ?? ('DX' as Modality), ae: r?.aeTitle ?? '', active: r?.active ?? true })
  const save = useMutation({ mutationFn: () => api(r ? `/radiology/rooms/${r.id}` : '/radiology/rooms', { method: r ? 'PATCH' : 'POST', body: JSON.stringify({ name: f.name, modality: f.modality, aeTitle: f.ae || null, ...(r ? { active: f.active } : {}) }) }), onSuccess: () => { for (const k of ['scan-rooms', 'scan-schedule']) void qc.invalidateQueries({ queryKey: [k] }); onClose() } })
  return (
    <Modal title={r ? `Change ${r.name}` : 'Add a room or machine'} onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-4">
      <Field label="Name"><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={60} placeholder="X-ray room 1" autoFocus /></Field><Field label="Kind of scan"><Select value={f.modality} onChange={(modality) => setF({ ...f, modality })} options={Object.entries(MODALITIES).map(([value, label]) => ({ value: value as Modality, label }))} /></Field>
      <Field label="AE title of the machine (optional, from its DICOM settings)"><input className={inputCls} value={f.ae} onChange={(e) => setF({ ...f, ae: e.target.value })} maxLength={16} /></Field>
      {r && <label className="flex min-h-10 items-center gap-2.5 text-sm font-medium"><input type="checkbox" className="size-4 accent-brand-700" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />In use</label>}
      <Problem error={save.error} /><Button type="submit" className="w-full" disabled={f.name.trim().length < 2 || save.isPending}>Save</Button>
    </form></Modal>
  )
}

function Archive({ s, done }: { s: Settings; done: () => void }) {
  const [f, setF] = useState({ enabled: s.pacs?.enabled ?? false, url: s.pacs?.baseUrl ?? '', auth: s.pacs?.auth ?? ('NONE' as const), secret: '', viewer: s.pacs?.viewerUrl ?? '' })
  const save = useMutation({ mutationFn: () => api('/radiology/pacs', { method: 'PUT', body: JSON.stringify({ enabled: f.enabled, baseUrl: f.url, auth: f.auth, secret: f.secret || undefined, viewerUrl: f.viewer || null }) }), onSuccess: () => { setF({ ...f, secret: '' }); done() } })
  const test = useMutation({ mutationFn: () => api('/radiology/pacs/test', { method: 'POST', body: '{}' }) })
  return (
    <Card title="Image archive (PACS)" text="Connects to an archive that speaks DICOMweb, such as Orthanc or dcm4chee. Staff can then find a study, bring its images here, and send uploaded images there.">
      <form onSubmit={(e) => { e.preventDefault(); test.reset(); save.mutate() }} className="space-y-3">
        <Field label="DICOMweb address"><input className={inputCls} value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://pacs.example.org/dicom-web" inputMode="url" /></Field>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Sign-in"><Select value={f.auth} onChange={(auth) => setF({ ...f, auth })} options={[{ value: 'NONE', label: 'None' }, { value: 'BEARER', label: 'Token' }, { value: 'BASIC', label: 'Name and password' }]} /></Field>{f.auth !== 'NONE' && <Field label={f.auth === 'BASIC' ? 'Name:password' : 'Token'}><input type="password" autoComplete="off" className={inputCls} value={f.secret} onChange={(e) => setF({ ...f, secret: e.target.value })} placeholder={s.pacs?.secretSet ? 'Saved. Type to replace it.' : ''} /></Field>}</div>
        <Field label="Address of the archive's own viewer (optional; {study} stands for the study)"><input className={inputCls} value={f.viewer} onChange={(e) => setF({ ...f, viewer: e.target.value })} placeholder="https://viewer.example.org/?StudyInstanceUIDs={study}" /></Field>
        <label className="flex min-h-10 items-center gap-2.5 font-medium"><input type="checkbox" className="size-4 accent-brand-700" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />Switched on</label>
        <Problem error={save.error ?? test.error} />{test.isSuccess && <p role="status" className="text-brand-700">The archive answers.</p>}{save.isSuccess && !test.isSuccess && <p role="status" className="text-brand-700">Saved.</p>}
        <div className="flex flex-wrap gap-2"><Button type="submit" disabled={!f.url || save.isPending}>Save</Button>{s.pacs && <Button type="button" variant="ghost" disabled={test.isPending} onClick={() => test.mutate()}>{test.isPending ? 'Asking…' : 'Test the saved connection'}</Button>}</div>
      </form>
    </Card>
  )
}

export default function Setup() {
  const qc = useQueryClient(), ask = useAsk(), { can } = useAuth(), write = can('settings:write')
  const [room, setRoom] = useState<Room | null | undefined>(undefined), [key, setKey] = useState<{ key: string; path: string } | null>(null)
  const st = useQuery({ queryKey: ['scan-settings'], queryFn: () => api<Settings>('/radiology/settings') }), rooms = useQuery({ queryKey: ['scan-rooms'], queryFn: () => api<Room[]>('/radiology/rooms') })
  const done = () => { void qc.invalidateQueries({ queryKey: ['scan-settings'] }); void qc.invalidateQueries({ queryKey: ['scan'] }) }
  const save = useMutation({ mutationFn: patch, onSuccess: done }), makeKey = useMutation({ mutationFn: () => api<{ key: string; path: string }>('/radiology/worklist-key', { method: 'POST', body: '{}' }), onSuccess: (r) => { setKey(r); done() } })
  const [reg, setReg] = useState<{ regNo: string; validUntil: string } | null>(null), [rules, setRules] = useState<{ minutes: string; mb: string } | null>(null)
  if (st.error || rooms.error) return <LoadError error={st.error ?? rooms.error} retry={() => { void st.refetch(); void rooms.refetch() }} what="The settings" />
  if (!st.data || !rooms.data) return <Loading />
  const s = st.data, r = reg ?? s.pcpndt ?? { regNo: '', validUntil: '' }, ru = rules ?? { minutes: String(s.criticalEscalateMinutes), mb: String(s.maxFileMb) }
  return (
    <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
      {!write && <p className="rounded-xl bg-surface px-4 py-3 text-sm text-muted ring-1 ring-line lg:col-span-2">You can set up rooms here. The other settings are changed by an administrator.</p>}
      <div className="space-y-5">
        <Card title={`Rooms and machines, ${s.branch}`}>
          <ul className="divide-y divide-line">{rooms.data.map((x) => <li key={x.id} className="flex items-center gap-3 py-2"><span className="min-w-0 flex-1"><b className="font-semibold">{x.name}</b><span className="ml-2 text-muted">{MODALITIES[x.modality]}{x.aeTitle ? `, ${x.aeTitle}` : ''}{x.active ? '' : ', not in use'}</span></span>{can('radiology:catalogue') && <button type="button" className="rounded-full p-2 text-muted hover:bg-surface hover:text-ink" aria-label={`Change ${x.name}`} onClick={() => setRoom(x)}><Pencil size={15} /></button>}</li>)}{rooms.data.length === 0 && <li className="py-3 text-muted">No rooms yet. Slots can be given once a room exists.</li>}</ul>
          {can('radiology:catalogue') && <Button variant="ghost" onClick={() => setRoom(null)}><Plus size={15} /> Add a room</Button>}
        </Card>
        <Card title="Ultrasound of a pregnancy (PC-PNDT Act)" text={`The registration of ${s.branch}. Without it, and without Form F, such a scan can be neither booked nor done here.`}>
          <form onSubmit={(e) => { e.preventDefault(); save.mutate({ pcpndt: r }, { onSuccess: () => setReg(null) }) }} className="space-y-3"><div className="grid gap-3 sm:grid-cols-2"><Field label="Registration number"><input className={inputCls} disabled={!write} value={r.regNo} onChange={(e) => setReg({ ...r, regNo: e.target.value })} maxLength={60} /></Field><Field label="Valid until"><input type="date" className={inputCls} disabled={!write} value={r.validUntil} onChange={(e) => setReg({ ...r, validUntil: e.target.value })} /></Field></div>{write && <Button type="submit" disabled={!reg || r.regNo.trim().length < 3 || !r.validUntil || save.isPending}>Save the registration</Button>}</form>
          <p className="text-xs text-muted">Before you rely on it, have your lawyer and radiologist compare the form here with the one your Appropriate Authority uses. Sending the monthly report stays the hospital's own step.</p>
        </Card>
        <Card title="Rules">
          <form onSubmit={(e) => { e.preventDefault(); save.mutate({ criticalEscalateMinutes: Number(ru.minutes), maxFileMb: Number(ru.mb) }, { onSuccess: () => setRules(null) }) }} className="space-y-3">
            <Field label="When is a scan billed?"><Select value={s.billAt} disabled={!write} onChange={(billAt) => save.mutate({ billAt })} options={[{ value: 'ORDER', label: 'When it is ordered' }, { value: 'PERFORMED', label: 'When it is done' }]} /></Field>
            <div className="grid gap-3 sm:grid-cols-2"><Field label="Critical finding overdue after (minutes)"><input className={inputCls} disabled={!write} inputMode="numeric" value={ru.minutes} onChange={(e) => setRules({ ...ru, minutes: e.target.value.replace(/\D/g, '') })} /></Field><Field label={`Largest image file (MB, up to ${s.serverMaxMb})`}><input className={inputCls} disabled={!write} inputMode="numeric" value={ru.mb} onChange={(e) => setRules({ ...ru, mb: e.target.value.replace(/\D/g, '') })} /></Field></div>
            {write && rules && <Button type="submit" disabled={save.isPending}>Save the rules</Button>}
          </form>
          <label className="flex min-h-10 items-start gap-2.5 font-medium"><input type="checkbox" className="mt-0.5 size-4 accent-brand-700" disabled={!can('radiology:policy') || !write || save.isPending} checked={s.allowSameVerifier} onChange={(e) => save.mutate({ allowSameVerifier: e.target.checked })} /><span>One person may write a report and verify it<span className="block font-normal text-muted">The report then says so. Only the owner can change this. People who verify here: {s.verifiers.map((v) => v.name ?? 'unnamed').join(', ') || 'nobody yet'}.</span></span></label>
          <Problem error={save.error} />
        </Card>
      </div>
      {write && <div className="space-y-5">
        <Archive s={s} done={done} />
        <Card title="Worklist for the machines" text="A bridge program next to your DICOM server reads the day's booked scans from here, so names need not be typed on the machine. This system does not answer the machines itself: the bridge is set up by whoever runs your DICOM server.">
          {key ? <div className="space-y-3"><CopyBox label="Address" value={`${window.location.origin}/api${key.path}`} /><CopyBox label="Key (shown once)" value={key.key} /><p className="text-muted">The bridge sends the key as “Authorization: Bearer …”. It can add ?date=2026-04-30 and &ae=XR1.</p></div> : <p>{s.worklistKeySet ? 'A key is in use.' : 'No key has been made.'}</p>}
          <Problem error={makeKey.error} /><Button variant="ghost" disabled={makeKey.isPending} onClick={() => { if (!s.worklistKeySet) makeKey.mutate(); else void ask({ title: 'Make a new key?', body: 'The key in use stops working at once.', yes: 'Make a new key', danger: true }).then((v) => { if (v !== null) makeKey.mutate() }) }}>{s.worklistKeySet ? 'Make a new key' : 'Make a key'}</Button>
        </Card>
      </div>}
      {room !== undefined && <RoomForm r={room} onClose={() => setRoom(undefined)} />}
    </div>
  )
}
