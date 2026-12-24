import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Trash2 } from 'lucide-react'
import { useEffect, useState, type RefObject } from 'react'
import { api, ApiError } from '../lib/api'
import { CERTAINTY, refreshRecords, type Dx } from '../lib/records'
import CodeSearch from './CodeSearch'
import Select from './Select'
import { LoadError, Problem } from './States'
import { Button, Field, inputCls } from './ui'

type Stage = Dx['stage']
/**
 * The diagnoses of a visit, a stay or an emergency visit, coded or in words. It saves as a whole and names the entries it was based on, so two
 * people never undo each other. `insert` puts a line in from outside, for the clinical templates.
 */
export default function Diagnoses({ path, stage = 'PROVISIONAL', canEdit, locked, title = 'Diagnoses', insert, onText, saver }: { path: string; stage?: Stage; canEdit: boolean; /** The case file is closed: a change needs a reason. */ locked?: boolean; title?: string; insert?: { n: number; dx: Partial<Dx> } | null; /** Told what was added, for the free text beside it. */ onText?: (text: string) => void; /** Set when the page has its own Save button: it calls this first, and the buttons here are left out. */ saver?: RefObject<(() => Promise<unknown>) | null> }) {
  const qc = useQueryClient()
  const { data, error, refetch } = useQuery({ queryKey: ['diagnoses', path], queryFn: () => api<Dx[]>(path) })
  const [draft, setDraft] = useState<Dx[] | null>(null), [reason, setReason] = useState('')
  const rows = (draft ?? data ?? []).filter((d) => d.stage === stage)
  const edit = (next: Dx[]) => setDraft([...(draft ?? data ?? []).filter((d) => d.stage !== stage), ...next])
  const save = useMutation({
    mutationFn: () => api<Dx[]>(path, { method: 'PUT', body: JSON.stringify({ basedOn: (data ?? []).map((d) => d.id), reason: reason || undefined, diagnoses: draft!.map((d) => ({ stage: d.stage, role: d.role, certainty: d.certainty, text: d.text, ...(d.code ? { system: d.system, version: d.version, code: d.code } : {}) })) }) }),
    onSuccess: (r) => { qc.setQueryData(['diagnoses', path], r); setDraft(null); setReason(''); refreshRecords(qc) },
    onError: (e) => { if (e instanceof ApiError && e.code === 'CHANGED') void refetch() },
  })
  useEffect(() => { if (saver) saver.current = draft ? () => save.mutateAsync() : null })
  const closed = locked || (save.error instanceof ApiError && save.error.code === 'LOCKED')
  const add = (d: Partial<Dx>, tell = true) => { if (rows.some((r) => (d.code ? r.code === d.code : r.text.toLowerCase() === d.text!.toLowerCase()))) return; edit([...rows, { stage, role: rows.some((r) => r.role === 'PRINCIPAL') ? 'SECONDARY' : 'PRINCIPAL', certainty: 'CONFIRMED', system: null, version: null, code: null, text: '', ...d }]); if (tell) onText?.(d.text!) }
  useEffect(() => { if (insert?.dx.text && data) add(insert.dx, false) /* only when the template button was pressed again */ // eslint-disable-line react-hooks/exhaustive-deps
  }, [insert?.n])
  if (error) return <LoadError error={error} retry={() => void refetch()} what="The diagnoses" />
  return (
    <div className="space-y-3 text-sm">
      <p className="font-medium">{title}</p>
      {!data ? <p className="text-muted">Loading…</p> : rows.length === 0 ? <p className="text-muted">{canEdit ? 'None yet. Search below, or write it in words.' : 'None recorded.'}</p> : (
        <ul className="space-y-2">{rows.map((d, i) => (
          <li key={d.id ?? `${d.code}${d.text}`} className="rounded-xl bg-surface p-3">
            <div className="flex items-start gap-2"><p className="min-w-0 flex-1">{d.code && <span className="mr-2 font-mono text-xs font-bold text-brand-700">{d.code}</span>}<span className={clsx(d.certainty === 'RULED_OUT' && 'line-through')}>{d.text}</span></p>{canEdit && <button type="button" className="rounded-full p-1 text-muted hover:text-red-600" aria-label={`Remove ${d.text}`} onClick={() => edit(rows.filter((_, j) => j !== i))}><Trash2 size={15} /></button>}</div>
            {canEdit ? <div className="mt-2 flex flex-wrap items-center gap-2"><label className="flex min-h-8 cursor-pointer items-center gap-2 text-xs font-medium"><input type="radio" className="size-4 accent-brand-700" name={`main-${path}-${stage}`} checked={d.role === 'PRINCIPAL'} onChange={() => edit(rows.map((r, j) => ({ ...r, role: j === i ? 'PRINCIPAL' : 'SECONDARY' })))} />Main diagnosis</label><div className="ml-auto w-36"><Select ariaLabel={`How certain is ${d.text}`} className="!py-1.5 !text-xs" value={d.certainty} onChange={(certainty) => edit(rows.map((r, j) => (j === i ? { ...r, certainty } : r)))} options={Object.entries(CERTAINTY).map(([value, label]) => ({ value: value as Dx['certainty'], label }))} /></div></div>
              : <p className="mt-0.5 text-xs text-muted">{[d.role === 'PRINCIPAL' ? 'Main diagnosis' : 'Also', CERTAINTY[d.certainty], d.recordedByName].filter(Boolean).join(' · ')}</p>}
          </li>))}</ul>)}
      {canEdit && data && <CodeSearch onPick={(c) => add({ system: c.system, version: c.version, code: c.code, text: c.title })} onFreeText={(text) => add({ text })} />}
      {draft && closed && <Field label="The case file is locked. Why is this changed?"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>}
      <Problem error={save.error} />
      {draft && saver && <p className="text-xs text-muted">Saved together with the visit.</p>}
      {draft && !saver && <div className="flex gap-2"><Button type="button" className="!py-2" disabled={save.isPending || (closed && reason.trim().length < 3)} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save the diagnoses'}</Button><Button type="button" variant="ghost" className="!py-2" onClick={() => { setDraft(null); save.reset() }}>Undo</Button></div>}
    </div>
  )
}
