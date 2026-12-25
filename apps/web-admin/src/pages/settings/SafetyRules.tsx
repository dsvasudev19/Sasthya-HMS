import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { CheckCheck, Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import Select from '../../components/Select'
import { Empty, Load, Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, RowMenu, SearchBox, Table, toast, Toolbar } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'

type Severity = 'CONTRAINDICATED' | 'SERIOUS' | 'CAUTION'
interface Rule { id: string; a: string; b: string; aLabel: string; bLabel: string; severity: Severity; advice: string; source: string; active: boolean; enteredBy: string; enteredByName: string | null; reviewedByName: string | null; reviewedAt: string | null; createdAt: string }

const SEVERITY: { value: Severity; label: string; hint: string }[] = [
  { value: 'CONTRAINDICATED', label: 'Contraindicated', hint: 'The prescriber must choose a reason' },
  { value: 'SERIOUS', label: 'Serious', hint: 'The prescriber must choose a reason' },
  { value: 'CAUTION', label: 'Caution', hint: 'The prescriber must tick it' },
]
const BADGE: Record<Severity, string> = { CONTRAINDICATED: 'bg-red-100 text-red-700', SERIOUS: 'bg-red-50 text-red-700', CAUTION: 'bg-amber-100 text-amber-800' }
const bare = (selector: string) => selector.replace(/^(atc|ingredient):/, '')

function RuleModal({ rule, onClose }: { rule: Rule | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ a: rule ? bare(rule.a) : '', b: rule ? bare(rule.b) : '', severity: rule?.severity ?? 'SERIOUS' as Severity, advice: rule?.advice ?? '', source: rule?.source ?? '' })
  const save = useMutation({
    mutationFn: () => api(rule ? `/safety/rules/${rule.id}` : '/safety/rules', { method: rule ? 'PATCH' : 'POST', body: JSON.stringify(f) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['safety-rules'] }); toast(rule ? 'Rule saved' : 'Rule added'); onClose() },
  })
  return (
    <Modal title={rule ? 'Change the rule' : 'Add an interaction rule'} onClose={onClose} size="lg">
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
        <Problem error={save.error} />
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
  const ask = useAsk()
  const [text, setText] = useState('')
  const q = useQuery({ queryKey: ['safety-rules'], queryFn: () => api<Rule[]>('/safety/rules') })
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['safety-rules'] }) }
  const toggle = useMutation({ mutationFn: (r: Rule) => api(`/safety/rules/${r.id}`, { method: 'PATCH', body: JSON.stringify({ active: !r.active }) }), onSuccess: (_, r) => { toast(r.active ? 'Rule switched off' : 'Rule switched on'); refresh() } })
  const review = useMutation({ mutationFn: (r: Rule) => api(`/safety/rules/${r.id}/review`, { method: 'POST' }), onSuccess: () => { toast('Marked as reviewed by you'); refresh() } })
  const flip = async (r: Rule) => { if (!r.active || (await ask({ title: 'Switch this rule off?', body: `${r.aLabel} with ${r.bLabel} will give no warning until it is switched on again.`, yes: 'Switch it off', danger: true })) !== null) toggle.mutate(r) }
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  return (
    <div className="space-y-4">
      <div className="max-w-3xl space-y-1 text-sm">
        <h2 className="text-lg font-semibold">Interaction rules</h2>
        <p className="text-muted">Interactions are checked only against the rules your hospital has entered here{q.data ? `, now ${q.data.filter((r) => r.active).length}` : ''}. No interaction list is built in, so a pair without a rule gives no warning. Allergies and repeated ingredients are always checked.</p>
        <p className="text-muted">A rule works as soon as it is added. Have a second clinician review it.</p>
      </div>
      <Toolbar><SearchBox value={text} onChange={setText} label="Find a rule" placeholder="Medicine, group or advice" className="w-full sm:w-80" /><Button className="ml-auto" onClick={() => setOpen('new')}><Plus size={16} /> Add a rule</Button></Toolbar>
      <Problem error={toggle.error ?? review.error} />
      <Load q={q} what="The rules">{(all) => {
        const rows = all.filter((r) => words.every((w) => `${r.aLabel} ${r.bLabel} ${r.advice} ${r.source}`.toLowerCase().includes(w)))
        return (
          <Table label="Interaction rules" minWidth={720} head={['Medicines', 'How serious', 'What the prescriber is told', 'Review', { label: '', sr: 'Actions' }]} empty={!rows.length ? <Empty>{all.length ? 'No rule matches.' : 'No rules yet. Add the interactions your drug and therapeutics committee wants flagged.'}</Empty> : undefined}>
            {rows.map((r) => (
              <tr key={r.id} className={clsx('[&_td]:!align-top', !r.active && 'text-muted')}>
                <td><b className="font-semibold">{r.aLabel}</b><span className="block">with <b className="font-semibold">{r.bLabel}</b></span></td>
                <td><Pill className={r.active ? BADGE[r.severity] : 'bg-stone-200 text-stone-600'}>{r.active ? SEVERITY.find((s) => s.value === r.severity)?.label : 'Switched off'}</Pill></td>
                <td className="max-w-md">{r.advice}<span className="mt-1 block text-xs text-muted">Source: {r.source}</span></td>
                <td className="text-xs"><span className="text-muted">Entered by {r.enteredByName ?? 'unknown'}, {fmtDate(r.createdAt)}</span><span className={clsx('block', r.reviewedAt ? 'text-muted' : 'font-semibold text-amber-800')}>{r.reviewedAt ? `Reviewed by ${r.reviewedByName ?? 'unknown'}, ${fmtDate(r.reviewedAt)}` : 'Not reviewed yet'}</span></td>
                <td className="text-right"><RowMenu label={`Actions for ${r.aLabel} with ${r.bLabel}`} items={[
                  r.active && !r.reviewedAt && r.enteredBy !== me?.user.id && { label: 'Mark as reviewed by me', icon: <CheckCheck size={15} />, disabled: review.isPending, onSelect: () => review.mutate(r) },
                  { label: 'Change', icon: <Pencil size={15} />, onSelect: () => setOpen(r) }, { label: r.active ? 'Switch off' : 'Switch on', danger: r.active, disabled: toggle.isPending, onSelect: () => void flip(r) },
                ]} /></td>
              </tr>
            ))}
          </Table>
        )
      }}</Load>
      {open && <RuleModal rule={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </div>
  )
}
