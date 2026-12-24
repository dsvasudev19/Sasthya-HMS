import clsx from 'clsx'
import { CalendarPlus, ChevronDown, X } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject, type TextareaHTMLAttributes } from 'react'
import Floating from '../../components/Floating'
import { AlertNote, SafetyScope } from '../../components/Safety'
import { Button, inputCls } from '../../components/ui'
import { BLANK, diagnosisText, findDiagnoses, STARTER_TEMPLATES, under, type NoteTemplate } from '../../lib/clinicalTemplates'
import { fmtDate } from '../../lib/format'
import type { SafetyAlert } from '../../lib/safety'
import type { NoteVersion } from '../../lib/types'
import { asLine, followUpProblem, toCelsius, vitalProblem, VITALS, vitalsText, type Note, type RxLine, type VitalKey } from '../../lib/visitDraft'
import { AddMedicine, MedicineRows, RepeatButton, type NewLine } from './Medicines'
import { ManageShortcuts, SaveShortcut, useShortcuts, type Shortcut } from './shortcuts'

export const shortDay = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(new Date(iso).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })
/** Section of the note: a small heading, its actions on the right, and the boxes. */
export const Part = ({ title, action, children, id }: { title: string; action?: ReactNode; children: ReactNode; id?: string }) => (
  <section aria-label={title} id={id} className="scroll-mt-40"><div className="mb-1.5 flex min-h-8 flex-wrap items-center gap-2"><h2 className="mr-auto text-sm font-semibold">{title}</h2>{action}</div>{children}</section>
)

