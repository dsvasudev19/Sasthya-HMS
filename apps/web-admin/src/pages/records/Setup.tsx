import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AUTO_CHECKS, CODE_SYSTEMS, type AutoCheck, type ChecklistItem, type CodeSystem } from '@hms/contracts'
import { ArrowDown, ArrowUp, Plus, Trash2, Upload } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { LoadError, Loading, Problem } from '../../components/States'
import { Button, Field, inputCls } from '../../components/ui'
import { api, uploadFile } from '../../lib/api'
import { fmtDate } from '../../lib/format'

interface Settings { checklist: ChecklistItem[]; retentionYears: number | null; deficiencyDays: number; printCodes: boolean }
interface CodeSet { id: string; system: CodeSystem; version: string; source: string; fileName: string | null; codeCount: number; active: boolean; importedAt: string }
const WHEN = { ALWAYS: 'Every file', SURGERY: 'After an operation', DEATH: 'After a death', MLC: 'Medico-legal' } as const

function Rules({ s }: { s: Settings }) {
  const qc = useQueryClient(), edit = useAuth().can('records:manage')
  const [list, setList] = useState(s.checklist), [years, setYears] = useState(String(s.retentionYears ?? '')), [days, setDays] = useState(String(s.deficiencyDays)), [codes, setCodes] = useState(s.printCodes)
  const put = (i: number, p: Partial<ChecklistItem>) => setList(list.map((x, j) => (j === i ? { ...x, ...p } : x))), swap = (i: number, k: number) => setList(list.map((x, j) => (j === i ? list[k]! : j === k ? list[i]! : x)))
  const save = useMutation({ mutationFn: () => api<Settings>('/records/settings', { method: 'PATCH', body: JSON.stringify({ checklist: list, retentionYears: years ? Number(years) : null, deficiencyDays: Number(days), printCodes: codes }) }), onSuccess: () => qc.invalidateQueries({ queryKey: ['records'] }) })
  const icon = 'rounded-full p-1.5 text-muted hover:bg-surface hover:text-ink disabled:opacity-30'
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-4 rounded-2xl p-5 text-sm ring-1 ring-line"><div><h2 className="font-semibold">Checklist of a complete case file</h2><p className="mt-0.5 text-muted">A starting point, not a rule from any authority. Change it to what your accreditation body and lawyer ask for.</p></div>
      <ul className="space-y-2">{list.map((x, i) => <li key={x.key} className="flex flex-wrap items-center gap-2 rounded-xl bg-surface p-2.5"><input aria-label={`Line ${i + 1}`} disabled={!edit} className={`${inputCls} !w-auto min-w-52 flex-1`} value={x.label} onChange={(e) => put(i, { label: e.target.value })} maxLength={120} /><div className="w-48"><Select ariaLabel="When it is needed" disabled={!edit} value={x.when} onChange={(when) => put(i, { when })} options={Object.entries(WHEN).map(([value, label]) => ({ value: value as ChecklistItem['when'], label }))} /></div><div className="w-full lg:w-80"><Select ariaLabel="How it is ticked" disabled={!edit} value={x.auto ?? 'HAND'} onChange={(v) => put(i, { auto: v === 'HAND' ? null : (v as AutoCheck) })} options={[{ value: 'HAND', label: 'Ticked by hand' }, ...Object.entries(AUTO_CHECKS).map(([value, label]) => ({ value, label: `By itself: ${label.toLowerCase()}` }))]} /></div>{edit && <span className="flex"><button type="button" className={icon} disabled={!i} aria-label={`Move ${x.label} up`} onClick={() => swap(i, i - 1)}><ArrowUp size={15} /></button><button type="button" className={icon} disabled={i === list.length - 1} aria-label={`Move ${x.label} down`} onClick={() => swap(i, i + 1)}><ArrowDown size={15} /></button><button type="button" className={icon} disabled={list.length === 1} aria-label={`Remove ${x.label}`} onClick={() => setList(list.filter((_, j) => j !== i))}><Trash2 size={15} /></button></span>}</li>)}</ul>
      {edit && <button type="button" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700" onClick={() => setList([...list, { key: `item_${Date.now().toString(36)}`, label: '', auto: null, when: 'ALWAYS' }])}><Plus size={13} /> Add a line</button>}
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Keep finished files for (years after discharge)"><input className={inputCls} disabled={!edit} inputMode="numeric" value={years} onChange={(e) => setYears(e.target.value.replace(/\D/g, ''))} placeholder="Not decided" /></Field><Field label="Days a doctor has to complete a file"><input className={inputCls} disabled={!edit} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} /></Field></div>
      <p className="text-xs text-muted">The medical council's rules ask for inpatient records to be kept for 3 years from the start of treatment. Many hospitals keep them longer, and medico-legal files until the case is over: decide with your lawyer. Nothing is ever deleted by this setting; it only lists the files that are past the period.</p>
      <label className="flex min-h-10 items-center gap-2.5 font-medium"><input type="checkbox" className="size-4 accent-brand-700" disabled={!edit} checked={codes} onChange={(e) => setCodes(e.target.checked)} />Print the diagnosis codes on prescriptions, under the doctor's own words</label>
      <Problem error={save.error} />{edit && <div className="flex items-center gap-3"><Button type="submit" disabled={save.isPending || list.some((x) => x.label.trim().length < 3) || !Number(days)}>Save</Button>{save.isSuccess && !save.isPending && <span role="status" className="text-brand-700">Saved.</span>}</div>}
    </form>
  )
}

