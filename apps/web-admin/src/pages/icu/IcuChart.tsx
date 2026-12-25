import { FIELD, GROUPS, LIMIT_FIELDS } from '@hms/clinical-safety/icu'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ChevronLeft, ChevronRight, MonitorCheck, Printer } from 'lucide-react'
import { useCallback, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import ButtonLink from '../../components/ButtonLink'
import { AllergyLine } from '../../components/Safety'
import { Load, Pill, Problem, Tabs } from '../../components/States'
import { Button, Fact, Field, inputCls, Modal, PageHeader, toast } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { ageText, fmtDate } from '../../lib/format'
import { dr, type Adm } from '../ipd/care'
import Handover from '../ipd/Handover'
import Medicines from '../ipd/Medicines'
import { AlertBar } from '../ipd/Observations'
import Checks from './Checks'
import Grid from './Grid'
import { numeric, post, refreshStay, shiftDay, useSheet, useStay, when, type Sheet, type Stay } from './shared'
import Infusions from './Infusions'
import Lines from './Lines'
import Round from './Round'
import Sofa from './Sofa'

type Tab = 'chart' | 'infusions' | 'lines' | 'checks' | 'goals' | 'limits' | 'score' | 'medicines' | 'handover'
const TABS: [Tab, string][] = [['chart', 'Hourly chart'], ['infusions', 'Infusions'], ['lines', 'Lines and ventilator'], ['checks', 'Checklists'], ['goals', 'Goals and round'], ['limits', 'Limits and alerts'], ['score', 'SOFA score'], ['medicines', 'Medicines'], ['handover', 'Handover']]

export default function IcuChart() {
  const { id = '' } = useParams(), q = useStay(id)
  return q.data ? <Page v={q.data} /> : <Load q={q} what="This intensive care chart" />
}

function Page({ v }: { v: Stay }) {
  const { can } = useAuth(), [params, setParams] = useSearchParams(), asked = params.get('tab') as Tab | null, tabs = TABS.filter(([k]) => can('ipd:read') || !['medicines', 'handover'].includes(k)), tab: Tab = tabs.some(([k]) => k === asked) ? asked! : 'chart'
  const [unsaved, setUnsaved] = useState(0), [leaving, setLeaving] = useState<Tab | null>(null), note = useCallback((n: number) => setUnsaved(n), [])
  const go = (t: Tab) => { setLeaving(null); setUnsaved(0); setParams(t === 'chart' ? {} : { tab: t }, { replace: true }) }, open = v.alerts.filter((a) => a.status === 'OPEN'), now = v.times.at(-1), vent = v.ventilation.find((x) => !x.endedAt && !x.withdrawn), running = v.infusions.filter((i) => !i.ended)
  const adm = useQuery({ queryKey: ['ipd', 'admission', v.id], queryFn: () => api<Adm>(`/ipd/admissions/${v.id}`), enabled: tab === 'medicines' || tab === 'handover' })
  return (
    <div className="pb-6">
      <PageHeader back={<Link to="/icu" className="inline-flex items-center gap-1.5 hover:text-ink"><ArrowLeft size={15} /> Intensive care</Link>}
        title={<>{v.patient.fullName} <Pill className={v.here ? 'bg-sky-100 text-sky-800' : 'bg-surface text-muted ring-1 ring-line'}>{v.here && now ? `ICU day ${Math.floor((Date.now() - Date.parse(now.from)) / 86_400_000) + 1}` : v.status === 'ADMITTED' ? 'Not in intensive care now' : `Left ${fmtDate(v.dischargedAt)}`}</Pill></>}
        sub={[v.bed && `Bed ${v.bed.code}`, [ageText(v.patient), v.patient.gender?.toLowerCase()].filter(Boolean).join(', '), v.patient.patientNo, v.admissionNo].filter(Boolean).join(' · ')}>
        {can('ipd:read') && <ButtonLink to={`/ipd/${v.id}`} variant="ghost">Whole stay</ButtonLink>}
      </PageHeader>
      <div className="space-y-4">
        <dl className={`grid-cols-2 gap-x-6 gap-y-3 rounded-2xl bg-surface px-4 py-3 md:grid-cols-5 ${tab === 'chart' ? 'hidden xl:grid' : 'grid'}`}><Fact label="Bed">{v.bed ? `${v.bed.ward}, ${v.bed.code}` : 'None'}</Fact><Fact label="Doctor">{dr(v.doctorName)}</Fact><Fact label="Breathing support">{vent ? <>{vent.label}, <span className="whitespace-nowrap">day {vent.day}</span></> : 'None recorded'}</Fact><Fact label="Infusions running">{running.length || 'None'}</Fact><Fact label="In intensive care">{now ? `${when(now.from)}${now.cameFrom ? `, from ${now.cameFrom}` : ''}${now.to ? ` to ${when(now.to)}` : ''}` : 'Not yet'}</Fact></dl>
        <AllergyLine className="text-sm" status={v.patient.allergyStatus} allergies={v.patient.allergies} />
        {open.map((a) => <AlertBar key={a.id} alert={a} a={{ may: { nursingNotes: v.may.chart, doctorNotes: v.may.decide } }} />)}
        {running.filter((i) => i.orderStopped).map((i) => <p key={i.id} role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-800 ring-1 ring-red-300">The doctor stopped {i.name} at {when(i.orderStopped!.at)}: {i.orderStopped!.reason}. Stop the pump, then write it down under Infusions.</p>)}
        <Tabs value={tab} onChange={(t) => { if (unsaved && t !== 'chart') setLeaving(t); else go(t) }} tabs={tabs.map(([key, label]) => ({ key, label, ...(key === 'limits' && open.length ? { count: open.length, alert: true } : {}) }))} />
        {leaving && <Modal title="Leave without saving?" onClose={() => setLeaving(null)} dirty={false}><p className="text-sm text-muted">{unsaved} {unsaved === 1 ? 'entry is' : 'entries are'} typed in the chart and not saved.</p><div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => setLeaving(null)}>Stay on the chart</Button><Button variant="danger" onClick={() => go(leaving)}>Leave without saving</Button></div></Modal>}
        {tab === 'chart' && <Chart v={v} onUnsaved={note} />}
        {tab === 'infusions' && <Infusions v={v} />}
        {tab === 'lines' && <Lines v={v} />}
        {tab === 'checks' && <Checks v={v} />}
        {tab === 'goals' && <Round v={v} />}
        {tab === 'limits' && <Limits v={v} />}
        {tab === 'score' && <Sofa v={v} />}
        {(tab === 'medicines' || tab === 'handover') && (adm.data ? (<><h2 className="sr-only">{tab === 'medicines' ? 'Medicines' : 'Handover'}</h2>{tab === 'medicines' ? <Medicines a={adm.data} /> : <Handover a={adm.data} />}</>) : <Load q={adm} what="This part of the stay" />)}
      </div>
    </div>
  )
}

function Chart({ v, onUnsaved }: { v: Stay; onUnsaved: (n: number) => void }) {
  const [day, setDay] = useState<string | null>(null), q = useSheet(v.id, day), [checking, setChecking] = useState(false), [unsaved, setUnsaved] = useState(0)
  const pdf = useMutation({ mutationFn: () => openFile(`/icu/admissions/${v.id}/chart.pdf${day ? `?day=${day}` : ''}`) }), tell = useCallback((n: number) => { setUnsaved(n); onUnsaved(n) }, [onUnsaved])
  if (!q.data) return <Load q={q} what="The hourly chart" />
  const s = q.data, now = s.day === s.today, first = v.times[0] ? new Date(Date.parse(v.times[0].from) + 19_800_000 - s.startsAt * 3_600_000).toISOString().slice(0, 10) : s.today, late = Date.parse(s.today) - Date.parse(s.day) <= 86_400_000
  const turn = (n: number) => { if (unsaved) toast('Save or clear what you typed first', 'bad'); else setDay(shiftDay(s.day, n) === s.today ? null : shiftDay(s.day, n)) }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button aria-label="The day before" disabled={s.day <= first} className="rounded-lg p-2.5 text-muted outline-none hover:bg-surface hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200 disabled:opacity-30" onClick={() => turn(-1)}><ChevronLeft size={18} /></button><span className="min-w-28 text-center font-semibold">{now ? 'Today' : fmtDate(s.day)}</span><button aria-label="The day after" disabled={now} className="rounded-lg p-2.5 text-muted outline-none hover:bg-surface hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200 disabled:opacity-30" onClick={() => turn(1)}><ChevronRight size={18} /></button>
        <span className="tabular-nums text-muted">In {s.totals.inMl.toLocaleString('en-IN')} ml, out {s.totals.outMl.toLocaleString('en-IN')} ml, balance <b className="text-ink">{s.totals.balanceMl > 0 ? '+' : ''}{s.totals.balanceMl.toLocaleString('en-IN')} ml</b></span>
        <span className="ml-auto flex flex-wrap gap-2">{s.waiting.length > 0 && <Button variant="ghost" onClick={() => setChecking(true)}><MonitorCheck size={15} /> Device readings to check</Button>}<Button variant="ghost" disabled={pdf.isPending} onClick={() => pdf.mutate()}><Printer size={15} /> {pdf.isPending ? 'Opening…' : 'Print 24 hours'}</Button></span>
      </div>
      <Problem error={pdf.error} />
      <Grid key={s.day} id={v.id} s={s} mayWrite={v.may.chart && v.here && late} onUnsaved={tell} />
      {checking && <Waiting v={v} s={s} onClose={() => setChecking(false)} />}
    </div>
  )
}

/** What a monitor sent. It becomes part of the chart only when somebody at the bedside has looked at it. */
function Waiting({ v, s, onClose }: { v: Stay; s: Sheet; onClose: () => void }) {
  const qc = useQueryClient(), sets = [...new Map(s.waiting.map((w) => [`${w.at}|${w.device}`, { at: w.at, device: w.device, bed: w.bed }])).values()], [n, setN] = useState(0), set = sets[n], list = s.waiting.filter((w) => w.at === set?.at && w.device === set?.device)
  const [off, setOff] = useState<string[]>([]), [why, setWhy] = useState(''), [drop, setDrop] = useState(false), taken = list.filter((w) => !off.includes(w.id))
  const go = useMutation({ mutationFn: (body: object) => post(`/icu/admissions/${v.id}/device-readings`, body), onSuccess: (_r, b) => { refreshStay(qc); const ok = (b as { action: string }).action === 'ACCEPT'; toast(ok ? `${taken.length} readings are on the chart with your name` : 'Left out'); onClose() }, onError: () => refreshStay(qc) })
  if (!set) return null
  return (
    <Modal title={`${v.patient.fullName}, bed ${set.bed}`} onClose={onClose} size="lg" dirty={!!why}>
      <div className="space-y-4 text-sm">
        <p>{set.device} sent these. Compare them with the screen at the bed. Until you accept them they are not on the chart, count in no score and raise no alert here.</p>
        <Field label="Measured at" group><div className="flex flex-wrap gap-2">{sets.slice(0, 6).map((x, i) => <button key={`${x.at}${x.device}`} type="button" aria-pressed={i === n} className={`min-h-10 rounded-lg px-3 font-medium ring-1 ${i === n ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface'}`} onClick={() => { setN(i); setOff([]) }}>{when(x.at)}{sets.filter((y) => y.at === x.at).length > 1 ? `, ${x.device}` : ''}</button>)}</div></Field>
        <ul className="grid gap-x-6 sm:grid-cols-2">{list.map((w) => { const f = FIELD.get(w.field)!; return <li key={w.id}><label className="flex min-h-11 items-center gap-3 border-b border-line"><input type="checkbox" className="size-4 accent-brand-700" checked={!off.includes(w.id)} onChange={(e) => setOff((o) => (e.target.checked ? o.filter((x) => x !== w.id) : [...o, w.id]))} /><span className="mr-auto">{f.label}</span><b className="tabular-nums">{f.decimals ? w.value.toFixed(f.decimals) : w.value} {f.unit}</b></label></li> })}</ul>
        {drop && <Field label="Why are they left out?" required hint={`All ${s.waiting.length} readings that wait for this patient are left out.`}><input className={inputCls} autoFocus maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Probe was off, monitor on another patient" /></Field>}
        <Problem error={go.error} />
        <div className="flex flex-wrap justify-end gap-2">{drop ? <><Button variant="ghost" onClick={() => setDrop(false)}>Back</Button><Button variant="danger" disabled={why.trim().length < 3 || go.isPending} onClick={() => go.mutate({ action: 'REFUSE', ids: s.waiting.map((w) => w.id), reason: why.trim() })}>Leave them all out</Button></> : <><Button variant="ghost" onClick={() => setDrop(true)}>Leave all out</Button><Button disabled={!taken.length || go.isPending} onClick={() => go.mutate({ action: 'ACCEPT', ids: taken.map((w) => w.id) })}>{go.isPending ? 'Saving…' : `Accept ${taken.length} for ${when(set.at)}`}</Button></>}</div>
      </div>
    </Modal>
  )
}

function Limits({ v }: { v: Stay }) {
  const qc = useQueryClient(), [edit, setEdit] = useState(false), own = new Set(v.limits.own?.limits.map((l) => l.field)), past = v.alerts.filter((a) => a.status === 'ACKNOWLEDGED')
  const start = () => Object.fromEntries(v.limits.inForce.map((l) => [l.field, { low: l.low === undefined ? '' : String(l.low), high: l.high === undefined ? '' : String(l.high), urgent: !!l.urgent }]))
  const [f, setF] = useState<Record<string, { low: string; high: string; urgent: boolean }>>(start), [reason, setReason] = useState(''), row = (k: string) => f[k] ?? { low: '', high: '', urgent: false }
  const save = useMutation({
    // The hospital's own limits that the doctor emptied are sent without numbers, which switches them off for this patient.
    mutationFn: () => post(`/icu/admissions/${v.id}/limits`, { reason: reason.trim(), limits: Object.entries(f).flatMap(([field, x]) => (x.low !== '' || x.high !== '' ? [{ field, ...(x.low !== '' ? { low: Number(x.low) } : {}), ...(x.high !== '' ? { high: Number(x.high) } : {}), ...(x.urgent ? { urgent: true } : {}) }] : v.limits.hospital.some((h) => h.field === field) ? [{ field }] : [])) }),
    onSuccess: () => { refreshStay(qc); toast('Limits saved'); setEdit(false); setReason('') },
  })
  return (
    <div className="space-y-6 text-sm">
      <section><div className="mb-2 flex flex-wrap items-center gap-3"><h2 className="mr-auto font-semibold">Limits for this patient</h2>{v.may.decide && !edit && <Button size="sm" variant="ghost" onClick={() => { setF(start()); setEdit(true) }}>Change the limits</Button>}</div>
        {!edit ? (v.limits.inForce.length ? <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{v.limits.inForce.map((l) => { const d = FIELD.get(l.field)!; return <li key={l.field} className="flex flex-wrap items-center gap-x-3 px-4 py-2.5"><span className="mr-auto font-medium">{d.label}</span><span className="tabular-nums">{[l.low !== undefined && `below ${l.low}`, l.high !== undefined && `above ${l.high}`].filter(Boolean).join(' or ')} {d.unit}</span>{l.urgent && <Pill className="bg-red-100 text-red-800">Tells everyone at once</Pill>}<span className="w-28 text-right text-xs text-muted">{own.has(l.field) ? 'For this patient' : 'Hospital’s own'}</span></li> })}</ul>
          : <p className="rounded-2xl bg-surface px-4 py-6 text-center text-muted">No limits are set, so no reading raises an alert here. {v.may.decide ? 'Set them for this patient.' : 'A doctor sets them.'}</p>)
          : <form className="space-y-4 rounded-2xl bg-surface p-4" onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 3 && !save.isPending) save.mutate() }}>
            {GROUPS.map((g) => { const list = LIMIT_FIELDS.filter((x) => x.group === g.key && (x.key !== 'sedation' || v.settings.sedation)); return list.length ? <fieldset key={g.key}><legend className="mb-1 text-xs font-semibold text-muted">{g.label}</legend><div className="grid gap-x-8 xl:grid-cols-2">{list.map((d) => { const x = row(d.key), set = (p: Partial<typeof x>) => setF((o) => ({ ...o, [d.key]: { ...x, ...p } })); return <div key={d.key} className="flex items-center gap-2 border-b border-line py-1.5"><span className="mr-auto min-w-0 truncate" title={d.label}>{d.key === 'sedation' ? v.settings.sedation!.name : d.label} <span className="text-xs text-muted">{d.unit}</span></span><input className={`${inputCls} !w-20 !px-2 !py-1.5`} inputMode="decimal" aria-label={`${d.label}: alert below`} placeholder="below" value={x.low} onChange={(e) => set({ low: numeric(e.target.value) })} /><input className={`${inputCls} !w-20 !px-2 !py-1.5`} inputMode="decimal" aria-label={`${d.label}: alert above`} placeholder="above" value={x.high} onChange={(e) => set({ high: numeric(e.target.value) })} /><label className="flex items-center gap-1.5 text-xs" title="Everyone on the ward is told at once"><input type="checkbox" className="size-4 accent-brand-700" checked={x.urgent} onChange={(e) => set({ urgent: e.target.checked })} />all</label></div> })}</div></fieldset> : null })}
            <p className="text-xs text-muted">“All” tells everyone on the ward at once instead of the patient’s doctor first. Swasthya supplies no limits: they are your decision.</p>
            <Field label="Why these limits?" required><input className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Septic shock, MAP aim 65" /></Field>
            <Problem error={save.error} />
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setEdit(false)}>Cancel</Button><Button type="submit" disabled={reason.trim().length < 3 || save.isPending}>{save.isPending ? 'Saving…' : 'Save the limits'}</Button></div>
          </form>}
        {v.limits.own && !edit && <p className="mt-2 text-xs text-muted">Set by {v.limits.own.by}, {when(v.limits.own.at)}: {v.limits.own.reason}</p>}
        <p className="mt-1 text-xs text-muted">Alerts come from what is written on the chart, so they never replace the alarms of the monitor. After an answer, the same limit is quiet for {Math.round(v.settings.againMinutes / 6) / 10} hours.</p>
      </section>
      {past.length > 0 && <section><h2 className="mb-2 font-semibold">Who came, and what they did</h2><ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{past.map((a) => <li key={a.id} className="px-4 py-3"><p className="font-medium">{a.kind === 'LIMIT' ? (a.crossed ?? []).map((c) => `${FIELD.get(c.field)?.label} ${c.value}`).join(', ') : `Early-warning score ${a.score}`} <span className="font-normal text-muted">{when(a.since)}</span></p><p>{a.action}</p><p className="text-xs text-muted">{a.by}, {a.at && when(a.at)}</p></li>)}</ul></section>}
    </div>
  )
}
