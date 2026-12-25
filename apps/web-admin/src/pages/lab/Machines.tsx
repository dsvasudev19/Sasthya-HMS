import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Plus } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import Select from '../../components/Select'
import { Empty, Load, Notice, Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, RowMenu, Table, toast } from '../../components/ui'
import { api } from '../../lib/api'
import { refreshLab, when } from '../../lib/lab'
import type { LabTest } from '../../lib/types'

interface Machine { id: string; name: string; model: string | null; protocol: 'HL7' | 'ASTM'; labelField: string; lastSeenAt: string | null; problem: string | null; problemAt: string | null; unknownCodes: number; branch: { name: string } }
export interface MachineList { machines: Machine[]; exceptions: number; address: string }
interface Code { id: string; code: string; seenName: string | null; seenUnit: string | null; seenAt: string | null; testId: string | null; unit: string | null; factor: number | null; ignored: boolean; test: { name: string; unit: string | null } | null }
interface Lost { id: string; machine: string; machineEnded: boolean; label: string; code: string; codeName: string | null; rawValue: string; rawUnit: string | null; why: string | null; words: string | null; observedAt: string | null; receivedAt: string; orderId: string | null; orderNo: string | null; reason: string | null }
const send = <T,>(method: string, path: string, body: unknown = {}) => api<T>(path, { method, body: JSON.stringify(body) })
const LABEL_AT = [{ value: 'OBR-3', label: 'OBR-3 (most often)' }, { value: 'OBR-2', label: 'OBR-2' }, { value: 'SPM-2', label: 'SPM-2' }, { value: 'SAC-3', label: 'SAC-3' }]

/** Analysers that send their results themselves, and what they sent that belongs nowhere yet. */
export default function Machines({ onOpen }: { onOpen: (orderId: string) => void }) {
  const qc = useQueryClient(), ask = useAsk(), { can, canStart } = useAuth(), manage = can('lab:machines') && canStart('lab_machines')
  const q = useQuery({ queryKey: ['lab-machines'], queryFn: () => api<MachineList>('/lab/machines') })
  const [edit, setEdit] = useState<Machine | true | null>(null), [codes, setCodes] = useState<Machine | null>(null), [key, setKey] = useState<{ name: string; key: string } | null>(null)
  return (
    <div className="space-y-8 text-sm">
      <Notice title="Not tried with a real analyser yet">It was tested with a stand-in only. Before you rely on one, run known samples with your supplier beside you and compare every value with the machine's own print.</Notice>
      <Exceptions onOpen={onOpen} onCodes={(name) => setCodes(q.data?.machines.find((m) => m.name === name) ?? null)} />
      <section>
        <div className="mb-3 flex flex-wrap items-start gap-3"><div className="mr-auto max-w-2xl"><h2 className="font-semibold">Analysers</h2><p className="text-muted">A small gateway on a computer in the laboratory passes their results on. What arrives waits in the entry form until a technician accepts it.</p></div>{manage && <Button variant="ghost" onClick={() => setEdit(true)}><Plus size={16} /> Add an analyser</Button>}</div>
        <Load q={q} what="The analysers">{(d) => (
          <Table label="Analysers" minWidth={720} head={['Analyser', 'Speaks', 'Last heard', 'Codes', { label: '', sr: 'Actions' }]} empty={!d.machines.length && <Empty>No analyser yet. Results can always be typed.{manage && ' Add one to get its key for the gateway.'}</Empty>}>
            {d.machines.map((m) => (
              <tr key={m.id}>
                <td><b className="font-semibold">{m.name}</b><span className="block text-xs text-muted">{[m.model, m.branch.name].filter(Boolean).join(' · ')}</span>{m.problem && <span className="block max-w-md text-xs font-medium text-red-700">{m.problemAt && `${when(m.problemAt)}: `}{m.problem}</span>}</td>
                <td>{m.protocol === 'HL7' ? 'HL7 v2' : 'ASTM'}{m.protocol === 'HL7' && <span className="block text-xs text-muted">label in {m.labelField}</span>}</td>
                <td>{m.lastSeenAt ? when(m.lastSeenAt) : 'Never'}</td>
                <td><Button size="sm" variant="quiet" onClick={() => setCodes(m)} aria-label={`Codes of ${m.name}`}>{m.unknownCodes ? 'Explain codes' : 'See codes'}</Button>{m.unknownCodes > 0 && <Pill className="ml-1 bg-amber-50 text-amber-800">{m.unknownCodes} unknown</Pill>}</td>
                <td className="text-right">{manage && <RowMenu label={`Actions for ${m.name}`} items={[
                  { label: 'Change', onSelect: () => setEdit(m) },
                  { label: 'New key', hint: 'The old one stops at once', onSelect: () => void ask({ title: `New key for ${m.name}?`, body: 'The gateway keeps its messages until it has the new key.', yes: 'Make a new key', run: async () => { const r = await send<{ key: string }>('POST', `/lab/machines/${m.id}/key`); setKey({ name: m.name, key: r.key }) } }) },
                  { label: 'Take it away', danger: true, onSelect: () => void ask({ title: `Take ${m.name} away?`, body: 'Its key stops working. Results that were accepted stay.', yes: 'Take it away', danger: true, run: () => send('DELETE', `/lab/machines/${m.id}`) }).then((r) => { if (r !== null) refreshLab(qc) }) },
                ]} />}</td>
              </tr>
            ))}
          </Table>
        )}</Load>
      </section>
      {edit && <MachineModal m={edit === true ? undefined : edit} onClose={() => setEdit(null)} onKey={(name, k) => setKey({ name, key: k })} />}
      {codes && <Codes m={codes} manage={manage} onClose={() => setCodes(null)} />}
      {key && q.data && <Modal title={`Key for ${key.name}`} onClose={() => setKey(null)} dirty={false}><div className="space-y-4"><p>Copy it into the settings of the gateway now. It is shown once: only a fingerprint of it is kept.</p><p className="break-all rounded-xl bg-surface p-3 font-mono text-xs">{key.key}</p><p className="text-muted">Server in the same settings: <span className="break-all font-mono text-xs">{window.location.origin}/api</span></p><div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => void navigator.clipboard.writeText(key.key).then(() => toast('Copied'))}><Copy size={15} /> Copy the key</Button><Button onClick={() => setKey(null)}>Done</Button></div></div></Modal>}
    </div>
  )
}

