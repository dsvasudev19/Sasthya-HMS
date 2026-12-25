import { AMOUNT_UNITS, DOSE_UNITS, doseAt, mixProblem, type AmountUnit, type DoseUnit } from '@hms/clinical-safety/icu'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Plus } from 'lucide-react'
import { useState } from 'react'
import { AllergyLine } from '../../components/Safety'
import Select from '../../components/Select'
import { Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, Table, numCls, toast } from '../../components/ui'
import { fmtDate } from '../../lib/format'
import { OrderModal, SecondPerson } from '../ipd/Medicines'
import { numeric, post, refreshStay, useSheet, when, type Rate, type Run, type Stay } from './shared'
import TimeField, { timeBody } from './TimeField'

const mixText = (r: Pick<Run, 'amount' | 'amountUnit' | 'volumeMl'>) => (r.amount ? `${r.amount} ${r.amountUnit} in ${r.volumeMl} ml` : `${r.volumeMl} ml`)
/** What runs now, how it was changed, and the orders that wait to be started. */
export default function Infusions({ v }: { v: Stay }) {
  const [ordering, setOrdering] = useState(false), [start, setStart] = useState<Stay['infusionOrders'][number] | null>(null), [rate, setRate] = useState<{ run: Run; end: boolean } | null>(null), [history, setHistory] = useState<Run | null>(null)
  const running = v.infusions.filter((i) => !i.ended), past = v.infusions.filter((i) => i.ended), waiting = v.infusionOrders.filter((o) => !o.running)
  return (
    <div className="space-y-6 text-sm">
      <div className="flex flex-wrap items-center gap-3"><p className="mr-auto max-w-2xl text-muted">A doctor orders an infusion, a nurse starts it and writes down every change of the rate. The volume counts in the fluid balance by itself.</p>{v.may.decide && <Button onClick={() => setOrdering(true)}><Plus size={16} /> Order an infusion</Button>}</div>
      {waiting.length > 0 && <section><h2 className="mb-2 font-semibold">Ordered, not running</h2><ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{waiting.map((o) => <li key={o.id} className="flex flex-wrap items-center gap-3 px-4 py-3"><div className="mr-auto"><p className="font-semibold">{o.name}</p><p>{o.dose}</p>{o.instructions && <p className="font-medium text-amber-800">{o.instructions}</p>}</div>{o.secondCheck && <Pill className="bg-amber-100 text-amber-900">Second person checks</Pill>}{v.may.pump && v.here && <Button variant="ghost" onClick={() => setStart(o)}>Start it</Button>}</li>)}</ul></section>}
      <section><h2 className="mb-2 font-semibold">Running now</h2>
        {!running.length ? <p className="rounded-2xl bg-surface px-4 py-8 text-center text-muted">No infusion is running.</p> : <ul className="grid gap-3 lg:grid-cols-2">{running.map((i) => (
          <li key={i.id} className={`space-y-2 rounded-2xl p-4 ring-1 ${i.orderStopped ? 'bg-red-50 ring-red-300' : 'ring-line'}`}>
            <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><p className="text-base font-semibold">{i.name}</p><p className="text-muted">Order: {i.orderDose}</p></div><p className="text-right"><span className="block text-xl font-semibold tabular-nums">{i.rateMlH === 0 ? 'Paused' : `${i.rateMlH} ml/h`}</span>{i.dose !== null && i.rateMlH > 0 && <span className="block font-medium tabular-nums">{i.dose} {DOSE_UNITS[i.doseUnit].label}</span>}</p></div>
            {i.instructions && <p className="font-medium text-amber-800">{i.instructions}</p>}{i.orderStopped && <p className="font-semibold text-red-800">The doctor stopped this order at {when(i.orderStopped.at)}: {i.orderStopped.reason}</p>}
            <p className="text-xs text-muted">{mixText(i)}{i.weightKg ? `, for ${i.weightKg} kg` : ''}. Since {when(i.startedAt)}, {i.givenMl} ml given.{i.formula && i.rateMlH > 0 ? ` ${i.formula}` : ''}</p>
            <div className="flex flex-wrap gap-2">{v.may.pump && !i.orderStopped && <Button size="sm" onClick={() => setRate({ run: i, end: false })}>Change the rate</Button>}{v.may.pump && <Button size="sm" variant={i.orderStopped ? 'danger' : 'ghost'} onClick={() => setRate({ run: i, end: true })}>It was stopped</Button>}<Button size="sm" variant="quiet" onClick={() => setHistory(i)}>Every rate</Button></div>
          </li>))}</ul>}
      </section>
      {past.length > 0 && <section><h2 className="mb-2 font-semibold">Finished</h2><Table label="Finished infusions" dense minWidth={620} head={['Medicine', 'In the syringe or bag', 'From', 'To', { label: 'Given', right: true }, { label: '', sr: 'Actions' }]}>{past.map((i) => <tr key={i.id}><td className="font-medium">{i.name}</td><td>{mixText(i)}</td><td>{when(i.startedAt)}</td><td>{when(i.ended!)}</td><td className={numCls}>{i.givenMl} ml</td><td className="text-right"><Button size="sm" variant="quiet" onClick={() => setHistory(i)}>Every rate</Button></td></tr>)}</Table></section>}
      <p className="text-xs text-muted">The doses are plain arithmetic from the strength, the rate and the weight written here. The sum is shown so that a person can check it. The pump and the doctor’s order decide.</p>
      {ordering && <OrderModal a={{ id: v.id, status: 'ADMITTED', patient: { ...v.patient, phone: null } }} kind="INFUSION" onClose={() => setOrdering(false)} />}
      {start && <StartModal v={v} o={start} onClose={() => setStart(null)} />}
      {rate && <RateModal {...rate} onClose={() => setRate(null)} />}
      {history && <History v={v} run={history} onClose={() => setHistory(null)} />}
    </div>
  )
}

