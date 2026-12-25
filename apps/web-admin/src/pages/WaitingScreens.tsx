import { CopyBox, Problem } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus, Power } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth'
import { useAsk } from '../components/Ask'
import { Panel } from '../components/charts'
import Choice from '../components/Choice'
import { Empty, Load, Pill } from '../components/States'
import { Button, Field, inputCls, Modal, PageHeader, RowMenu, Table, toast } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, fmtTime } from '../lib/format'

type Language = 'EN' | 'HI' | 'BOTH'
interface Screen { id: string; name: string; branchId: string; doctorIds: string[]; language: Language; createdAt: string; lastSeenAt: string | null }
interface Doc { id: string; name: string; specialty: string | null }
interface All { displays: Screen[]; settings: { showNames: boolean; rooms: Record<string, Record<string, string>> }; doctors: Doc[] }
const LANGUAGE: Record<Language, string> = { EN: 'English', HI: 'Hindi', BOTH: 'English and Hindi' }
const KEY = ['waiting-displays']

function ScreenModal({ screen, doctors, onClose }: { screen?: Screen; doctors: Doc[]; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: screen?.name ?? '', language: screen?.language ?? ('BOTH' as Language), doctorIds: screen?.doctorIds ?? [] }), [tried, setTried] = useState(false), [key, setKey] = useState(''), [code, setCode] = useState(''), [byLink, setByLink] = useState(false)
  const save = useMutation({ mutationFn: () => api<{ key?: string }>(screen ? `/waiting-displays/${screen.id}` : '/waiting-displays', { method: screen ? 'PATCH' : 'POST', body: JSON.stringify({ ...f, name: f.name.trim(), ...(screen || byLink ? {} : { code }) }) }), onSuccess: (r) => { void qc.invalidateQueries({ queryKey: KEY }); if (r.key) setKey(r.key); else { toast(screen ? 'Screen saved' : 'The TV shows the waiting room in a few seconds'); onClose() } } })
  if (key) return (
    <Modal title={`Link for ${f.name}`} size="lg" onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm">Open this link in the web browser of the TV and leave it there. It is shown <b>only now</b>. If it is lost, end the screen and make a new one.</p>
        <CopyBox label="Link" value={`${window.location.origin}/display#${key}`} />
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted"><li>Send the link to the TV, for example with a USB stick, a shared note or the browser’s own sync, and open it.</li><li>Save it as the browser’s start page, so that it comes back after a power cut.</li><li>Press any key on the remote once, to turn the sound on.</li></ol>
        <p className="text-sm text-muted">Whoever has the link sees the tokens, doctors and rooms on this screen, and nothing else.</p>
        <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  )
  const short = f.name.trim().length < 2, letters = code.replace(/[^a-z0-9]/gi, ''), noCode = !screen && !byLink && letters.length !== 6
  return (
    <Modal title={screen ? 'Change the screen' : 'Add a screen'} onClose={onClose}>
      <form noValidate className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); setTried(true); if (!short && !noCode) save.mutate() }}>
        {!screen && !byLink && <Field label="Code on the TV" required error={tried && noCode ? 'Six letters and digits.' : null} hint={<>Open <b className="font-semibold">{window.location.host}/display</b> in the TV’s web browser. It shows a code that works for ten minutes. <button type="button" className="font-semibold text-brand-700 underline underline-offset-2" onClick={() => setByLink(true)}>Use a link instead</button></>}><input className={`${inputCls} font-mono text-lg uppercase tracking-[0.3em]`} value={code} maxLength={7} placeholder="ABC DEF" autoComplete="off" autoFocus onChange={(e) => setCode(e.target.value.toUpperCase())} /></Field>}
        <Field label="Name" required error={tried && short ? 'Give the screen a name.' : null} hint="Shown at the top of the screen."><input className={inputCls} value={f.name} maxLength={60} placeholder="Ground floor" onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus={!!screen} /></Field>
        <Field label="Language, on the screen and spoken" group><Choice label="Language" value={f.language} onChange={(language) => language && setF({ ...f, language })} options={[{ value: 'EN', label: 'English' }, { value: 'HI', label: 'Hindi' }, { value: 'BOTH', label: 'Both' }]} /></Field>
        {doctors.length > 1 && <Field label="Doctors on this screen" group hint={f.doctorIds.length ? 'Patients who are not booked with a particular doctor are shown as well.' : 'None chosen: every doctor of the branch is shown.'}>
          <div className="max-h-56 divide-y divide-line overflow-y-auto rounded-xl ring-1 ring-line">{doctors.map((d) => <label key={d.id} className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 text-sm font-normal hover:bg-surface"><input type="checkbox" className="size-4 accent-brand-700" checked={f.doctorIds.includes(d.id)} onChange={(e) => setF({ ...f, doctorIds: e.target.checked ? [...f.doctorIds, d.id] : f.doctorIds.filter((x) => x !== d.id) })} /><span>{d.name}{d.specialty && <span className="text-muted">, {d.specialty}</span>}</span></label>)}</div></Field>}
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : screen ? 'Save' : byLink ? 'Make the link' : 'Join the screen'}</Button></div>
      </form>
    </Modal>
  )
}

