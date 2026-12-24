import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, X } from 'lucide-react'
import { useState } from 'react'
import Select from '../../components/Select'
import { Load, MoneyInput, Problem, toPaise } from '../../components/States'
import { Button, Field, inputCls, Modal, toast } from '../../components/ui'
import { api } from '../../lib/api'
import { KINDS, type Ward } from './wards'
import { post, put, READING, refreshStay, type Reading, type WardSettings } from './care'

const whole = (s: string, len = 3) => s.replace(/\D/g, '').slice(0, len)

export function WardModal({ ward, onClose }: { ward?: Ward; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: ward?.name ?? '', kind: ward?.kind ?? 'GENERAL', rate: ward ? String(ward.dailyRatePaise / 100) : '', beds: ward ? '' : '6' })
  const extra = Number(f.beds) || 0, ready = f.name.trim().length >= 2 && f.rate !== '' && extra <= 100
  const save = useMutation({
    mutationFn: async () => {
      const body = { name: f.name, kind: f.kind, dailyRatePaise: toPaise(f.rate) }
      if (!ward) return post('/ipd/wards', { ...body, bedCount: extra })
      await api(`/ipd/wards/${ward.id}`, { method: 'PATCH', body: JSON.stringify(body) })
      if (extra) await post(`/ipd/wards/${ward.id}/beds`, { count: extra })
    },
    onSuccess: () => { refreshStay(qc); toast(ward ? `${f.name} saved` : `${f.name} is ready, with ${extra} ${extra === 1 ? 'bed' : 'beds'}`); onClose() }, onError: () => refreshStay(qc),
  })
  return (
    <Modal title={ward ? `Edit ${ward.name}` : 'New ward'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        <Field label="Name"><input className={inputCls} maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="General ward, Room 101" autoFocus /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Type" group><Select value={f.kind} onChange={(kind) => setF({ ...f, kind })} ariaLabel="Type" options={KINDS.map(([value, label]) => ({ value, label }))} /></Field>
          <Field label="Charge per day (₹)"><MoneyInput value={f.rate} onChange={(rate) => setF({ ...f, rate })} placeholder="1500" /></Field>
        </div>
        <Field label={ward ? 'Add more beds' : 'Number of beds'} hint={ward ? `It has ${ward.beds.length} now. Leave empty to add none.` : undefined} error={extra > 100 ? 'At most 100 at a time' : null}><input className={`${inputCls} !w-28`} inputMode="numeric" value={f.beds} onChange={(e) => setF({ ...f, beds: whole(e.target.value) })} /></Field>
        {ward && <p className="text-xs text-muted">A new charge applies to patients admitted or moved from now on. Patients already in a bed keep the charge they were admitted at.</p>}
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : ward ? 'Save' : 'Create ward'}</Button></div>
      </form>
    </Modal>
  )
}