/** Grows with its text, so that nothing written is out of sight. Tab goes to the next blank of a template while there is one. */
export function NoteBox({ value, onChange, className, boxRef, ...p }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'> & { value: string; onChange: (v: string) => void; boxRef?: RefObject<HTMLTextAreaElement | null> }) {
  const own = useRef<HTMLTextAreaElement>(null), ref = boxRef ?? own
  useLayoutEffect(() => { const el = ref.current; if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px` } }, [value, ref])
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab' || e.shiftKey) return
    const at = e.currentTarget.value.indexOf(BLANK, e.currentTarget.selectionEnd)
    if (at >= 0) { e.preventDefault(); e.currentTarget.setSelectionRange(at, at + BLANK.length) }
  }
  return <textarea ref={ref} rows={2} className={clsx(inputCls, 'resize-none overflow-hidden leading-relaxed', className)} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={onKey} {...p} />
}

export function VitalBoxes({ vitals, onChange, last, disabled }: { vitals: Note['vitals']; onChange: (v: Note['vitals']) => void; last?: NoteVersion & { completedAt: string }; disabled?: boolean }) {
  const [left, setLeft] = useState<Partial<Record<VitalKey, true>>>({})
  const [converted, setConverted] = useState<string | null>(null)
  const before = vitalsText(last?.vitals), id = useId()
  const w = Number(vitals.weightKg), h = Number(vitals.heightCm || before.heightCm)
  const bmi = w > 0 && h > 0 && !vitalProblem('weightKg', vitals.weightKg) ? Math.round((w / (h / 100) ** 2) * 10) / 10 : null
  const blur = (key: VitalKey) => {
    setLeft((x) => ({ ...x, [key]: true }))
    if (key === 'tempC' && vitals.tempC) { const n = Number(vitals.tempC), c = toCelsius(n); setConverted(c !== n ? `${n} °F` : null); if (c !== n) onChange({ ...vitals, tempC: String(c) }) }
  }
  return (
    <div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {VITALS.map((v) => {
          const problem = left[v.key] ? vitalProblem(v.key, vitals[v.key]) : null
          return (
            <label key={v.key} className="text-xs text-muted">{v.label} <span>({v.unit})</span>
              <input className={clsx(inputCls, 'mt-1 !px-2.5 !py-2 tabular-nums text-ink', problem && '!border-red-400')} inputMode={v.key === 'bp' ? 'text' : 'decimal'} placeholder={v.key === 'bp' ? '120/80' : undefined} disabled={disabled} maxLength={v.key === 'bp' ? 9 : 6}
                aria-invalid={!!problem} aria-describedby={`${id}-${v.key}`} value={vitals[v.key] ?? ''} onBlur={() => blur(v.key)}
                onChange={(e) => { setLeft((x) => ({ ...x, [v.key]: undefined })); onChange({ ...vitals, [v.key]: e.target.value.replace(v.key === 'bp' ? /[^\d/ -]/g : /[^\d.]/g, '') }) }} />
              <span id={`${id}-${v.key}`} className={clsx('mt-0.5 block min-h-4', problem && 'text-red-600')} role={problem ? 'alert' : undefined}>{problem ?? (v.key === 'tempC' && converted ? `from ${converted}` : before[v.key] ? `was ${before[v.key]}` : '')}</span>
            </label>
          )
        })}
      </div>
      {(bmi !== null || (last && Object.keys(before).length > 0)) && <p className="text-xs text-muted">{[last && Object.keys(before).length > 0 && `Earlier values are from ${shortDay(last.completedAt)}.`, bmi !== null && `BMI ${bmi}${vitals.heightCm ? '' : ', with the earlier height'}.`].filter(Boolean).join(' ')}</p>}
    </div>
  )
}

const listOf = (d: string) => d.split(/;\s*|\n/).map((x) => x.trim()).filter(Boolean)
/** Diagnoses as a list: chosen from the common ones or typed in the doctor's own words. What stands in the box counts even without Enter. */
function DiagnosisBox({ value, onChange, last, inputRef, invalid }: { value: string; onChange: (v: string) => void; last?: string | null; inputRef: RefObject<HTMLInputElement | null>; invalid?: boolean }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const box = useRef<HTMLDivElement>(null), id = useId()
  const have = listOf(value), earlier = listOf(last ?? '').filter((x) => !have.includes(x))
  const t = q.trim().toLowerCase()
  const options = [...earlier.filter((x) => !t || x.toLowerCase().includes(t)).map((x) => ({ text: x, hint: 'Last visit' })), ...findDiagnoses(q).map((d) => ({ text: diagnosisText(d), hint: 'ICD-10-CM' })).filter((d) => !have.includes(d.text) && !earlier.includes(d.text))]
  const close = useCallback(() => { setOpen(false); setActive(-1) }, [])
  const add = (x: string) => { const v = x.trim().replace(/;/g, ','); if (v && !have.includes(v)) onChange([...have, v].join('; ')); setQ(''); close() }
  const onKey = (e: KeyboardEvent) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length) { e.preventDefault(); setOpen(true); setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : i < 0 ? 0 : -1) + options.length) % options.length) }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (options[active]) add(options[active].text); else if (q.trim()) add(q) }
    else if (e.key === 'Backspace' && !q && have.length) { e.preventDefault(); onChange(have.slice(0, -1).join('; ')); setQ(have[have.length - 1]!) }
    else if (e.key === 'Tab') close()
  }
  return (
    <>
      <div ref={box} onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); inputRef.current?.focus() } }} className={clsx('flex flex-wrap items-center gap-1.5 rounded-xl border bg-white px-2 py-1.5 transition focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100', invalid ? 'border-red-400' : 'border-line')}>
        {have.map((d, i) => <span key={d} className="flex max-w-full items-center gap-1 rounded-lg bg-surface py-1 pl-2.5 pr-1 text-sm font-medium ring-1 ring-line"><span className="min-w-0 break-words">{d}</span><button type="button" onClick={() => onChange(have.filter((_, j) => j !== i).join('; '))} aria-label={`Remove ${d}`} className="rounded p-1 text-muted outline-none hover:text-red-600 focus-visible:ring-2 focus-visible:ring-brand-300"><X size={13} /></button></span>)}
        <input ref={inputRef} role="combobox" aria-label="Diagnosis" aria-expanded={open && options.length > 0} aria-controls={id} aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined} aria-invalid={invalid} autoComplete="off" value={q} maxLength={200}
          onChange={(e) => { setQ(e.target.value); setActive(-1); setOpen(true) }} onFocus={() => { if (!have.length) setOpen(true) }} onClick={() => setOpen(true)} onBlur={() => { if (q.trim()) add(q); close() }} onKeyDown={onKey} placeholder={have.length ? 'Add another' : 'Type a diagnosis, such as hypertension or sore throat'} className="min-w-48 flex-1 bg-transparent px-1.5 py-1 text-sm outline-none placeholder:text-slate-400" />
      </div>
      <Floating anchor={box} open={open && options.length > 0} onClose={close}>
        <ul id={id} role="listbox" aria-label="Diagnoses">{options.map((o, i) => <li key={o.text} id={`${id}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); add(o.text) }} className={clsx('flex cursor-pointer items-baseline justify-between gap-3 rounded-lg px-2.5 py-2 text-sm', i === active && 'bg-brand-50')}><span>{o.text}</span><span className="shrink-0 text-xs text-muted">{o.hint}</span></li>)}</ul>
      </Floating>
    </>
  )
}