function Rooms({ doctors, rooms, disabled }: { doctors: Doc[]; rooms: Record<string, string>; disabled: boolean }) {
  const qc = useQueryClient(), [f, setF] = useState<Record<string, string>>({})
  const save = useMutation({ mutationFn: () => api('/settings/waiting-room', { method: 'PUT', body: JSON.stringify({ rooms: f }) }), onSuccess: async () => { await qc.invalidateQueries({ queryKey: KEY }); void qc.invalidateQueries({ queryKey: ['overview'] }); setF({}); toast('Rooms saved') } })
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <ul className="space-y-2.5">{doctors.map((d) => <li key={d.id}><label className="flex items-center gap-3 text-sm"><span className="min-w-0 flex-1 truncate font-medium">{d.name}</span><input className={`${inputCls} !w-36`} maxLength={30} placeholder="Room 2" disabled={disabled} value={f[d.id] ?? rooms[d.id] ?? ''} onChange={(e) => setF({ ...f, [d.id]: e.target.value })} /></label></li>)}</ul>
      {doctors.length === 0 && <p className="text-sm text-muted">No doctor is set up yet.</p>}
      <Problem error={save.error} />
      {doctors.length > 0 && <Button type="submit" variant="ghost" size="sm" disabled={disabled || save.isPending || Object.entries(f).every(([k, v]) => v === (rooms[k] ?? ''))}>{save.isPending ? 'Saving…' : 'Save the rooms'}</Button>}
    </form>
  )
}