type Range = WardSettings['ranges'][number]
const num = (s: string) => (s === '' ? undefined : Number(s))
/** The hospital's own numbers: how often, how late, who checks twice. The score itself and its limits are not here, because they may not be changed. */
export function CareSettings({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: ['ipd', 'settings'], queryFn: () => api<WardSettings>('/ipd/settings') })
  return <Modal title="How this hospital's wards work" onClose={onClose} size="lg">{q.data ? <Form s={q.data} onClose={onClose} /> : <Load q={q} what="The ward settings" />}</Modal>
}
function Form({ s, onClose }: { s: WardSettings; onClose: () => void }) {
  const qc = useQueryClient(), [f, setF] = useState({ ...s, medicines: s.secondCheckMedicines.join(', ') })
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const save = useMutation({
    mutationFn: () => { const { medicines, credit: _c, ...rest } = f; return put('/ipd/settings', { ...rest, secondCheckMedicines: medicines.split(',').map((x) => x.trim()).filter(Boolean) }) },
    onSuccess: () => { refreshStay(qc); toast('Ward settings saved'); onClose() },
  })
  const gap = (k: keyof WardSettings['everyMinutes'], label: string, max: number) => <Field label={label} hint={`At most ${max} minutes`}><input className={inputCls} inputMode="numeric" value={f.everyMinutes[k] || ''} onChange={(e) => set({ everyMinutes: { ...f.everyMinutes, [k]: Number(whole(e.target.value)) } })} /></Field>
  const one = (k: 'lateAfterMinutes' | 'remindMinutes' | 'doseLateMinutes', label: string, hint: string) => <Field label={label} hint={hint}><input className={inputCls} inputMode="numeric" value={f[k] || (k === 'lateAfterMinutes' ? 0 : '')} onChange={(e) => set({ [k]: Number(whole(e.target.value)) })} /></Field>
  const range = (i: number, p: Partial<Range>) => set({ ranges: f.ranges.map((r, j) => (j === i ? { ...r, ...p } : r)) })
  return (
    <form className="space-y-6 text-sm" onSubmit={(e) => { e.preventDefault(); if (!save.isPending) save.mutate() }}>
      <section className="space-y-3"><h3 className="font-semibold">Minutes between observations</h3><p className="text-muted">You may ask for them more often than the score's own standard, never less often.</p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{gap('none', 'Score 0', 720)}{gap('low', 'Low, 1 to 4', 360)}{gap('urgent', 'Medium, or one reading at 3', 60)}{gap('high', 'High, 7 or more', 60)}{gap('unscored', 'No score: children, pregnancy', 720)}</div></section>
      <section className="space-y-3"><h3 className="font-semibold">When something counts as late</h3>
        <div className="grid gap-3 sm:grid-cols-3">{one('lateAfterMinutes', 'Observations', 'Minutes after they were due')}{one('doseLateMinutes', 'Medicines', 'Minutes after the time')}{one('remindMinutes', 'Unanswered alert', 'Everyone is told again after this many minutes')}</div></section>
      <section className="space-y-3"><h3 className="font-semibold">A second person checks the dose</h3>
        <div className="grid gap-3 sm:grid-cols-2"><Select value={f.secondCheck} onChange={(secondCheck) => set({ secondCheck })} ariaLabel="When a second person checks" options={[{ value: 'ASKED', label: 'When the doctor asks for it' }, { value: 'LISTED', label: 'Also for the medicines listed here' }, { value: 'ALL', label: 'For every dose' }]} />{f.secondCheck === 'LISTED' && <input className={inputCls} aria-label="Medicines, separated by commas" placeholder="Insulin, heparin, potassium" value={f.medicines} onChange={(e) => set({ medicines: e.target.value })} />}</div></section>
      <section><Field label="The fluid chart's day begins at" className="max-w-56"><Select value={String(f.fluidDayStartsAt)} onChange={(h) => set({ fluidDayStartsAt: Number(h) })} ariaLabel="The fluid chart's day begins at" options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: h === 0 ? '12 midnight' : `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}` }))} /></Field></section>
      <section className="space-y-3"><h3 className="font-semibold">Your own ranges for children and in pregnancy</h3><p className="text-muted">The early-warning score is not for them. A reading outside the range your doctors enter here is marked; no score is made from it. None are supplied.</p>
        {f.ranges.map((r, i) => (
          <div key={i} className="grid grid-cols-2 items-end gap-2 rounded-xl bg-surface p-3 sm:grid-cols-[1fr_1.2fr_4rem_4rem_4rem_4rem_auto]">
            <Select value={r.group} onChange={(group) => range(i, { group })} ariaLabel="For" options={[{ value: 'CHILD', label: 'Children' }, { value: 'PREGNANCY', label: 'Pregnancy' }]} /><Select value={r.reading} onChange={(reading) => range(i, { reading })} ariaLabel="Reading" options={(Object.keys(READING) as Reading[]).map((value) => ({ value, label: READING[value] }))} />
            {r.group === 'CHILD' ? <><label className="text-xs text-muted">From, months<input className={`${inputCls} !px-2`} inputMode="numeric" value={r.fromMonths ?? ''} onChange={(e) => range(i, { fromMonths: num(whole(e.target.value)) })} /></label><label className="text-xs text-muted">To, months<input className={`${inputCls} !px-2`} inputMode="numeric" value={r.toMonths ?? ''} onChange={(e) => range(i, { toMonths: num(whole(e.target.value)) })} /></label></> : <><span /><span /></>}
            <label className="text-xs text-muted">Lowest<input className={`${inputCls} !px-2`} inputMode="decimal" defaultValue={r.low ?? ''} onChange={(e) => range(i, { low: num(e.target.value.replace(/[^\d.]/g, '')) })} /></label><label className="text-xs text-muted">Highest<input className={`${inputCls} !px-2`} inputMode="decimal" defaultValue={r.high ?? ''} onChange={(e) => range(i, { high: num(e.target.value.replace(/[^\d.]/g, '')) })} /></label>
            <button type="button" aria-label="Remove this range" className="grid size-11 place-items-center rounded-lg text-muted hover:text-ink" onClick={() => set({ ranges: f.ranges.filter((_, j) => j !== i) })}><X size={16} /></button>
          </div>))}
        <Button type="button" size="sm" variant="ghost" onClick={() => set({ ranges: [...f.ranges, { group: 'CHILD', reading: 'respRate' }] })}><Plus size={14} /> Add a range</Button></section>
      <p className="text-xs text-muted">{s.credit}</p>
      <Problem error={save.error} />
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
    </form>
  )
}