function Exceptions({ onOpen, onCodes }: { onOpen: (orderId: string) => void; onCodes: (machine: string) => void }) {
  const qc = useQueryClient(), ask = useAsk(), { can } = useAuth()
  const q = useQuery({ queryKey: ['lab-machines', 'exceptions'], queryFn: () => api<{ more: boolean; results: Lost[] }>('/lab/machine-results'), refetchInterval: 30_000 })
  const again = useMutation({ mutationFn: (r: Lost) => send<{ placed: boolean; orderId: string | null; words: string | null }>('POST', `/lab/machine-results/${r.id}/retry`), onSuccess: (r) => { refreshLab(qc); if (r.placed) toast(r.orderId ? 'It is beside its order now' : 'Kept as a control'); else toast(`Still not placed: ${r.words}`, 'bad') }, onError: (e) => toast(e.message, 'bad') })
  const explain = (r: Lost) => ['CODE', 'UNIT'].includes(r.why ?? '') && !r.machineEnded
  return (
    <section>
      <h2 className="font-semibold">Values that belong nowhere yet</h2>
      <p className="mb-3 max-w-2xl text-muted">A value is matched by the label on the tube only. Put the cause right and try again, or put it aside with a reason. It is never given to a patient by guess.</p>
      <Load q={q} what="These values">{(d) => (<>
        <Table label="Values that belong nowhere yet" minWidth={680} head={['Label', 'Sent', 'Why it waits', { label: '', sr: 'Actions', right: true }]} empty={!d.results.length && <Empty>Everything the analysers sent has its place.</Empty>}>
          {d.results.map((r) => (
            <tr key={r.id}>
              <td><b className="font-semibold">{r.label || 'None'}</b><span className="block text-xs text-muted">{r.machine}, {when(r.observedAt ?? r.receivedAt)}</span></td>
              <td>{r.codeName ?? r.code}: <b className="font-semibold tabular-nums">{r.rawValue} {r.rawUnit}</b>{r.codeName && r.codeName !== r.code && <span className="block text-xs text-muted">Code {r.code}</span>}</td>
              <td className="max-w-xs">{r.words}</td>
              <td className="whitespace-nowrap text-right">
                <span className="inline-flex items-center gap-1">
                  {explain(r) ? <Button size="sm" variant="ghost" onClick={() => onCodes(r.machine)}>{r.why === 'UNIT' ? 'Set the unit' : 'Explain the code'}</Button> : can('lab:write') && <Button size="sm" variant="ghost" disabled={again.isPending} onClick={() => again.mutate(r)}>Try again</Button>}
                  <RowMenu label={`More for ${r.codeName ?? r.code}, label ${r.label || 'none'}`} items={[
                    !!r.orderId && { label: `Open ${r.orderNo}`, onSelect: () => onOpen(r.orderId!) }, explain(r) && can('lab:write') && { label: 'Try again', onSelect: () => again.mutate(r) },
                    can('lab:write') && { label: 'Put it aside', danger: true, hint: 'It becomes nobody’s result', onSelect: () => void ask({ title: 'Put this value aside?', body: `${r.codeName ?? r.code} ${r.rawValue} ${r.rawUnit ?? ''}, label ${r.label || 'none'}. It becomes nobody's result.`, yes: 'Put it aside', input: { label: 'Why?' }, run: (reason) => send('POST', `/lab/machine-results/${r.id}/dismiss`, { reason }) }).then((x) => { if (x !== null) refreshLab(qc) }) },
                  ]} />
                </span>
              </td>
            </tr>
          ))}
        </Table>
        {d.more && <p className="mt-2 text-muted">The newest 200 are shown. Older ones follow when these are dealt with.</p>}
      </>)}</Load>
    </section>
  )
}

