import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { CheckCheck, Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'

type Severity = 'CONTRAINDICATED' | 'SERIOUS' | 'CAUTION'
interface Rule { id: string; a: string; b: string; aLabel: string; bLabel: string; severity: Severity; advice: string; source: string; active: boolean; enteredBy: string; enteredByName: string | null; reviewedByName: string | null; reviewedAt: string | null; createdAt: string }

const SEVERITY: { value: Severity; label: string; hint: string }[] = [
  { value: 'CONTRAINDICATED', label: 'Contraindicated', hint: 'Needs a written reason' },
  { value: 'SERIOUS', label: 'Serious', hint: 'Needs a written reason' },
  { value: 'CAUTION', label: 'Caution', hint: 'Needs a tick' },
]
const BADGE: Record<Severity, string> = { CONTRAINDICATED: 'bg-red-100 text-red-700', SERIOUS: 'bg-red-50 text-red-700', CAUTION: 'bg-amber-100 text-amber-800' }
const bare = (selector: string) => selector.replace(/^(atc|ingredient):/, '')

function RuleModal({ rule, onClose }: { rule: Rule | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ a: rule ? bare(rule.a) : '', b: rule ? bare(rule.b) : '', severity: rule?.severity ?? 'SERIOUS' as Severity, advice: rule?.advice ?? '', source: rule?.source ?? '' })
  const save = useMutation({
    mutationFn: () => api(rule ? `/safety/rules/${rule.id}` : '/safety/rules', { method: rule ? 'PATCH' : 'POST', body: JSON.stringify(f) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['safety-rules'] }); onClose() },
  })
  return (
    <Modal title={rule ? 'Edit rule' : 'Add an interaction rule'} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Medicine or ATC group"><input autoFocus required className={inputCls} maxLength={80} placeholder="warfarin" value={f.a} onChange={(e) => setF({ ...f, a: e.target.value })} /></Field>
          <Field label="Together with"><input required className={inputCls} maxLength={80} placeholder="M01A" value={f.b} onChange={(e) => setF({ ...f, b: e.target.value })} /></Field>
        </div>
        <p className="text-xs text-muted">Use a generic name, or the code of an ATC group to cover every medicine in it.</p>
        <Field label="How serious"><Select value={f.severity} onChange={(severity) => setF({ ...f, severity })} options={SEVERITY} /></Field>
        <Field label="What the prescriber should know"><textarea required minLength={5} maxLength={500} className={`${inputCls} min-h-20`} value={f.advice} onChange={(e) => setF({ ...f, advice: e.target.value })} /></Field>
        <Field label="Source (formulary, label or guideline, with its date)"><input required minLength={5} maxLength={300} className={inputCls} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></Field>
        {rule?.reviewedByName && <p className="text-xs text-amber-800">Changing the rule clears its review.</p>}
        {save.error && <p role="alert" className="text-sm text-red-600">{save.error.message}</p>}
        <Button type="submit" className="w-full" disabled={save.isPending}>{save.isPending ? 'Saving…' : rule ? 'Save changes' : 'Add rule'}</Button>
      </form>
    </Modal>
  )
}

/** Medicine interactions this hospital wants flagged. Nothing is built in, and the page says so. */
export default function SafetyRules() {
  const qc = useQueryClient()
  const { me } = useAuth()
  const [open, setOpen] = useState<Rule | 'new' | null>(null)
  const { data, error, isLoading } = useQuery({ queryKey: ['safety-rules'], queryFn: () => api<Rule[]>('/safety/rules') })
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['safety-rules'] }) }
  const toggle = useMutation({ mutationFn: (r: Rule) => api(`/safety/rules/${r.id}`, { method: 'PATCH', body: JSON.stringify({ active: !r.active }) }), onSuccess: refresh })
  const review = useMutation({ mutationFn: (r: Rule) => api(`/safety/rules/${r.id}/review`, { method: 'POST' }), onSuccess: refresh })
  const active = data?.filter((r) => r.active).length ?? 0
  const failed = toggle.error ?? review.error
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="mr-auto max-w-2xl space-y-1 text-sm">
          <h2 className="text-lg font-semibold">Interaction rules</h2>
          <p className="text-muted">Interactions are checked only against rules your hospital has entered ({active}). No interaction list is built in, so a pair without a rule here gives no warning. Allergies and repeated ingredients are always checked.</p>
          <p className="text-muted">A rule works as soon as it is added. Have a second clinician review it.</p>
        </div>
        <Button onClick={() => setOpen('new')}><Plus size={16} /> Add rule</Button>
      </div>
      {isLoading && <p className="py-10 text-center text-sm text-muted">Loading rules…</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error.message}</p>}
      {failed && <p role="alert" className="text-sm text-red-600">{failed.message}</p>}
      {data?.length === 0 && <p className="rounded-2xl bg-surface p-8 text-center text-sm text-muted">No rules yet. Add the interactions your drug and therapeutics committee wants flagged.</p>}
      <ul className="space-y-3">
        {data?.map((r) => (
          <li key={r.id} className={clsx('space-y-1.5 rounded-2xl p-4 text-sm ring-1 ring-line', !r.active && 'opacity-60')}>
            <div className="flex flex-wrap items-center gap-2">
              <span className={clsx('rounded-full px-2.5 py-0.5 text-xs font-semibold', BADGE[r.severity])}>{SEVERITY.find((s) => s.value === r.severity)?.label}</span>
              <b>{r.aLabel}</b> <span className="text-muted">with</span> <b>{r.bLabel}</b>
              {!r.active && <span className="rounded-full bg-stone-200 px-2.5 py-0.5 text-xs font-semibold text-stone-600">Switched off</span>}
              <span className="ml-auto flex flex-wrap gap-2">
                {r.active && !r.reviewedAt && r.enteredBy !== me?.user.id && <Button variant="ghost" className="!px-3 !py-2" disabled={review.isPending} onClick={() => review.mutate(r)}><CheckCheck size={14} /> Mark reviewed</Button>}
                <Button variant="ghost" className="!px-3 !py-2" onClick={() => setOpen(r)}><Pencil size={14} /> Edit</Button>
                <Button variant="ghost" className="!px-3 !py-2" disabled={toggle.isPending} onClick={() => toggle.mutate(r)}>{r.active ? 'Switch off' : 'Switch on'}</Button>
              </span>
            </div>
            <p>{r.advice}</p>
            <p className="text-xs text-muted">Source: {r.source}</p>
            <p className="text-xs text-muted">Entered by {r.enteredByName ?? 'unknown'} on {fmtDate(r.createdAt)}. {r.reviewedAt ? `Reviewed by ${r.reviewedByName ?? 'unknown'} on ${fmtDate(r.reviewedAt)}.` : <span className="font-semibold text-amber-700">Not reviewed yet.</span>}</p>
          </li>
        ))}
      </ul>
      {open && <RuleModal rule={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </div>
  )
}