function StartModal({ v, o, onClose }: { v: Stay; o: Stay['infusionOrders'][number]; onClose: () => void }) {
  const qc = useQueryClient(), [f, setF] = useState({ amount: '', unit: 'mg' as AmountUnit, volume: '', dose: (o.agent ? 'MCG_KG_MIN' : 'ML_H') as DoseUnit, weight: v.weightKg ? String(v.weightKg) : '', rate: '' }), [at, setAt] = useState<string | null>(null), [second, setSecond] = useState<{ token: string; name: string } | null>(null), [key] = useState(() => crypto.randomUUID())
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p })), num = (s: string) => (s === '' ? undefined : Number(s)), u = DOSE_UNITS[f.dose]
  const mix = { amount: num(f.amount), amountUnit: f.amount ? f.unit : undefined, volumeMl: Number(f.volume), doseUnit: f.dose, weightKg: u.kg ? num(f.weight) : undefined }, problem = mixProblem(mix), d = doseAt(mix, Number(f.rate))
  const save = useMutation({ mutationFn: () => post(`/icu/admissions/${v.id}/infusions`, { orderId: o.id, ...mix, rateMlH: Number(f.rate), ...timeBody('at', at), ...(second ? { second: second.token } : {}) }, key), onSuccess: () => { refreshStay(qc); toast(`${o.name} is running`); onClose() } })
  const ready = !problem && Number(f.rate) > 0 && (!o.secondCheck || !!second)
  return (
    <Modal title={`Start ${o.name}`} onClose={onClose} size="lg">
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        <div className="rounded-xl bg-surface p-4"><p className="font-semibold">{v.patient.fullName}{v.bed ? `, bed ${v.bed.code}` : ''}</p><p>Order: {o.dose}</p>{o.instructions && <p className="font-medium text-amber-800">{o.instructions}</p>}</div>
        <AllergyLine status={v.patient.allergyStatus} allergies={v.patient.allergies} />
        <div className="grid gap-3 sm:grid-cols-[1fr_7rem_1fr]"><Field label="Medicine in the syringe or bag" hint={u.family ? undefined : 'Leave empty for a plain fluid'}><input className={inputCls} inputMode="decimal" autoFocus value={f.amount} onChange={(e) => set({ amount: numeric(e.target.value) })} placeholder="4" /></Field><Field label="Unit" group><Select value={f.unit} onChange={(unit) => set({ unit })} ariaLabel="Unit" options={AMOUNT_UNITS.map((x) => ({ value: x, label: x }))} /></Field><Field label="Made up to (ml)"><input className={inputCls} inputMode="decimal" value={f.volume} onChange={(e) => set({ volume: numeric(e.target.value) })} placeholder="50" /></Field></div>
        <div className="grid gap-3 sm:grid-cols-3"><Field label="Dose is counted in" group><Select value={f.dose} onChange={(dose) => set({ dose })} ariaLabel="Dose is counted in" options={(Object.keys(DOSE_UNITS) as DoseUnit[]).map((k) => ({ value: k, label: DOSE_UNITS[k].label }))} /></Field>{u.kg && <Field label="Weight (kg)" hint={v.weightKg ? 'From the chart' : undefined}><input className={inputCls} inputMode="decimal" value={f.weight} onChange={(e) => set({ weight: numeric(e.target.value) })} /></Field>}<Field label="Rate (ml/h)"><input className={inputCls} inputMode="decimal" value={f.rate} onChange={(e) => set({ rate: numeric(e.target.value) })} /></Field></div>
        <p aria-live="polite" className="rounded-xl px-4 py-3 ring-1 ring-line">{d && Number(f.rate) > 0 ? <><b className="text-base">{Number(d.dose.toPrecision(3))} {u.label}</b><span className="block text-xs text-muted">{d.formula}</span></> : <span className="text-muted">{problem && (f.volume || f.amount) ? problem : u.family ? 'The dose is shown here once the strength and the rate are written.' : 'Counted in ml an hour.'}</span>}</p>
        {o.secondCheck && (second ? <p className="flex items-center gap-2 font-semibold text-brand-700"><Check size={16} /> Checked by {second.name}</p> : <SecondPerson forWhat={{ orderId: o.id }} onDone={(token, name) => setSecond({ token, name })} />)}
        <TimeField value={at} onChange={setAt} label="Started" />
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'It is running'}</Button></div>
      </form>
    </Modal>
  )
}

