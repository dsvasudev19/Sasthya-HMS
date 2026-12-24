import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus, Trash2 } from 'lucide-react'
import { useId, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { refreshAllergies, type AllergyInfo, type AllergySeverity } from '../lib/safety'
import { AllergyCard } from './Safety'
import Select from './Select'
import { Button, inputCls, Modal } from './ui'

const SEVERITY: { value: AllergySeverity | 'NONE'; label: string }[] = [{ value: 'NONE', label: 'Severity not known' }, { value: 'MILD', label: 'Mild' }, { value: 'MODERATE', label: 'Moderate' }, { value: 'SEVERE', label: 'Severe' }]
interface Row { text: string; reaction: string; severity: AllergySeverity | null }

function Editor({ patientId, info, onClose }: { patientId: string; info: AllergyInfo; onClose: () => void }) {
  const qc = useQueryClient()
  const listId = useId()
  const [rows, setRows] = useState<Row[]>(info.allergies.map((a) => ({ text: a.text, reaction: a.reaction ?? '', severity: a.severity })))
  const [none, setNone] = useState(info.status === 'NONE_KNOWN')
  const [entry, setEntry] = useState('')
  const { data: ref } = useQuery({ queryKey: ['safety-terms'], queryFn: () => api<{ terms: { label: string; group: string }[] }>('/safety/terms'), staleTime: Infinity })
  const known = new Set(ref?.terms.map((t) => t.label.toLowerCase()))
  const has = (t: string, among = rows) => among.some((r) => r.text.toLowerCase() === t.toLowerCase())
  const withEntry = () => { const t = entry.trim(); return t && !has(t) ? [...rows, { text: t, reaction: '', severity: null }] : rows }
  const add = (text = entry) => { const t = text.trim(); if (t && !has(t)) setRows([...rows, { text: t, reaction: '', severity: null }]); setEntry(''); setNone(false) }
  const patch = (i: number, p: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)))
  const save = useMutation({
    // A name still sitting in the box counts: closing the window must never lose an allergy that was typed.
    mutationFn: () => { const all = none ? [] : withEntry(); return api(`/patients/${patientId}/allergies`, { method: 'PUT', body: JSON.stringify({ status: none ? 'NONE_KNOWN' : all.length ? 'RECORDED' : 'NOT_RECORDED', allergies: all.map((r) => ({ text: r.text, reaction: r.reaction.trim() || null, severity: r.severity })), basedOn: info.allergies.map((a) => a.text) }) }) },
    onSuccess: () => { refreshAllergies(qc); onClose() },
    onError: (e) => { if (e instanceof ApiError && e.code === 'ALLERGIES_CHANGED') refreshAllergies(qc) },
  })
  const removed = info.allergies.filter((a) => none || !has(a.text))
  return (
    <Modal title="Allergies" onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (entry.trim()) add(); else save.mutate() }}>
        {!none && (
          <>
            <div className="flex gap-2">
              <input autoFocus className={inputCls} list={listId} maxLength={60} value={entry} onChange={(e) => setEntry(e.target.value)} placeholder="Penicillin, sulfa, ibuprofen, latex…" aria-label="Allergic to" />
              <datalist id={listId}>{ref?.terms.map((t) => <option key={t.label} value={t.label} />)}</datalist>
              <Button type="submit" variant="ghost" disabled={!entry.trim()}><Plus size={15} /> Add</Button>
            </div>
            <div className="flex flex-wrap gap-1.5">{['Penicillins', 'Sulfa antibiotics', 'NSAIDs', 'Aspirin', 'Cephalosporins'].filter((t) => !has(t)).map((t) => <button key={t} type="button" onClick={() => add(t)} className="rounded-full border border-line bg-white px-3 py-2 text-xs font-semibold transition hover:border-brand-500 hover:bg-brand-50 focus-visible:ring-4 focus-visible:ring-brand-200">+ {t}</button>)}</div>
            <ul className="space-y-2">
              {rows.map((r, i) => (
                <li key={r.text} className="space-y-2 rounded-xl bg-surface p-3 ring-1 ring-line">
                  <div className="flex items-center justify-between gap-2"><b className="text-sm">{r.text}</b><button type="button" onClick={() => setRows(rows.filter((_, j) => j !== i))} className="rounded-full p-2 text-muted transition hover:bg-white hover:text-red-600" aria-label={`Remove ${r.text}`}><Trash2 size={15} /></button></div>
                  <div className="grid gap-2 sm:grid-cols-[1fr_12rem]"><input className={clsx(inputCls, '!py-2')} maxLength={120} placeholder="What happened? (rash, swelling…)" aria-label={`Reaction to ${r.text}`} value={r.reaction} onChange={(e) => patch(i, { reaction: e.target.value })} /><Select value={r.severity ?? 'NONE'} onChange={(v) => patch(i, { severity: v === 'NONE' ? null : v })} options={SEVERITY} className="!py-2" /></div>
                  {ref && !known.has(r.text.toLowerCase()) && !info.allergies.find((a) => a.text === r.text)?.recognised && <p className="text-xs text-amber-800">Not one of the listed names. If it is not recognised, every prescription will ask for a check by hand.</p>}
                </li>
              ))}
            </ul>
          </>
        )}
        <label className="flex min-h-10 items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-4" checked={none} onChange={(e) => setNone(e.target.checked)} /> I asked: no known allergies</label>
        {removed.length > 0 && <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200">Saving removes: <b>{removed.map((a) => a.text).join(', ')}</b>. The earlier entry stays in the history.</p>}
        {!none && rows.length === 0 && !entry.trim() && <p className="text-xs text-muted">With nothing listed, the status stays “not recorded” and prescriptions will ask about it.</p>}
        {save.error && <p role="alert" className="text-sm text-red-600">{save.error.message}</p>}
        <Button type="button" className="w-full" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : none ? 'Confirm no known allergies' : 'Save allergies'}</Button>
      </form>
    </Modal>
  )
}

/** A patient's allergies with the editor behind them, for any page about one patient. */
export default function PatientAllergies({ patientId, canEdit, children }: { patientId: string; canEdit: boolean; children?: React.ReactNode }) {
  const [editing, setEditing] = useState(false)
  const { data, error, isLoading } = useQuery({ queryKey: ['allergies', patientId], queryFn: () => api<AllergyInfo>(`/patients/${patientId}/allergies`) })
  if (isLoading) return <p className="rounded-2xl bg-surface p-4 text-sm text-muted ring-1 ring-line">Loading allergies…</p>
  if (error || !data) return <p role="alert" className="rounded-2xl bg-red-50 p-4 text-sm font-semibold text-red-700 ring-1 ring-red-200">Allergies could not be loaded. Do not assume there are none.</p>
  return (
    <>
      <AllergyCard info={data} onEdit={canEdit ? () => setEditing(true) : undefined}>{children}</AllergyCard>
      {editing && <Editor patientId={patientId} info={data} onClose={() => setEditing(false)} />}
    </>
  )
}