function MachineModal({ m, onClose, onKey }: { m?: Machine; onClose: () => void; onKey: (name: string, key: string) => void }) {
  const qc = useQueryClient(), [f, setF] = useState({ name: m?.name ?? '', model: m?.model ?? '', protocol: m?.protocol ?? 'HL7', labelField: m?.labelField ?? 'OBR-3' }), ready = f.name.trim().length >= 2
  const body = { ...f, name: f.name.trim(), model: f.model.trim() || null }
  const save = useMutation({ mutationFn: async () => (m ? (await send('PATCH', `/lab/machines/${m.id}`, body), null) : send<{ key: string }>('POST', '/lab/machines', body)), onSuccess: (r) => { refreshLab(qc); toast(`${body.name} saved`); onClose(); if (r) onKey(body.name, r.key) } })
  return (
    <Modal title={m ? `Change ${m.name}` : 'Add an analyser'} onClose={onClose}>
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        <Field label="Name"><input className={inputCls} autoFocus maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Haematology 1" /></Field>
        <Field label="Maker and model (optional)"><input className={inputCls} maxLength={80} value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} /></Field>
        <Field label="What it speaks" hint="In its manual, under host or LIS connection" group><Select value={f.protocol} onChange={(protocol) => setF({ ...f, protocol })} ariaLabel="What it speaks" options={[{ value: 'HL7', label: 'HL7 version 2' }, { value: 'ASTM', label: 'ASTM (E1381 and E1394, LIS1 and LIS2)' }]} /></Field>
        {f.protocol === 'HL7' && <Field label="Where it writes the label of the tube" hint="Its manual says which field holds the sample ID" group><Select value={f.labelField} onChange={(labelField) => setF({ ...f, labelField })} ariaLabel="Where it writes the label of the tube" options={LABEL_AT} /></Field>}
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      </form>
    </Modal>
  )
}