function RateModal({ run, end, onClose }: { run: Run; end: boolean; onClose: () => void }) {
  const qc = useQueryClient(), [rate, setRate] = useState(''), [note, setNote] = useState(''), [at, setAt] = useState<string | null>(null), [key] = useState(() => crypto.randomUUID()), d = rate !== '' ? doseAt(run, Number(rate)) : null
  const save = useMutation({ mutationFn: () => post(`/icu/infusions/${run.id}/rates`, { rateMlH: end ? 0 : Number(rate), end, ...(note.trim() ? { note: note.trim() } : {}), ...timeBody('at', at) }, key), onSuccess: () => { refreshStay(qc); toast(end ? `${run.name} has ended` : Number(rate) === 0 ? `${run.name} is paused` : `${run.name} runs at ${rate} ml/h`); onClose() }, onError: () => refreshStay(qc) })
  const ready = end || rate !== ''
  return (
    <Modal title={end ? `${run.name} was stopped` : `Change the rate of ${run.name}`} onClose={onClose}>
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        <p className="text-muted">Now {run.rateMlH} ml/h{run.dose !== null ? `, ${run.dose} ${DOSE_UNITS[run.doseUnit].label}` : ''}. Order: {run.orderDose}</p>
        {!end && <Field label="New rate (ml/h)" hint="0 for a pause"><input className={`${inputCls} !w-36`} autoFocus inputMode="decimal" value={rate} onChange={(e) => setRate(numeric(e.target.value))} /></Field>}
        {d && Number(rate) > 0 && <p aria-live="polite" className="rounded-xl px-4 py-3 ring-1 ring-line"><b className="text-base">{Number(d.dose.toPrecision(3))} {DOSE_UNITS[run.doseUnit].label}</b><span className="block text-xs text-muted">{d.formula}</span></p>}
        <Field label={end ? 'Why, if it matters' : 'Why'}><input className={inputCls} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder={end ? 'Syringe empty, pressure is steady' : 'MAP 58'} /></Field>
        <TimeField value={at} onChange={setAt} label={end ? 'Stopped' : 'Changed'} />
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : end ? 'It has ended' : 'Save the rate'}</Button></div>
      </form>
    </Modal>
  )
}

