import { STERILISING } from '@hms/contracts'
import { useQuery } from '@tanstack/react-query'
import { Plus, Printer, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import { Kpi } from '../../components/charts'
import Select from '../../components/Select'
import { Empty, Load, LoadError, Loading, Notice, Pill, Problem, Tabs } from '../../components/States'
import { Button, Fact, Field, inputCls, Modal, numCls, PageHeader, rowCls, RowMenu, SearchBox, Table, toast, Toolbar } from '../../components/ui'
import { api, printPdf } from '../../lib/api'
import { useDebounced, usePaged } from '../../lib/paged'
import { fmtDate } from '../../lib/format'
import { useOlder } from '../../lib/older'
import { CodeField, DownloadButton, NumberInput, PILL, useSend, when } from './parts'

interface Item { name: string; quantity: number }
interface Set { id: string; setNo: string; name: string; department: string | null; contents: Item[]; shelfLifeDays: number; status: string; active: boolean; sterileUntil: string | null; expired: boolean; cycle: { id: string; cycleNo: string } | null; out: { id: string; toKind: string; toName: string; issuedAt: string } | null }
interface Cycle { id: string; createdAt: string; cycleNo: string; loadNo: string | null; program: string | null; temperatureC: number | null; pressure: string | null; exposureMinutes: number | null; startedAt: string; endedAt: string | null; status: string; chemical: string; biological: string; biologicalLot: string | null; earlyReason: string | null; failReason: string | null; notes: string | null; steriliser: { name: string; method: string }; sets: number; operatorName: string | null }
interface Operation { id: string; procedure: string; scheduledStart: string; theatre?: { name: string }; patient: { fullName: string | null; patientNo: string } }
interface CycleFull extends Cycle { packs: { id: string; status: string; sterileUntil: string; set: { id: string; setNo: string; name: string } }[]; affected: { id: string; setNo: string; setName: string; toName: string; issuedAt: string; returnedAt: string | null; surgery: Operation | null }[]; releasedByName: string | null; releasedAt: string | null; failedByName: string | null; failedAt: string | null }
interface Machine { id: string; name: string; method: keyof typeof STERILISING; active: boolean; asset: { assetNo: string; status: string } | null }
interface Overview { toProcess: number; inCycle: number; issued: number; recalled: number; running: number; awaitingBiological: number; sterile: number; expired: number; expiringSoon: number }

const SET: Record<string, { label: string; tone: keyof typeof PILL }> = { TO_PROCESS: { label: 'To sterilise', tone: 'warn' }, IN_CYCLE: { label: 'In a load', tone: 'info' }, STERILE: { label: 'Sterile', tone: 'good' }, EXPIRED: { label: 'Past its date', tone: 'bad' }, ISSUED: { label: 'Given out', tone: 'plain' }, RECALLED: { label: 'Recalled, do not use', tone: 'bad' } }
const LOAD: Record<string, { label: string; tone: keyof typeof PILL }> = { RUNNING: { label: 'Not released', tone: 'warn' }, RELEASED: { label: 'Released', tone: 'good' }, FAILED: { label: 'Failed, recalled', tone: 'bad' } }
const INDICATOR: Record<string, string> = { PENDING: 'Not read yet', PASS: 'Passed', FAIL: 'Failed', NOT_USED: 'Not used' }
const stateOf = (s: Set) => SET[s.expired ? 'EXPIRED' : s.status]!
const useMachines = () => useQuery({ queryKey: ['cssd', 'sterilisers'], queryFn: () => api<Machine[]>('/cssd/sterilisers') })

function SetForm({ set: s, onClose }: { set?: Set; onClose: () => void }) {
  const [f, setF] = useState({ name: s?.name ?? '', department: s?.department ?? '', days: s ? String(s.shelfLifeDays) : '' })
  const [items, setItems] = useState<{ name: string; quantity: string }[]>(s?.contents.map((c) => ({ name: c.name, quantity: String(c.quantity) })) ?? [{ name: '', quantity: '1' }])
  const save = useSend<Set>('cssd', { said: (r) => (s ? 'Saved' : `Added as ${r.setNo}. Print its label.`), done: onClose })
  const full = items.filter((i) => i.name.trim() && Number(i.quantity) > 0)
  return (
    <Modal title={s ? `${s.name}, ${s.setNo}` : 'New instrument set'} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: s ? `/cssd/sets/${s.id}` : '/cssd/sets', method: s ? 'PATCH' : 'POST', body: { name: f.name, department: f.department, shelfLifeDays: Number(f.days), contents: full.map((i) => ({ name: i.name.trim(), quantity: Number(i.quantity) })) } }) }}>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Name" required><input className={inputCls} autoFocus={!s} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Caesarean set 1" /></Field><Field label="Department"><input className={inputCls} value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} /></Field></div>
        <Field label="Days it stays sterile" required hint="As your infection-control policy says for the way it is wrapped"><NumberInput className="!w-28" value={f.days} onChange={(days) => setF({ ...f, days })} /></Field>
        <fieldset className="space-y-2"><legend className="mb-1.5 text-sm font-medium">What is in it</legend>
          {items.map((i, n) => <div key={n} className="flex gap-2"><NumberInput label={`How many of item ${n + 1}`} className="!w-20" value={i.quantity} onChange={(quantity) => setItems(items.map((x, m) => (m === n ? { ...x, quantity } : x)))} /><input aria-label={`Item ${n + 1}`} className={inputCls} value={i.name} placeholder="Artery forceps, curved" onChange={(e) => setItems(items.map((x, m) => (m === n ? { ...x, name: e.target.value } : x)))} /><button type="button" aria-label={`Remove item ${n + 1}`} disabled={items.length === 1} className="rounded-lg p-2 text-muted outline-none hover:text-red-600 focus-visible:ring-4 focus-visible:ring-brand-200 disabled:opacity-40" onClick={() => setItems(items.filter((_, m) => m !== n))}><Trash2 size={16} /></button></div>)}
          <Button type="button" variant="quiet" size="sm" onClick={() => setItems([...items, { name: '', quantity: '1' }])}><Plus size={14} /> Add an item</Button>
        </fieldset>
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={f.name.trim().length < 2 || !Number(f.days) || full.length === 0 || save.isPending}>{save.isPending ? 'Saving…' : 'Save the set'}</Button>
      </form>
    </Modal>
  )
}