function Codes({ m, manage, onClose }: { m: Machine; manage: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ['lab-machines', m.id, 'codes'], queryFn: () => api<Code[]>(`/lab/machines/${m.id}/codes`) }), tests = useQuery({ queryKey: ['lab-tests'], queryFn: () => api<LabTest[]>('/lab/tests') })
  const [fresh, setFresh] = useState('')
  const [added, setAdded] = useState<string[]>([])
  const blank = (code: string): Code => ({ id: code, code, seenName: null, seenUnit: null, seenAt: null, testId: null, unit: null, factor: null, ignored: false, test: null })
  return (
    <Modal title={`Codes of ${m.name}`} onClose={onClose} size="lg" dirty={!!fresh || undefined}>
      <div className="space-y-4 text-sm">
        <p className="text-muted">Say which test each code is. Where the machine measures in another unit than the test, enter that unit and the factor from your own calculation: the machine's number times the factor is the result. Nothing is converted without it.</p>
        <Load q={q} what="The codes">{(list) => {
          const all = [...list, ...added.filter((c) => !list.some((x) => x.code === c)).map(blank)].sort((a, b) => Number(!!a.testId || a.ignored) - Number(!!b.testId || b.ignored) || a.code.localeCompare(b.code))
          return all.length ? <ul className="divide-y divide-line rounded-xl ring-1 ring-line">{all.map((c) => <CodeRow key={`${c.code}:${c.testId}:${c.unit}:${c.factor}:${c.ignored}`} c={c} m={m} manage={manage} tests={tests.data ?? []} />)}</ul> : <Empty>No code has arrived yet. Run a sample, or enter codes from the manual.</Empty>
        }}</Load>
        {manage && <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); const c = fresh.trim(); if (c) { setAdded((a) => [...new Set([...a, c])]); setFresh('') } }}><Field label="Add a code from the manual"><input className={`${inputCls} !w-52 font-mono`} maxLength={80} value={fresh} onChange={(e) => setFresh(e.target.value)} /></Field><Button type="submit" variant="ghost" disabled={!fresh.trim()}><Plus size={15} /> Add</Button></form>}
      </div>
    </Modal>
  )
}

function CodeRow({ c, m, manage, tests }: { c: Code; m: Machine; manage: boolean; tests: LabTest[] }) {
  const qc = useQueryClient(), was = c.ignored ? 'NOT_USED' : c.testId ?? '', [to, setTo] = useState(was), [unit, setUnit] = useState(c.unit ?? c.seenUnit ?? ''), [factor, setFactor] = useState(c.factor?.toString() ?? ''), test = tests.find((t) => t.id === to)
  const changed = to !== was || (!!test && (unit !== (c.unit ?? c.seenUnit ?? '') || factor !== (c.factor?.toString() ?? '')))
  const save = useMutation({ mutationFn: () => send<{ placed: number }>('PUT', `/lab/machines/${m.id}/codes`, { code: c.code, testId: test ? to : null, ignored: to === 'NOT_USED', unit: test && unit.trim() ? unit.trim() : null, factor: test && factor ? Number(factor) : null }), onSuccess: (r) => { refreshLab(qc); toast(r.placed ? `Saved. ${r.placed} waiting ${r.placed === 1 ? 'value has' : 'values have'} their place now.` : 'Saved') } })
  const bad = factor !== '' && !(Number(factor) > 0 && unit.trim())
  return (
    <li className="space-y-2 px-3 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-36 flex-1"><b className="font-mono font-semibold">{c.code}</b>{!was && <Pill className="ml-2 bg-amber-50 text-amber-800">Unknown</Pill>}<span className="block text-xs text-muted">{[c.seenName, c.seenAt ? `sent ${c.seenUnit ? `in ${c.seenUnit}` : 'without a unit'}` : 'not sent yet'].filter(Boolean).join(', ')}</span></div>
        {manage ? <Select className="!w-64" value={to} onChange={setTo} ariaLabel={`Test for code ${c.code}`} options={[{ value: '', label: 'Choose the test' }, { value: 'NOT_USED', label: 'Not used here' }, ...tests.map((t) => ({ value: t.id, label: t.name, hint: t.unit ?? undefined }))]} /> : <span>{c.ignored ? 'Not used here' : c.test?.name ?? 'Nobody has said yet'}</span>}
      </div>
      {test && manage && <div className="flex flex-wrap items-end gap-2">
        <Field label="Unit of the machine"><input className={`${inputCls} !w-36`} maxLength={40} value={unit} onChange={(e) => setUnit(e.target.value)} /></Field>
        <Field label={`Factor to ${test.unit ?? 'the test'}`}><input className={`${inputCls} !w-36`} inputMode="decimal" placeholder="Same unit" value={factor} onChange={(e) => setFactor(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
        {Number(factor) > 0 && <p className="pb-2.5 text-xs text-muted">100 {unit} becomes {Number((100 * Number(factor)).toPrecision(6))} {test.unit}</p>}
      </div>}
      {(changed || save.error) && <div className="flex flex-wrap items-center gap-2"><Problem error={save.error} />{bad && <span className="text-xs text-red-600">A factor is more than 0 and needs the unit of the machine.</span>}<Button size="sm" disabled={bad || save.isPending || (to === '' && was === '')} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : `Save ${c.code}`}</Button></div>}
    </li>
  )
}