/** Every rate of the day it is looked at, with corrections beside the original. */
function History({ v, run, onClose }: { v: Stay; run: Run; onClose: () => void }) {
  const qc = useQueryClient(), day = run.ended ? new Date(Date.parse(run.ended) + 19_800_000 - 8 * 3_600_000).toISOString().slice(0, 10) : null, q = useSheet(v.id, day), [fix, setFix] = useState<Rate | null>(null), [rate, setRate] = useState(''), [reason, setReason] = useState('')
  const rates = q.data?.infusions.find((i) => i.id === run.id)?.rates
  const save = useMutation({ mutationFn: () => post(`/icu/infusion-rates/${fix!.id}/correct`, { rateMlH: Number(rate), reason: reason.trim() }), onSuccess: () => { refreshStay(qc); toast('Corrected. Both entries stay on record'); setFix(null) }, onError: () => refreshStay(qc) })
  return (
    <Modal title={`${run.name}: every rate`} onClose={onClose} size="lg">
      {!rates ? <p className="py-6 text-center text-sm text-muted">{q.error ? q.error.message : 'Loading…'}</p> : (
        <ul className="divide-y divide-line text-sm">{[...rates].reverse().map((r) => <li key={r.id} className="py-2.5"><div className="flex flex-wrap items-center gap-x-3"><span className="w-44 text-muted">{new Date(r.at).toDateString() === new Date().toDateString() ? when(r.at) : `${fmtDate(r.at)}, ${new Date(r.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`}</span><b className="w-24 tabular-nums">{r.ended ? 'Ended' : r.rateMlH === 0 ? 'Paused' : `${r.rateMlH} ml/h`}</b><span className="w-36 tabular-nums">{r.dose ? `${r.dose} ${DOSE_UNITS[run.doseUnit].label}` : ''}</span><span className="min-w-0 flex-1 basis-20 text-muted">{r.by}{r.note ? `: ${r.note}` : ''}</span>{v.may.pump && !r.ended && <Button size="sm" variant="quiet" onClick={() => { setFix(r); setRate(''); setReason('') }}>Correct</Button>}</div>
          {r.writtenAt && <p className="text-xs text-amber-800">Written down later, at {when(r.writtenAt)}</p>}{r.corrected && <p className="text-xs text-amber-800">Was {r.corrected.was}, written by {r.corrected.by}. {r.corrected.reason}</p>}
          {fix?.id === r.id && <form className="mt-2 flex flex-wrap items-end gap-3 rounded-xl bg-surface p-3" onSubmit={(e) => { e.preventDefault(); if (rate !== '' && reason.trim().length >= 3) save.mutate() }}><Field label="Right rate (ml/h)" className="w-32"><input className={inputCls} autoFocus inputMode="decimal" value={rate} onChange={(e) => setRate(numeric(e.target.value))} /></Field><Field label="What was wrong?" className="min-w-48 flex-1"><input className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field><Button type="submit" disabled={rate === '' || reason.trim().length < 3 || save.isPending}>Save</Button><Button type="button" variant="ghost" onClick={() => setFix(null)}>Back</Button><div className="w-full"><Problem error={save.error} /></div></form>}
        </li>)}</ul>)}
    </Modal>
  )
}