interface SetFull extends Set { issues: { id: string; toName: string; issuedAt: string; issuedByName: string | null; returnedAt: string | null; returnedState: string | null; returnNote: string | null; warning: string | null; surgery: Operation | null }[]; packs: { id: string; status: string; sterileUntil: string; cycle: { id: string; cycleNo: string; startedAt: string; steriliser: { name: string } } }[] }
function SetView({ id, onClose, onLoad }: { id: string; onClose: () => void; onLoad: (id: string) => void }) {
  const q = useQuery({ queryKey: ['cssd', 'set', id], queryFn: () => api<SetFull>(`/cssd/sets/${id}`) })
  return (
    <Modal title={q.data ? `${q.data.name}, ${q.data.setNo}` : 'Instrument set'} onClose={onClose} size="lg"><Load q={q} what="This set">{(s) => (
      <div className="space-y-5 text-sm">
        <dl className="grid gap-3 sm:grid-cols-3"><Fact label="Status"><Pill className={PILL[stateOf(s).tone]}>{stateOf(s).label}</Pill></Fact><Fact label="Sterile until">{fmtDate(s.sterileUntil)}</Fact><Fact label="Load">{s.cycle ? <button className="font-semibold text-brand-700 hover:underline" onClick={() => onLoad(s.cycle!.id)}>{s.cycle.cycleNo}</button> : '-'}</Fact></dl>
        <div><h3 className="mb-1.5 font-semibold">What is in it</h3><p>{s.contents.map((c) => `${c.quantity} × ${c.name}`).join(', ')}</p></div>
        <div><h3 className="mb-2 font-semibold">Where it went</h3>{s.issues.length === 0 ? <p className="text-muted">It has not been given out yet.</p> : <ul className="divide-y divide-line">{s.issues.map((i) => <li key={i.id} className="py-2"><p>{when(i.issuedAt)}: {i.toName}{i.surgery ? `, ${i.surgery.procedure}, ${i.surgery.patient.fullName ? `${i.surgery.patient.fullName} (${i.surgery.patient.patientNo})` : i.surgery.patient.patientNo}` : ''}</p><p className="text-xs text-muted">{i.returnedAt ? `Back ${when(i.returnedAt)}, ${i.returnedState === 'COMPLETE' ? 'complete' : `${i.returnedState?.toLowerCase()}: ${i.returnNote}`}` : 'Still out'}</p>{i.warning && <p className="text-xs text-amber-800">{i.warning}</p>}</li>)}</ul>}</div>
        <div><h3 className="mb-2 font-semibold">Loads</h3>{s.packs.length === 0 ? <p className="text-muted">Not sterilised yet.</p> : <ul className="divide-y divide-line">{s.packs.map((p) => <li key={p.id} className="flex flex-wrap gap-3 py-2"><button className="font-semibold text-brand-700 hover:underline" onClick={() => onLoad(p.cycle.id)}>{p.cycle.cycleNo}</button><span className="mr-auto">{when(p.cycle.startedAt)}, {p.cycle.steriliser.name}</span>{p.status === 'RECALLED' && <Pill className={PILL.bad}>Recalled</Pill>}</li>)}</ul>}</div>
      </div>)}</Load></Modal>
  )
}