const inDays = (n: number) => new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10)
const SOON: [string, number][] = [['3 days', 3], ['1 week', 7], ['2 weeks', 14], ['1 month', 30], ['3 months', 90]]
function FollowUp({ value, onChange, onBook, booked }: { value: string; onChange: (v: string) => void; onBook?: () => void; booked?: string | null }) {
  const problem = followUpProblem(value)
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {SOON.map(([label, n]) => { const on = value === inDays(n); return <button key={n} type="button" aria-pressed={on} onClick={() => onChange(on ? '' : inDays(n))} className={clsx('min-h-9 rounded-lg px-3 text-sm outline-none ring-1 transition focus-visible:ring-4 focus-visible:ring-brand-200', on ? 'bg-brand-700 font-semibold text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface')}>{label}</button> })}
        <input type="date" aria-label="Follow-up date" className={clsx(inputCls, '!w-40 !py-1.5', problem && '!border-red-400')} min={inDays(0)} value={value} onChange={(e) => onChange(e.target.value)} />
        {value && <button type="button" onClick={() => onChange('')} className="rounded-lg px-2 py-1.5 text-sm text-muted outline-none hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200">Clear</button>}
        {onBook && !!value && !problem && <Button type="button" variant="ghost" size="sm" className="min-h-9" onClick={onBook}><CalendarPlus size={14} /> Book a time</Button>}
      </div>
      {problem ? <p role="alert" className="text-xs text-red-600">{problem}. It is not saved.</p> : <p className="text-xs text-muted">{value && `${new Date(`${value}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long' })}, ${fmtDate(`${value}T00:00:00`)}. `}{booked && `Next visit booked: ${booked}.`}</p>}
    </div>
  )
}

function Templates({ mine, onPick, onSave, onManage, button }: { mine: Shortcut[]; onPick: (t: NoteTemplate) => void; onSave: () => void; onManage: () => void; button: RefObject<HTMLButtonElement | null> }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useEffect(() => { if (open) requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()) }, [open])
  const move = (d: number) => { const all = Array.from(box.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? []); all[(all.indexOf(document.activeElement as HTMLElement) + d + all.length) % all.length]?.focus() }
  const item = 'block w-full rounded-lg px-2.5 py-2 text-left text-sm outline-none hover:bg-surface focus:bg-brand-50'
  const choose = (f: () => void) => { setOpen(false); f() }
  return (
    <>
      <Button ref={button} type="button" size="sm" variant="ghost" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>Templates <ChevronDown size={14} /></Button>
      <Floating anchor={button} open={open} onClose={close} minWidth={260} maxHeight={420}>
        <div ref={box} role="menu" aria-label="Note templates" onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); move(1) } else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) } else if (e.key === 'Tab') setOpen(false) }}>
          {mine.length > 0 && <p className="px-2.5 pb-1 pt-1.5 text-xs font-semibold text-muted">Yours</p>}
          {mine.map((s) => <button key={s.id} role="menuitem" type="button" className={item} onClick={() => choose(() => onPick({ name: s.name, ...(s.body as Omit<NoteTemplate, 'name'>) }))}>{s.name}</button>)}
          <p className="px-2.5 pb-1 pt-1.5 text-xs font-semibold text-muted">Questions to fill in</p>
          {STARTER_TEMPLATES.map((s) => <button key={s.name} role="menuitem" type="button" className={item} onClick={() => choose(() => onPick(s))}>{s.name}</button>)}
          <div className="mt-1 border-t border-line pt-1"><button role="menuitem" type="button" className={item} onClick={() => choose(onSave)}>Save this note as a template…</button><button role="menuitem" type="button" className={item} onClick={() => choose(onManage)}>Change your templates and sets…</button></div>
        </div>
      </Floating>
    </>
  )
}

export interface NoteRefs { complaints: RefObject<HTMLTextAreaElement | null>; diagnosis: RefObject<HTMLInputElement | null>; medicine: RefObject<HTMLInputElement | null>; templates: RefObject<HTMLButtonElement | null> }
interface Undo { text: string; before: Note; after: Note }