function Codes() {
  const qc = useQueryClient(), edit = useAuth().can('records:code')
  const { data, error, refetch } = useQuery({ queryKey: ['code-sets'], queryFn: () => api<{ sets: CodeSet[] }>('/codes/sets') })
  const [f, setF] = useState({ system: 'ICD10CM' as CodeSystem, version: '', source: '', licensed: false }), [file, setFile] = useState<File | null>(null)
  const load = useMutation({ mutationFn: () => { const d = new FormData(); d.append('system', f.system); d.append('version', f.version); d.append('source', f.source); d.append('licensed', String(f.licensed)); d.append('file', file!); return uploadFile<{ codes: number; headings: number }>('/codes/sets', d) }, onSuccess: () => { setFile(null); for (const k of ['code-sets', 'codes', 'codes-mine']) void qc.invalidateQueries({ queryKey: [k] }) } })
  return (
    <section className="space-y-4 rounded-2xl p-5 text-sm ring-1 ring-line"><div><h2 className="font-semibold">Lists of diagnosis codes</h2><p className="mt-0.5 text-muted">Until a full list is loaded, a short list of common ICD-10-CM codes is offered. ICD-10-CM is the edition of the United States; its files can be downloaded from the CMS website. WHO's own ICD-10 and ICD-11 and SNOMED CT come under their owners' terms: check those before you load one.</p></div>
      {error ? <LoadError error={error} retry={() => void refetch()} what="The code lists" /> : !data ? <Loading /> : data.sets.length === 0 ? <p className="rounded-xl bg-surface p-3 text-muted">Only the short list is in use.</p> : <ul className="divide-y divide-line">{data.sets.map((s) => <li key={s.id} className="py-2.5"><b className="font-semibold">{CODE_SYSTEMS[s.system]} {s.version}</b> <span className={s.active ? 'text-brand-700' : 'text-muted'}>{s.active ? 'in use' : 'replaced'}</span><p className="text-xs text-muted">{s.codeCount.toLocaleString('en-IN')} codes, loaded {fmtDate(s.importedAt)} from {s.source}{s.fileName ? ` (${s.fileName})` : ''}</p></li>)}</ul>}
      {edit && <form onSubmit={(e) => { e.preventDefault(); load.mutate() }} className="space-y-3 border-t border-line pt-4"><p className="font-semibold">Load a list</p><div className="grid gap-3 sm:grid-cols-2"><Field label="System"><Select value={f.system} onChange={(system) => setF({ ...f, system })} options={Object.entries(CODE_SYSTEMS).map(([value, label]) => ({ value: value as CodeSystem, label }))} /></Field><Field label="Version"><input className={inputCls} value={f.version} onChange={(e) => setF({ ...f, version: e.target.value })} maxLength={60} placeholder="2027" /></Field></div><Field label="Where the file comes from"><input className={inputCls} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} maxLength={200} placeholder="CMS website, downloaded 2 Jan" /></Field>
        <Field label="File: the ICD-10-CM text file, or a CSV with the columns code, title, synonyms and heading"><input type="file" accept=".txt,.csv,text/plain,text/csv" className="block w-full text-sm file:mr-3 file:rounded-xl file:border-0 file:bg-surface file:px-4 file:py-2.5 file:text-sm file:font-semibold" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <label className="flex min-h-10 items-start gap-2.5 font-medium"><input type="checkbox" className="mt-0.5 size-4 accent-brand-700" checked={f.licensed} onChange={(e) => setF({ ...f, licensed: e.target.checked })} />This hospital may use this list</label><Problem error={load.error} />{load.data && <p role="status" className="text-brand-700">{load.data.codes.toLocaleString('en-IN')} codes loaded.</p>}<Button type="submit" disabled={!file || !f.licensed || f.version.trim().length < 2 || f.source.trim().length < 3 || load.isPending}><Upload size={15} /> {load.isPending ? 'Loading. A full list takes up to a minute.' : 'Load the list'}</Button><p className="text-xs text-muted">The list in use for the same system is replaced. Diagnoses already recorded keep the version they were coded with.</p></form>}
    </section>
  )
}

export default function Setup() {
  const { data, error, refetch } = useQuery({ queryKey: ['records', 'settings'], queryFn: () => api<Settings>('/records/settings') })
  return <div className="space-y-5">{error ? <LoadError error={error} retry={() => void refetch()} what="The settings" /> : !data ? <Loading /> : <Rules s={data} />}<Codes /></div>
}
