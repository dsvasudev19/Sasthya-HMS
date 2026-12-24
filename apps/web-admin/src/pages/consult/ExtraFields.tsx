import { useQuery } from '@tanstack/react-query'
import { TrendingUp } from 'lucide-react'
import { useEffect, useState } from 'react'
import { LineChart } from '@hms/ui-web'
import Select from '../../components/Select'
import { Empty, Load } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { extraProblem, knowFields, type FieldDef } from '../../lib/visitDraft'
import { Part } from './NoteEditor'

export const useVisitFields = () => {
  const q = useQuery({ queryKey: ['visit-fields'], queryFn: async () => { const all = await api<FieldDef[]>('/clinical/fields'); knowFields(all); return all }, staleTime: 300_000 })
  useEffect(() => { if (q.data) knowFields(q.data) }, [q.data])
  return q
}

interface Line { id: string; label: string; unit: string | null; points: { at: string; value: number }[] }
function Trend({ patientId, onClose }: { patientId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['visit-field-lines', patientId], queryFn: () => api<Line[]>(`/patients/${patientId}/visit-fields`) })
  return (
    <Modal title="Earlier numbers" onClose={onClose} size="lg" dirty={false}>
      <Load q={q} what="The earlier numbers">{(lines) => lines.length === 0 ? <Empty>No numbers in signed visits yet.</Empty> : <div className="space-y-6">{lines.map((l) => (
        <section key={`${l.id}${l.unit}`}><h3 className="mb-1 text-sm font-semibold">{l.label}{l.unit && <span className="font-normal text-muted"> ({l.unit})</span>}</h3>
          {l.points.length > 1 && <LineChart labels={l.points.map((p) => fmtDate(p.at))} series={[{ name: l.label, values: l.points.map((p) => p.value) }]} height={150} area={false} />}
          <p className="text-sm text-muted">{l.points.slice(-8).map((p) => `${p.value} on ${fmtDate(p.at)}`).join(' · ')}</p></section>
      ))}</div>}</Load>
    </Modal>
  )
}

/** The hospital's own fields for a speciality. The doctor's own opens by itself; fields that hold an answer are always shown. */
export default function ExtraFields({ patientId, specialty, value, onChange }: { patientId: string; specialty: string | null; value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const q = useVisitFields(), [chosen, setChosen] = useState<string | null>(null), [left, setLeft] = useState<Record<string, boolean>>({}), [trend, setTrend] = useState(false)
  const all = q.data ?? [], groups = [...new Set(all.filter((f) => f.active).map((f) => f.specialty))]
  if (!groups.length && !Object.keys(value).length) return null
  const near = (g: string) => !!specialty && (g.toLowerCase().includes(specialty.toLowerCase()) || specialty.toLowerCase().includes(g.toLowerCase()))
  const open = chosen ?? groups.find(near) ?? ''
  const shown = all.filter((f) => (f.active && f.specialty === open) || value[f.id] !== undefined)
  const put = (id: string, v: string) => { const next = { ...value }; if (v) next[id] = v; else delete next[id]; onChange(next) }
  return (
    <Part title="Speciality fields" action={<>
      {shown.some((f) => f.kind === 'NUMBER') && <Button type="button" size="sm" variant="quiet" onClick={() => setTrend(true)}><TrendingUp size={14} /> Earlier numbers</Button>}
      {(groups.length > 1 || !open) && <div className="w-52"><Select ariaLabel="Speciality" value={open} onChange={setChosen} options={[{ value: '', label: 'None' }, ...groups.map((g) => ({ value: g, label: g }))]} /></div>}
    </>}>
      {shown.length > 0 && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{shown.map((f) => {
        const v = value[f.id] ?? '', problem = left[f.id] ? extraProblem(f, v) : null
        return (
          <Field key={f.id} label={`${f.label}${f.unit ? ` (${f.unit})` : ''}`} error={problem}>
            {f.kind === 'CHOICE' ? <Select ariaLabel={f.label} value={v} onChange={(x) => put(f.id, x)} options={[{ value: '', label: 'Not filled in' }, ...[...new Set([...f.options, ...(v ? [v] : [])])].map((o) => ({ value: o, label: o }))]} />
              : f.kind === 'DATE' ? <input type="date" className={inputCls} value={v} onChange={(e) => put(f.id, e.target.value)} />
                : <input className={inputCls} inputMode={f.kind === 'NUMBER' ? 'decimal' : undefined} maxLength={f.kind === 'NUMBER' ? 12 : 500} value={v} onBlur={() => setLeft((x) => ({ ...x, [f.id]: true }))} onChange={(e) => { setLeft((x) => ({ ...x, [f.id]: false })); put(f.id, f.kind === 'NUMBER' ? e.target.value.replace(/[^\d.-]/g, '') : e.target.value) }} />}
          </Field>)
      })}</div>}
      {trend && <Trend patientId={patientId} onClose={() => setTrend(false)} />}
    </Part>
  )
}