function ReturnForm({ issue: i, onClose }: { issue: { id: string; set: string }; onClose: () => void }) {
  const [f, setF] = useState({ state: 'COMPLETE', note: '' })
  const save = useSend('cssd', { said: `${i.set} taken back`, done: onClose })
  return (
    <Modal title={`Take back ${i.set}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: `/cssd/issues/${i.id}/return`, body: f }) }}>
      <Field label="How did it come back?"><Select ariaLabel="How it came back" value={f.state} onChange={(state) => setF({ ...f, state })} options={[{ value: 'COMPLETE', label: 'Complete' }, { value: 'MISSING', label: 'Something is missing' }, { value: 'DAMAGED', label: 'Something is damaged' }]} /></Field>
      {f.state !== 'COMPLETE' && <Field label="What?" required><input className={inputCls} autoFocus value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>}
      <p className="text-sm text-muted">It goes on the list of sets to sterilise.</p><Problem error={save.error} />
      <Button type="submit" className="w-full" disabled={(f.state !== 'COMPLETE' && f.note.trim().length < 3) || save.isPending}>Take it back</Button>
    </form></Modal>
  )
}

function IssueForm({ onClose, code: given = '' }: { onClose: () => void; code?: string }) {
  const [f, setF] = useState({ code: given, toKind: 'THEATRE', toName: '', receivedBy: '' })
  const save = useSend('cssd', { said: 'Given out', done: () => (given ? onClose() : setF({ ...f, code: '' })) })
  return (
    <Modal title="Give out a set" onClose={onClose} dirty={!!f.code && !given}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: '/cssd/issues', body: f }) }}>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="To"><Select ariaLabel="To" value={f.toKind} onChange={(toKind) => setF({ ...f, toKind })} options={[{ value: 'THEATRE', label: 'Theatre' }, { value: 'WARD', label: 'Ward' }, { value: 'OTHER', label: 'Other' }]} /></Field><Field label="Which one" required><input className={inputCls} value={f.toName} placeholder={f.toKind === 'THEATRE' ? 'OT 1' : 'Ward 3'} onChange={(e) => setF({ ...f, toName: e.target.value })} /></Field></div>
      <Field label="Received by"><input className={inputCls} value={f.receivedBy} onChange={(e) => setF({ ...f, receivedBy: e.target.value })} /></Field>
      <CodeField label="Number on the set" required value={f.code} onChange={(code) => setF({ ...f, code })} hint="Scan one set after another: the place stays filled in" />
      <Problem error={save.error} /><Button type="submit" className="w-full" disabled={!f.code.trim() || f.toName.trim().length < 2 || save.isPending}>{save.isPending ? 'Saving…' : 'Give it out'}</Button>
    </form></Modal>
  )
}

function Sets({ onLoad }: { onLoad: (id: string) => void }) {
  const { can, canStart } = useAuth()
  const ask = useAsk()
  const [f, setF] = useState({ q: '', status: '' })
  const [open, setOpen] = useState<null | 'new' | 'issue' | { edit: Set } | { view: string } | { back: { id: string; set: string } } | { give: string }>(null)
  const find = useDebounced(f.q.trim()), params = !!(find || f.status)
  const q = usePaged<Set>(['cssd', 'sets'], '/cssd/sets', { q: find, status: f.status })
  const send = useSend('cssd', { said: 'Saved' }), w = can('cssd:write')
  return (
    <>
      <Toolbar>
        <SearchBox label="Search sets" placeholder="Name, number or department" value={f.q} onChange={(v) => setF({ ...f, q: v })} className="flex-1" />
        <Select className="!w-52" ariaLabel="Status" value={f.status} onChange={(status) => setF({ ...f, status })} options={[{ value: '', label: 'Any status' }, ...Object.entries(SET).map(([value, s]) => ({ value, label: s.label }))]} />
        {w && canStart('cssd') && <><Button variant="ghost" onClick={() => setOpen('new')}><Plus size={16} /> New set</Button><Button variant="ghost" onClick={() => setOpen('issue')}>Give out sets</Button></>}
      </Toolbar>
      <Load q={q} what="The sets">{({ rows }) => (
        <Table label="Instrument sets" minWidth={760} head={['Set', 'Department', 'Status', 'Sterile until', 'Where', { label: '', sr: 'Actions' }]} empty={rows.length === 0 && <Empty action={w && canStart('cssd') && !params ? <Button onClick={() => setOpen('new')}><Plus size={16} /> New set</Button> : undefined}>{params ? 'Nothing matches.' : 'No instrument sets yet. Add each tray or pack once and print its label. It then keeps the same number through every load and operation.'}</Empty>}>
          {rows.map((s) => (
            <tr key={s.id} className={rowCls} onClick={() => setOpen({ view: s.id })}>
              <td><button className="font-semibold text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); setOpen({ view: s.id }) }}>{s.name}</button><p className="text-xs text-muted">{s.setNo} · {s.contents.reduce((n, c) => n + c.quantity, 0)} pieces</p></td>
              <td>{s.department ?? '-'}</td><td><Pill className={PILL[stateOf(s).tone]}>{stateOf(s).label}</Pill></td><td className={s.expired ? 'font-semibold text-red-600' : ''}>{s.status === 'STERILE' || s.status === 'ISSUED' ? fmtDate(s.sterileUntil) : '-'}</td>
              <td>{s.out ? <>{s.out.toName}<p className="text-xs text-muted">since {when(s.out.issuedAt)}</p></> : 'In the store'}</td>
              <td className="text-right" onClick={(e) => e.stopPropagation()}><RowMenu label={`Actions for ${s.name}`} items={[
                { label: 'Print the label', icon: <Printer size={15} />, onSelect: () => void printPdf(`/cssd/sets/${s.id}/label.pdf`).catch((e: Error) => toast(e.message, 'bad')) },
                w && s.status === 'STERILE' && !s.expired && { label: 'Give out', onSelect: () => setOpen({ give: s.setNo }) }, w && !!s.out && { label: 'Take back', onSelect: () => setOpen({ back: { id: s.out!.id, set: s.name } }) }, w && { label: 'Change name or contents', onSelect: () => setOpen({ edit: s }) },
                w && ['TO_PROCESS', 'RECALLED'].includes(s.status) && { label: 'Retire', danger: true, onSelect: () => void ask({ title: `Retire ${s.name}?`, body: 'It no longer appears in the lists. Its history stays.', yes: 'Retire the set', danger: true, run: () => send.mutateAsync({ path: `/cssd/sets/${s.id}`, method: 'PATCH', body: { active: false } }) }) }]} /></td>
            </tr>))}
        </Table>)}</Load>
      {q.pager}
      {open === 'new' && <SetForm onClose={() => setOpen(null)} />}{open === 'issue' && <IssueForm onClose={() => setOpen(null)} />}
      {open && typeof open === 'object' && ('edit' in open ? <SetForm set={open.edit} onClose={() => setOpen(null)} /> : 'view' in open ? <SetView id={open.view} onClose={() => setOpen(null)} onLoad={(id) => { setOpen(null); onLoad(id) }} /> : 'back' in open ? <ReturnForm issue={open.back} onClose={() => setOpen(null)} /> : <IssueForm code={open.give} onClose={() => setOpen(null)} />)}
    </>
  )
}

function StartLoad({ onClose, onStarted }: { onClose: () => void; onStarted: (id: string) => void }) {
  const machines = useMachines(), sets = useQuery({ queryKey: ['cssd', 'sets', ''], queryFn: () => api<Set[]>('/cssd/sets') })
  const [f, setF] = useState({ steriliserId: '', loadNo: '', program: '', temperatureC: '', pressure: '', exposureMinutes: '', biologicalUsed: false, biologicalLot: '', code: '' })
  const [chosen, setChosen] = useState<string[]>([])
  const [miss, setMiss] = useState<string | null>(null)
  const ready = useMemo(() => (sets.data ?? []).filter((s) => ['TO_PROCESS', 'RECALLED'].includes(s.status) || s.expired), [sets.data])
  const start = useSend<{ id: string; cycleNo: string }>('cssd', { said: (r) => `${r.cycleNo} started`, done: (r) => onStarted(r.id) })
  const usable = (machines.data ?? []).filter((m) => m.active)
  const scan = (raw: string) => { const s = sets.data?.find((x) => x.setNo === raw.trim().toUpperCase()); if (!s) setMiss(`No set has the number ${raw}`); else if (!ready.includes(s) && s.status !== 'STERILE') setMiss(`${s.setNo} is ${stateOf(s).label.toLowerCase()}`); else { setMiss(null); setChosen((c) => (c.includes(s.id) ? c : [...c, s.id])); setF((x) => ({ ...x, code: '' })) } }
  const list = [...ready, ...(sets.data ?? []).filter((s) => chosen.includes(s.id) && !ready.includes(s))]
  return (
    <Modal title="Start a load" onClose={onClose} size="lg"><Load q={machines} what="The sterilisers">{() => (
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); start.mutate({ path: '/cssd/cycles', body: { steriliserId: f.steriliserId, setIds: chosen, loadNo: f.loadNo, program: f.program, pressure: f.pressure, temperatureC: f.temperatureC ? Number(f.temperatureC) : null, exposureMinutes: f.exposureMinutes ? Number(f.exposureMinutes) : null, biologicalUsed: f.biologicalUsed, biologicalLot: f.biologicalLot } }) }}>
        {usable.length === 0 && <Notice title="Add a steriliser first"><p>Under Sterilisers, name each machine once.</p></Notice>}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Steriliser" required className="sm:col-span-2"><Select ariaLabel="Steriliser" value={f.steriliserId} onChange={(steriliserId) => setF({ ...f, steriliserId })} placeholder="Choose" options={usable.map((m) => ({ value: m.id, label: m.name, hint: m.asset?.status === 'DOWN' ? 'Out of order' : STERILISING[m.method] }))} /></Field>
          <Field label="Load number on the machine"><input className={inputCls} value={f.loadNo} onChange={(e) => setF({ ...f, loadNo: e.target.value })} /></Field>
          <Field label="Programme"><input className={inputCls} value={f.program} onChange={(e) => setF({ ...f, program: e.target.value })} /></Field><Field label="Temperature (°C)"><NumberInput decimals={1} value={f.temperatureC} onChange={(temperatureC) => setF({ ...f, temperatureC })} /></Field><Field label="Minutes"><NumberInput value={f.exposureMinutes} onChange={(exposureMinutes) => setF({ ...f, exposureMinutes })} /></Field>
          <Field label="Pressure, with its unit"><input className={inputCls} value={f.pressure} onChange={(e) => setF({ ...f, pressure: e.target.value })} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-4" checked={f.biologicalUsed} onChange={(e) => setF({ ...f, biologicalUsed: e.target.checked })} /> A biological indicator is in this load</label>
        {f.biologicalUsed && <Field label="Lot of the biological indicator" className="sm:w-1/2"><input className={inputCls} value={f.biologicalLot} onChange={(e) => setF({ ...f, biologicalLot: e.target.value })} /></Field>}
        <CodeField label="Add sets by scanning" value={f.code} onChange={(code) => setF({ ...f, code })} onCode={scan} error={miss} hint="Or tick them below" />
        <Field label={`Sets in the load (${chosen.length})`} group>
          {sets.isLoading ? <Loading /> : sets.error ? <LoadError error={sets.error} retry={() => void sets.refetch()} what="The sets" /> : list.length === 0 ? <p className="text-sm font-normal text-muted">Nothing is waiting to be sterilised.</p> : <ul className="max-h-64 space-y-1 overflow-y-auto rounded-xl p-2 ring-1 ring-line">{list.map((s) => <li key={s.id}><label className="flex items-center gap-3 rounded-lg px-2 py-2 font-normal hover:bg-surface"><input type="checkbox" className="size-4" checked={chosen.includes(s.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, s.id] : chosen.filter((x) => x !== s.id))} /><span className="mr-auto">{s.name} <span className="text-xs text-muted">{s.setNo}</span></span><Pill className={PILL[stateOf(s).tone]}>{stateOf(s).label}</Pill></label></li>)}</ul>}
        </Field>
        <Problem error={start.error} />
        <Button type="submit" className="w-full" disabled={!f.steriliserId || chosen.length === 0 || start.isPending}>{start.isPending ? 'Starting…' : `Start the load with ${chosen.length} set${chosen.length === 1 ? '' : 's'}`}</Button>
      </form>)}</Load></Modal>
  )
}

function LoadBody({ c }: { c: CycleFull }) {
  const { can } = useAuth()
  const ask = useAsk()
  const send = useSend('cssd', { said: 'Saved' }), base = `/cssd/cycles/${c.id}`, w = can('cssd:write')
  const read = (which: 'chemical' | 'biological', result: 'PASS' | 'FAIL') => (result === 'PASS' ? send.mutate({ path: `${base}/results`, body: { [which]: 'PASS' } })
    : void ask({ title: `The ${which} indicator failed?`, body: 'Every set of this load is recalled at once: what is in the store is blocked, and the operations where a set was used are listed. This cannot be undone.', yes: 'It failed, recall the load', danger: true, run: () => send.mutateAsync({ path: `${base}/results`, body: { [which]: 'FAIL' } }) }))
  const release = () => (c.biological === 'PENDING' ? void ask({ title: 'Release before the biological result?', body: 'Wait for the result if you can. If the load is released now and the indicator fails later, it is recalled.', yes: 'Release it now', danger: true, input: { label: 'Why is it needed now?', long: true, max: 300 }, run: (earlyReason) => send.mutateAsync({ path: `${base}/release`, body: { earlyReason } }) }) : send.mutate({ path: `${base}/release`, body: {} }))
  const indicator = (which: 'chemical' | 'biological', value: string) => (
    <div className="flex flex-wrap items-center gap-2 rounded-xl p-3 ring-1 ring-line"><div className="w-full"><p className="font-medium">{which === 'chemical' ? 'Chemical indicator' : 'Biological indicator'}</p><p className={value === 'FAIL' ? 'font-semibold text-red-600' : value === 'PASS' ? 'text-emerald-700' : 'text-muted'}>{INDICATOR[value]}{which === 'biological' && c.biologicalLot ? `, lot ${c.biologicalLot}` : ''}</p></div>{w && value === 'PENDING' && c.status !== 'FAILED' && <><Button size="sm" variant="ghost" disabled={send.isPending} onClick={() => read(which, 'PASS')}>Passed</Button><Button size="sm" variant="quiet" className="!text-red-600" disabled={send.isPending} onClick={() => read(which, 'FAIL')}>Failed</Button></>}</div>)
  const operations = c.affected.filter((a) => a.surgery), elsewhere = c.affected.filter((a) => !a.surgery)
  return (
    <div className="space-y-5 text-sm">
      {c.status === 'FAILED' && <Notice tone="red" title={`Recalled: ${c.failReason}`}><p>{c.failedByName}, {when(c.failedAt)}. {c.affected.length === 0 ? 'No set of this load was given out.' : `${c.affected.length} set${c.affected.length === 1 ? ' was' : 's were'} given out, listed below.`}</p></Notice>}
      <dl className="grid gap-3 sm:grid-cols-3"><Fact label="Status"><Pill className={PILL[LOAD[c.status]!.tone]}>{LOAD[c.status]!.label}</Pill></Fact><Fact label="Steriliser">{c.steriliser.name}{c.loadNo ? `, load ${c.loadNo}` : ''}</Fact><Fact label="Started">{when(c.startedAt)}{c.operatorName ? `, ${c.operatorName}` : ''}</Fact><Fact label="Readings">{[c.program, c.temperatureC !== null && `${c.temperatureC} °C`, c.pressure, c.exposureMinutes && `${c.exposureMinutes} min`].filter(Boolean).join(', ') || 'Not entered'}</Fact><Fact label="Released">{c.releasedAt ? `${when(c.releasedAt)}, ${c.releasedByName}` : '-'}</Fact>{c.earlyReason && <Fact label="Released early because">{c.earlyReason}</Fact>}</dl>
      <div className="grid gap-2 sm:grid-cols-2">{indicator('chemical', c.chemical)}{c.biological !== 'NOT_USED' ? indicator('biological', c.biological) : <div className="rounded-xl p-3 text-muted ring-1 ring-line">No biological indicator in this load</div>}</div>
      <Problem error={send.error} />
      {w && c.status !== 'FAILED' && <div className="flex flex-wrap items-center gap-2">{c.status === 'RUNNING' && <Button disabled={c.chemical !== 'PASS' || send.isPending} onClick={release}>Release the load</Button>}{c.status === 'RUNNING' && c.chemical !== 'PASS' && <span className="text-muted">Read the chemical indicator first.</span>}<Button variant="quiet" className="!text-red-600" onClick={() => void ask({ title: `Recall ${c.cycleNo}?`, body: 'Every set of this load is blocked, and the operations where one was used are listed. This cannot be undone.', yes: 'Recall the load', danger: true, input: { label: 'What went wrong?' }, run: (reason) => send.mutateAsync({ path: `${base}/recall`, body: { reason } }) })}>Recall this load</Button></div>}
      {(operations.length > 0 || c.status === 'FAILED') && <div><h3 className="mb-2 font-semibold">Operations where a set of this load was used</h3><Table label="Operations" dense minWidth={560} head={['Date', 'Patient', 'Operation', 'Set']} empty={operations.length === 0 && <Empty>None.</Empty>}>{operations.map((a) => <tr key={a.id}><td className="whitespace-nowrap">{fmtDate(a.surgery!.scheduledStart)}</td><td>{a.surgery!.patient.fullName ?? 'Patient'}<p className="text-xs text-muted">{a.surgery!.patient.patientNo}</p></td><td>{a.surgery!.procedure}<p className="text-xs text-muted">{a.surgery!.theatre?.name}</p></td><td>{a.setName} <span className="text-xs text-muted">{a.setNo}</span></td></tr>)}</Table></div>}
      {elsewhere.length > 0 && <div><h3 className="mb-2 font-semibold">Given out, no operation noted</h3><ul className="divide-y divide-line">{elsewhere.map((a) => <li key={a.id} className="flex flex-wrap gap-3 py-2"><span className="mr-auto">{a.setName} ({a.setNo}) to {a.toName}, {when(a.issuedAt)}</span>{a.returnedAt ? <span className="text-muted">Back</span> : <Pill className={c.status === 'FAILED' ? PILL.bad : PILL.plain}>Still out</Pill>}</li>)}</ul></div>}
      <div><h3 className="mb-2 font-semibold">Sets in the load ({c.packs.length})</h3><p>{c.packs.map((p) => `${p.set.name} (${p.set.setNo})`).join(', ')}</p></div>
    </div>
  )
}
function LoadModal({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['cssd', 'cycle', id], queryFn: () => api<CycleFull>(`/cssd/cycles/${id}`) })
  return <Modal title={q.data ? `Load ${q.data.cycleNo}` : 'Load'} onClose={onClose} size="lg"><Load q={q} what="This load">{(c) => <LoadBody c={c} />}</Load></Modal>
}

function Loads({ onLoad }: { onLoad: (id: string) => void }) {
  const q = useOlder<Cycle>(['cssd', 'cycles'], '/cssd/cycles', 100)
  const d = (n: number) => new Date(Date.now() + 19_800_000 - n * 86_400_000).toISOString().slice(0, 10)
  return (
    <>
      <Toolbar><p className="mr-auto text-sm text-muted">Nothing in a load can be given out until its indicator is read and someone releases it.</p><DownloadButton path={`/cssd/cycles.csv?from=${d(89)}&to=${d(0)}`} name="sterilising-loads.csv">Last 90 days</DownloadButton></Toolbar>
      {q.isLoading ? <Loading /> : q.error ? <LoadError error={q.error} retry={() => void q.refetch()} what="The loads" /> : (
        <Table label="Loads" minWidth={760} head={['Load', 'Steriliser', 'Started', { label: 'Sets', right: true }, 'Chemical', 'Biological', 'Status']} empty={!q.data?.length && <Empty>No loads yet. Start one when the steriliser is loaded.</Empty>}>
          {q.data?.map((c) => <tr key={c.id} className={rowCls} onClick={() => onLoad(c.id)}><td><button className="font-semibold text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); onLoad(c.id) }}>{c.cycleNo}</button></td><td>{c.steriliser.name}{c.loadNo && <p className="text-xs text-muted">Load {c.loadNo}</p>}</td><td className="whitespace-nowrap">{when(c.startedAt)}<p className="text-xs text-muted">{c.operatorName}</p></td><td className={numCls}>{c.sets}</td><td>{INDICATOR[c.chemical]}</td><td>{c.biological === 'PENDING' && c.status === 'RELEASED' ? <Pill className={PILL.warn}>Released early, not read</Pill> : INDICATOR[c.biological]}</td><td><Pill className={PILL[LOAD[c.status]!.tone]}>{LOAD[c.status]!.label}</Pill></td></tr>)}
        </Table>)}
      {q.older}
    </>
  )
}

function Out() {
  const { can } = useAuth()
  const [back, setBack] = useState<{ id: string; set: string } | null>(null)
  const q = useQuery({ queryKey: ['cssd', 'issues', 'out'], queryFn: () => api<{ id: string; toName: string; issuedAt: string; receivedBy: string | null; issuedByName: string | null; set: { setNo: string; name: string }; pack: { status: string }; surgery: { procedure: string } | null }[]>('/cssd/issues?show=out') })
  return (
    <><Load q={q} what="The sets that are out">{(rows) => <Table label="Sets that are out" minWidth={680} head={['Set', 'Where', 'Since', 'Operation', { label: '', sr: 'Action' }]} empty={rows.length === 0 && <Empty>Every set is in the store.</Empty>}>{rows.map((i) => <tr key={i.id}><td><p className="font-semibold">{i.set.name}</p><p className="text-xs text-muted">{i.set.setNo}</p>{i.pack.status === 'RECALLED' && <Pill className={PILL.bad}>Recalled, bring it back</Pill>}</td><td>{i.toName}{i.receivedBy && <p className="text-xs text-muted">{i.receivedBy}</p>}</td><td className="whitespace-nowrap">{when(i.issuedAt)}<p className="text-xs text-muted">{i.issuedByName}</p></td><td>{i.surgery?.procedure ?? <span className="text-muted">Not noted</span>}</td><td className="text-right">{can('cssd:write') && <Button size="sm" variant="ghost" onClick={() => setBack({ id: i.id, set: i.set.name })}>Take back</Button>}</td></tr>)}</Table>}</Load>
      {back && <ReturnForm issue={back} onClose={() => setBack(null)} />}</>
  )
}

interface Traced { id: string; kind: string; name: string; maker: string | null; lotNo: string | null; serialNo: string | null; quantity: number; site: string | null; patient: { id: string; fullName: string; patientNo: string; phone: string | null }; surgery: { procedure: string; scheduledStart: string }; surgeon: string | null }
function Trace() {
  const [text, setText] = useState(''), [asked, setAsked] = useState('')
  const q = useQuery({ queryKey: ['cssd', 'trace', asked], queryFn: () => api<Traced[]>(`/cssd/trace?q=${encodeURIComponent(asked)}`), enabled: asked.length >= 3 })
  return (
    <div className="space-y-4">
      <form className="flex max-w-2xl flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setAsked(text.trim()) }}><div className="min-w-64 flex-1"><CodeField label="Lot, serial number or UDI" value={text} onChange={setText} onCode={(c) => setAsked(c.trim())} hint="Finds every patient who received it" /></div><Button type="submit" className="mb-5" disabled={text.trim().length < 3}>Find patients</Button></form>
      {asked && <Load q={q} what="The search">{(rows) => <><div className="flex flex-wrap items-center gap-3"><p role="status" className="mr-auto font-semibold">{rows.length === 0 ? `Nothing recorded with “${asked}”` : `${new Set(rows.map((r) => r.patient.id)).size} patient${new Set(rows.map((r) => r.patient.id)).size === 1 ? '' : 's'}`}</p>{rows.length > 0 && <DownloadButton path={`/cssd/trace.csv?q=${encodeURIComponent(asked)}`} name="implant-trace.csv">Spreadsheet</DownloadButton>}</div>{rows.length > 0 && <Table label="Patients who received it" minWidth={760} head={['Patient', 'Phone', 'Item', 'Lot or serial', 'Operation']}>{rows.map((r) => <tr key={r.id}><td><a className="font-semibold text-brand-700 hover:underline" href={`/patients/${r.patient.id}`}>{r.patient.fullName}</a><p className="text-xs text-muted">{r.patient.patientNo}</p></td><td>{r.patient.phone ?? '-'}</td><td>{r.quantity > 1 ? `${r.quantity} × ` : ''}{r.name}<p className="text-xs text-muted">{[r.kind === 'IMPLANT' ? 'Implant' : 'Consumable', r.site, r.maker].filter(Boolean).join(' · ')}</p></td><td>{[r.lotNo, r.serialNo].filter(Boolean).join(' / ')}</td><td>{r.surgery.procedure}<p className="text-xs text-muted">{fmtDate(r.surgery.scheduledStart)}{r.surgeon ? `, ${r.surgeon}` : ''}</p></td></tr>)}</Table>}</>}</Load>}
    </div>
  )
}

function Machines() {
  const { can, canStart, hasFeature } = useAuth()
  const [f, setF] = useState({ name: '', method: 'STEAM' as keyof typeof STERILISING, assetId: '' })
  const [adding, setAdding] = useState(false)
  const q = useMachines(), register = can('equipment:read') && hasFeature('equipment')
  const assets = useQuery({ queryKey: ['equipment', 'assets', 'sterilisers'], queryFn: () => api<{ id: string; name: string; assetNo: string }[]>('/equipment/assets?category=STERILISER'), enabled: register && adding })
  const send = useSend('cssd', { said: 'Saved', done: () => { setAdding(false); setF({ name: '', method: 'STEAM', assetId: '' }) } })
  return (
    <><Toolbar><p className="mr-auto text-sm text-muted">A machine linked to the equipment register cannot be loaded while it is out of order.</p>{can('cssd:write') && canStart('cssd') && <Button variant="ghost" onClick={() => setAdding(true)}><Plus size={16} /> Add a steriliser</Button>}</Toolbar>
      <Load q={q} what="The sterilisers">{(rows) => <Table label="Sterilisers" minWidth={520} head={['Name', 'Method', 'Equipment', { label: '', sr: 'Actions' }]} empty={rows.length === 0 && <Empty>No sterilisers yet. Name each machine once.</Empty>}>{rows.map((m) => <tr key={m.id} className={m.active ? '' : 'text-muted'}><td className="font-semibold">{m.name}{!m.active && ' (not in use)'}</td><td>{STERILISING[m.method]}</td><td>{m.asset ? <>{m.asset.assetNo} {m.asset.status === 'DOWN' && <Pill className={PILL.bad}>Out of order</Pill>}</> : '-'}</td><td className="text-right">{can('cssd:write') && <Button size="sm" variant="quiet" disabled={send.isPending} onClick={() => send.mutate({ path: `/cssd/sterilisers/${m.id}`, method: 'PATCH', body: { active: !m.active } })}>{m.active ? 'Stop using it' : 'Use it again'}</Button>}</td></tr>)}</Table>}</Load>
      {adding && <Modal title="Add a steriliser" onClose={() => setAdding(false)}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate({ path: '/cssd/sterilisers', body: { name: f.name, method: f.method, assetId: f.assetId || null } }) }}><Field label="Name" required><input className={inputCls} autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Autoclave 1" /></Field><Field label="Method"><Select ariaLabel="Method" value={f.method} onChange={(method) => setF({ ...f, method })} options={Object.entries(STERILISING).map(([value, label]) => ({ value: value as keyof typeof STERILISING, label }))} /></Field>{register && <Field label="In the equipment register"><Select ariaLabel="Equipment" value={f.assetId} onChange={(assetId) => setF({ ...f, assetId })} options={[{ value: '', label: 'Not linked' }, ...(assets.data ?? []).map((a) => ({ value: a.id, label: a.name, hint: a.assetNo }))]} /></Field>}<Problem error={send.error} /><Button type="submit" className="w-full" disabled={f.name.trim().length < 2 || send.isPending}>Add</Button></form></Modal>}
    </>
  )
}

type Tab = 'loads' | 'sets' | 'out' | 'trace' | 'machines'
export default function Cssd() {
  const { can, canStart } = useAuth()
  const [params, setParams] = useSearchParams()
  const [load, setLoad] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const reads = can('cssd:read')
  const o = useQuery({ queryKey: ['cssd', 'overview'], queryFn: () => api<Overview>('/cssd/overview'), enabled: reads, refetchInterval: 60_000 })
  const tabs = [...(reads ? [{ key: 'loads' as Tab, label: 'Loads', count: o.data ? o.data.running + o.data.awaitingBiological : 0, alert: true }, { key: 'sets' as Tab, label: 'Sets' }, { key: 'out' as Tab, label: 'Given out', count: o.data?.issued }] : []), ...(can('patients:read') ? [{ key: 'trace' as Tab, label: 'Trace an implant' }] : []), ...(reads ? [{ key: 'machines' as Tab, label: 'Sterilisers' }] : [])]
  const tab = tabs.find((t) => t.key === params.get('tab'))?.key ?? tabs[0]?.key
  return (
    <div className="pb-6">
      <PageHeader title="Sterile supply" sub={reads ? 'Instrument sets, sterilising loads, and which operation each set was opened for.' : 'Find the patients who received an implant or a lot.'}>{can('cssd:write') && canStart('cssd') && <Button onClick={() => setStarting(true)}><Plus size={16} /> Start a load</Button>}</PageHeader>
      {o.data && <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4"><Kpi label="To sterilise" value={o.data.toProcess} /><Kpi label="Sterile, ready to use" value={o.data.sterile} sub={o.data.expiringSoon ? `${o.data.expiringSoon} end within 3 days` : undefined} /><Kpi label="Past the date" value={o.data.expired} tone={o.data.expired ? 'warn' : 'plain'} /><Kpi label="Recalled" value={o.data.recalled} tone={o.data.recalled ? 'alert' : 'plain'} /></div>}
      {tab && <><Tabs value={tab} onChange={(t) => setParams({ tab: t })} tabs={tabs} /><div className="pt-4">{tab === 'loads' ? <Loads onLoad={setLoad} /> : tab === 'sets' ? <Sets onLoad={setLoad} /> : tab === 'out' ? <Out /> : tab === 'trace' ? <Trace /> : <Machines />}</div></>}
      {starting && <StartLoad onClose={() => setStarting(false)} onStarted={(id) => { setStarting(false); setLoad(id) }} />}
      {load && <LoadModal id={load} onClose={() => setLoad(null)} />}
    </div>
  )
}