/** The TVs of the waiting rooms: each has a link of its own that shows tokens and nothing else, and that can be ended from here. */
export default function WaitingScreens() {
  const { me, branchId, branch } = useAuth(), qc = useQueryClient(), ask = useAsk()
  const q = useQuery({ queryKey: [...KEY, branchId], queryFn: () => api<All>('/waiting-displays'), refetchInterval: 30_000 })
  const [open, setOpen] = useState<null | 'new' | Screen>(null)
  const oneBranch = branchId !== 'all'
  const names = async (showNames: boolean) => {
    const r = await ask({ title: showNames ? 'Show names in the waiting room?' : 'Stop showing names?', body: showNames ? 'Everyone in the room will read the first name and the first letter of the surname beside the token, such as “Asha R.”. Tell patients, and leave this off where a visit itself is sensitive. It applies to every screen of the hospital.' : 'The screens go back to token numbers alone.', yes: showNames ? 'Show names' : 'Show tokens only', run: () => api('/settings/waiting-room', { method: 'PUT', body: JSON.stringify({ showNames }) }) })
    if (r !== null) { void qc.invalidateQueries({ queryKey: KEY }); toast('Saved') }
  }
  const end = async (s: Screen) => { if ((await ask({ title: `End the screen “${s.name}”?`, body: 'The TV stops showing tokens within a few seconds, and its link never works again.', yes: 'End the screen', danger: true, run: () => api(`/waiting-displays/${s.id}`, { method: 'DELETE' }) })) !== null) { void qc.invalidateQueries({ queryKey: KEY }); toast('Screen ended') } }
  return (
    <div className="pb-6">
      <PageHeader title="Waiting-room screens" sub="TVs that show and speak the token being called. They need no staff sign-in.">
        <Button onClick={() => setOpen('new')} disabled={!oneBranch}><Plus size={16} /> Add a screen</Button>
      </PageHeader>
      {!oneBranch && <p className="mb-4 rounded-xl bg-surface px-4 py-3 text-sm ring-1 ring-line">Choose one branch at the top to add a screen or change rooms.</p>}
      <Load q={q} what="The screens">{(d) => (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
          <Table label="Waiting-room screens" minWidth={620} head={['Screen', 'Doctors', 'Language', 'Working', { label: '', sr: 'Actions', className: 'w-14' }]} empty={d.displays.length === 0 && <Empty>No screen yet. Any TV or tablet with a web browser will do.</Empty>}>
            {d.displays.map((s) => { const on = !!s.lastSeenAt && Date.now() - new Date(s.lastSeenAt).getTime() < 3 * 60_000; return ( // eslint-disable-line react/purity
              <tr key={s.id}>
                <td><span className="font-medium">{s.name}</span>{(me?.branches.length ?? 0) > 1 && <span className="block text-xs text-muted">{me?.branches.find((b) => b.id === s.branchId)?.name}</span>}</td>
                <td className="text-muted">{s.doctorIds.length ? s.doctorIds.map((x) => d.doctors.find((y) => y.id === x)?.name ?? 'Someone who left').join(', ') : 'Every doctor'}</td>
                <td className="text-muted">{LANGUAGE[s.language]}</td>
                <td>{on ? <Pill className="bg-brand-100 text-brand-800">On now</Pill> : s.lastSeenAt ? <span className="text-muted">Last on {fmtDate(s.lastSeenAt)}, {fmtTime(s.lastSeenAt)}</span> : <Pill className="bg-amber-100 text-amber-800">Not opened yet</Pill>}</td>
                <td className="text-right"><RowMenu label={`Actions for ${s.name}`} items={[{ label: 'Change', icon: <Pencil size={16} />, onSelect: () => setOpen(s) }, { label: 'End the screen', icon: <Power size={16} />, danger: true, onSelect: () => void end(s) }]} /></td>
              </tr>
            ) })}
          </Table>
          <div className="space-y-5">
            <Panel title="Names on the screen">
              <div className="flex items-start gap-3"><div className="flex-1 text-sm"><p className="font-medium">{d.settings.showNames ? 'First name and one letter, such as “Asha R.”' : 'Token numbers only'}</p><p className="mt-1 text-muted">{d.settings.showNames ? 'Names are never spoken aloud.' : 'Nobody in the room can tell who a token belongs to.'}</p></div>
                <Button size="sm" variant="ghost" onClick={() => void names(!d.settings.showNames)}>{d.settings.showNames ? 'Tokens only' : 'Show names'}</Button></div>
            </Panel>
            <Panel title={`Rooms${branch ? ` at ${branch.name}` : ''}`}><p className="-mt-2 mb-3 text-sm text-muted">Shown and spoken with the token, so that people know which door.</p><Rooms key={branchId} doctors={d.doctors} rooms={d.settings.rooms[branchId] ?? {}} disabled={!oneBranch} /></Panel>
          </div>
        </div>
      )}</Load>
      {open && q.data && <ScreenModal screen={open === 'new' ? undefined : open} doctors={q.data.doctors} onClose={() => setOpen(null)} />}
    </div>
  )
}