/** Everything a doctor writes in one visit, on one page. Used for the draft and for correcting a signed note. */
export default function NoteEditor({ note, set, history, alerts, rules, safetyDown, onBook, booked, missing, focus, tests }: {
  note: Note; set: (p: Partial<Note>) => void; history: (NoteVersion & { completedAt: string })[]; alerts: SafetyAlert[]; rules?: number; safetyDown?: boolean; onBook?: () => void; booked?: string | null
  /** The diagnosis box, once signing was tried without one. */ missing?: boolean; focus: NoteRefs; /** Lab tests, placed after the medicines. */ tests?: ReactNode
}) {
  const shortcuts = useShortcuts(true)
  const [undo, setUndo] = useState<Undo | null>(null)
  const [saving, setSaving] = useState<{ kind: Shortcut['kind']; line?: RxLine } | null>(null)
  const [managing, setManaging] = useState(false)
  const focusDose = useRef<string | null>(null)
  const last = history[0], lastRx = history.find((h) => h.items.length > 0)
  const latest = useRef(note)
  latest.current = note
  // Offered until something it brought in is edited: after that, going back would throw away new words.
  const canUndo = undo && (Object.keys(undo.after) as (keyof Note)[]).every((k) => undo.after[k] === undo.before[k] || undo.after[k] === note[k])
  const put = (text: string, p: Partial<Note>) => { const before = latest.current; setUndo({ text, before, after: { ...before, ...p } }); set(p) }

  const template = (t: NoteTemplate) => {
    const p: Partial<Note> = {}
    for (const k of ['complaints', 'findings', 'advice'] as const) if (t[k]) p[k] = under(note[k], t[k])
    if (t.diagnosis) p.diagnosis = [...new Set([...listOf(note.diagnosis), ...listOf(t.diagnosis)])].join('; ')
    if (t.followUpDays && !note.followUpOn) p.followUpOn = inDays(t.followUpDays)
    put(`Template “${t.name}” added under what you had written.`, p)
    requestAnimationFrame(() => { const el = focus.complaints.current; if (!el) return; el.focus(); const at = el.value.indexOf(BLANK, t.complaints ? el.value.length - t.complaints.length : 0); if (at >= 0) el.setSelectionRange(at, at + BLANK.length) })
  }
  const add = (lines: NewLine[], from?: string) => {
    const fresh = lines.map(asLine)
    if (from) put(`${from}: ${fresh.length} added.`, { items: [...note.items, ...fresh] })
    else set({ items: [...note.items, ...fresh] })
    if (fresh.length === 1 && !fresh[0]!.frequency) focusDose.current = fresh[0]!.key
  }
  const repeat = useCallback(() => {
    const now = latest.current
    if (!lastRx) return
    const names = new Set(now.items.map((i) => i.name.toLowerCase())), fresh = lastRx.items.filter((i) => !names.has(i.name.toLowerCase())).map(asLine)
    const dx = !now.diagnosis.trim() && lastRx.diagnosis ? { diagnosis: listOf(lastRx.diagnosis).join('; ') } : {}
    if (!fresh.length && !dx.diagnosis) return
    const before = now, p = { items: [...now.items, ...fresh], ...dx }
    setUndo({ text: `Repeated from ${shortDay(lastRx.completedAt)}: ${[dx.diagnosis && 'diagnosis', fresh.length && `${fresh.length} medicine${fresh.length > 1 ? 's' : ''}`].filter(Boolean).join(' and ')}. Check each line.`, before, after: { ...before, ...p } })
    set(p)
    focus.medicine.current?.focus()
  }, [lastRx, set, focus.medicine])
  // Alt with a letter reaches each part without the mouse. `code` is the key itself, whatever Alt makes of it on this keyboard.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || document.querySelector('[role=dialog]')) return
      const to = { KeyM: focus.medicine, KeyG: focus.diagnosis, KeyC: focus.complaints }[e.code as 'KeyM']
      if (to) { e.preventDefault(); to.current?.focus() } else if (e.code === 'KeyR') { e.preventDefault(); repeat() } else if (e.code === 'KeyT') { e.preventDefault(); focus.templates.current?.click() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focus, repeat])

  const general = alerts.filter((a) => a.lines.length === 0)
  const lastLabel = lastRx ? shortDay(lastRx.completedAt) : ''
  return (
    <div className="space-y-5">
      <Part title="Vitals"><VitalBoxes vitals={note.vitals} onChange={(vitals) => set({ vitals })} last={history.find((h) => h.vitals && Object.keys(h.vitals).length > 0)} /></Part>

      {undo && canUndo && <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl bg-surface px-3 py-2 text-sm ring-1 ring-line"><span className="mr-auto">{undo.text}</span><Button type="button" size="sm" variant="quiet" onClick={() => { set(Object.fromEntries((Object.keys(undo.before) as (keyof Note)[]).filter((k) => undo.after[k] !== undo.before[k]).map((k) => [k, undo.before[k]]))); setUndo(null) }}>Undo</Button><button type="button" onClick={() => setUndo(null)} aria-label="Close this message" className="rounded p-1 text-muted hover:text-ink"><X size={14} /></button></div>}

      <Part title="Complaints and findings" action={<Templates button={focus.templates} mine={shortcuts.data?.shortcuts.filter((s) => s.kind === 'NOTE') ?? []} onPick={template} onSave={() => setSaving({ kind: 'NOTE' })} onManage={() => setManaging(true)} />}>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block text-xs text-muted">What the patient says<NoteBox boxRef={focus.complaints} className="mt-1 min-h-18 text-ink" maxLength={2000} value={note.complaints} onChange={(complaints) => set({ complaints })} /></label>
          <label className="block text-xs text-muted">What you find on examination<NoteBox className="mt-1 min-h-18 text-ink" maxLength={4000} value={note.findings} onChange={(findings) => set({ findings })} /></label>
        </div>
      </Part>

      <Part title="Diagnosis"><DiagnosisBox inputRef={focus.diagnosis} value={note.diagnosis} onChange={(diagnosis) => set({ diagnosis })} last={last?.diagnosis} invalid={missing && !note.diagnosis.trim()} />{missing && !note.diagnosis.trim() && <p role="alert" className="mt-1 text-xs text-red-600">Add a diagnosis before you sign.</p>}</Part>

      <Part title="Prescription" action={<>
        {lastRx && <RepeatButton label={`Repeat ${lastLabel}`} onClick={repeat} />}
        {note.items.length > 1 && <Button type="button" size="sm" variant="quiet" onClick={() => setSaving({ kind: 'SET' })}>Save as a set</Button>}
      </>}>
        <div className="@container space-y-2">
          <MedicineRows lines={note.items} alerts={alerts} onChange={(items) => { if (items.length < note.items.length) put(`${note.items.find((i) => !items.includes(i))?.name ?? 'The medicine'} removed.`, { items }); else set({ items }) }} onDone={() => focus.medicine.current?.focus()} onFavourite={(line) => setSaving({ kind: 'MEDICINE', line })} focusDose={focusDose} />
          <AddMedicine inputRef={focus.medicine} onAdd={add} shortcuts={shortcuts.data} last={lastRx ? { label: lastLabel, items: lastRx.items } : null} taken={note.items.map((i) => i.name.trim().toLowerCase())} />
          {safetyDown && note.items.length > 0 && <p role="alert" className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">The safety check is not answering, so nothing here has been compared with the allergies. It runs again when you sign.</p>}
          {general.length > 0 && <GeneralAlerts alerts={general} />}
          {rules !== undefined && note.items.length > 0 && <SafetyScope rules={rules} />}
        </div>
      </Part>

      {tests}

      <Part title="Advice"><NoteBox aria-label="Advice" maxLength={2000} value={note.advice} onChange={(advice) => set({ advice })} placeholder="What the patient should do, and when to come back early" /></Part>
      <Part title="Follow-up"><FollowUp value={note.followUpOn} onChange={(followUpOn) => set({ followUpOn })} onBook={onBook} booked={booked} /></Part>

      {saving && <SaveShortcut kind={saving.kind} line={saving.line} note={note} onClose={() => setSaving(null)} />}
      {managing && <ManageShortcuts onClose={() => setManaging(false)} />}
    </div>
  )
}

function GeneralAlerts({ alerts }: { alerts: SafetyAlert[] }) {
  return <div className="space-y-1.5">{alerts.map((a) => <AlertNote key={a.key} alert={a} />)}</div>
}
