import { courseQuantity, type ExtraValue } from '@hms/contracts'
import { useSyncExternalStore } from 'react'
import { toast } from '../components/ui'
import { api, ApiError } from './api'
import type { Consultation, RxItem, Vitals } from './types'

/**
 * The note a doctor is writing. It is kept here, outside the page, so that it goes on being saved after the page is left, survives a dropped
 * connection and a locked screen, and is still there when the visit is opened again. In memory only and for one person: it holds patient data.
 */

export interface RxLine extends RxItem { key: string; form?: string | null; /** The person typed the number; it no longer follows the dose. */ byHand?: boolean }
export type VitalKey = 'bp' | 'pulse' | 'tempC' | 'spo2' | 'weightKg' | 'heightCm'
export interface Note { complaints: string; findings: string; diagnosis: string; advice: string; followUpOn: string; vitals: Partial<Record<VitalKey, string>>; items: RxLine[]; /** Fields the hospital added, by id, as typed or chosen. */ extra: Record<string, string> }
export type NoteField = keyof Note
export const FIELD_LABEL: Record<NoteField, string> = { complaints: 'Complaints', findings: 'Findings', diagnosis: 'Diagnosis', advice: 'Advice', followUpOn: 'Follow-up date', vitals: 'Vitals', items: 'Medicines', extra: 'Speciality fields' }
const FIELDS = Object.keys(FIELD_LABEL) as NoteField[]

export const newKey = () => crypto.randomUUID()
export const EMPTY: Note = { complaints: '', findings: '', diagnosis: '', advice: '', followUpOn: '', vitals: {}, items: [], extra: {} }

// ── vitals as typed ──

export const VITALS: { key: VitalKey; label: string; unit: string; min: number; max: number }[] = [
  { key: 'bp', label: 'BP', unit: 'mmHg', min: 0, max: 0 }, { key: 'pulse', label: 'Pulse', unit: '/min', min: 20, max: 250 }, { key: 'tempC', label: 'Temp', unit: '°C', min: 30, max: 45 },
  { key: 'spo2', label: 'SpO₂', unit: '%', min: 30, max: 100 }, { key: 'weightKg', label: 'Weight', unit: 'kg', min: 0.3, max: 400 }, { key: 'heightCm', label: 'Height', unit: 'cm', min: 20, max: 260 },
]
const BP = /^(\d{2,3})\s*[/\-\s]\s*(\d{2,3})$/
/** Many thermometers here read Fahrenheit. Nothing a person can survive is the same number on both scales, so the number says which one it is. */
export const toCelsius = (v: number) => (v >= 86 && v <= 113 ? Math.round(((v - 32) * 50) / 9) / 10 : v)
export function vitalProblem(key: VitalKey, text: string | undefined): string | null {
  const t = text?.trim()
  if (!t) return null
  if (key === 'bp') {
    const m = BP.exec(t)
    if (!m) return 'Write it as 120/80'
    const [hi, lo] = [Number(m[1]), Number(m[2])]
    return hi < 40 || hi > 300 || lo < 20 || lo > 200 ? 'Check this reading' : hi <= lo ? 'The first number must be the higher one' : null
  }
  const d = VITALS.find((v) => v.key === key)!, n = key === 'tempC' ? toCelsius(Number(t)) : Number(t)
  return Number.isNaN(n) || n < d.min || n > d.max ? `Between ${d.min} and ${d.max}${key === 'tempC' ? ' °C' : ''}` : null
}
export const vitalsText = (v: Vitals | null | undefined): Note['vitals'] => ({
  ...(v?.bpSystolic || v?.bpDiastolic ? { bp: `${v.bpSystolic ?? '?'}/${v.bpDiastolic ?? '?'}` } : {}),
  ...Object.fromEntries((['pulse', 'tempC', 'spo2', 'weightKg', 'heightCm'] as const).filter((k) => v?.[k] !== undefined && v[k] !== null).map((k) => [k, String(v![k])])),
})
/** The readings that differ from what the server has, as the server wants them. One that cannot be right is left out and stays on screen. */
export function vitalsOut(now: Note['vitals'], had: Note['vitals']): Record<string, number | null> {
  const out: Record<string, number | null> = {}
  for (const { key } of VITALS) {
    const t = now[key]?.trim() ?? ''
    if (t === (had[key] ?? '') || vitalProblem(key, t)) continue
    if (key === 'bp') { const m = BP.exec(t); out['bpSystolic'] = m ? Number(m[1]) : null; out['bpDiastolic'] = m ? Number(m[2]) : null }
    else out[key] = t === '' ? null : key === 'tempC' ? toCelsius(Number(t)) : Number(t)
  }
  return out
}

// ── fields the hospital added ──

/** The fields as the hospital defines them now. The page puts them here, so that a draft knows which answers are numbers and which cannot be right. */
export interface FieldDef { id: string; specialty: string; label: string; kind: 'NUMBER' | 'CHOICE' | 'TEXT' | 'DATE'; unit: string | null; options: string[]; min: number | null; max: number | null; position: number; active: boolean }
let defs = new Map<string, FieldDef>()
export const knowFields = (all: FieldDef[]) => { defs = new Map(all.map((f) => [f.id, f])) }
export function extraProblem(f: FieldDef, text: string | undefined): string | null {
  const t = text?.trim()
  if (!t || f.kind !== 'NUMBER') return null
  const n = Number(t)
  if (Number.isNaN(n)) return 'Enter a number'
  return (f.min !== null && n < f.min) || (f.max !== null && n > f.max) ? (f.min === null ? `At most ${f.max}` : f.max === null ? `At least ${f.min}` : `Between ${f.min} and ${f.max}`) : null
}
export const extraIn = (e: ExtraValue[] | null | undefined): Record<string, string> => Object.fromEntries((e ?? []).map((x) => [x.id, String(x.value)]))
/** What differs, as the server wants it. An answer that cannot be right stays on screen and is not sent. */
function extraOut(now: Note['extra'], had: Note['extra']): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {}
  for (const id of new Set([...Object.keys(now), ...Object.keys(had)])) {
    const t = now[id]?.trim() ?? '', f = defs.get(id)
    if (t === (had[id] ?? '') || (f && extraProblem(f, t))) continue
    out[id] = t === '' ? null : f?.kind === 'NUMBER' ? Number(t) : t
  }
  return out
}
const sameExtra = (a: Note['extra'], b: Note['extra']) => [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => (a[k]?.trim() ?? '') === (b[k]?.trim() ?? ''))

// ── the note against the server's ──

export const lineOut = (i: RxItem) => ({ medicineId: i.medicineId ?? undefined, name: i.name.trim(), dose: i.dose?.trim() || undefined, frequency: i.frequency?.trim() || undefined, durationDays: i.durationDays || undefined, instructions: i.instructions?.trim() || undefined, quantity: i.quantity || 1 })
const same = (f: NoteField, a: Note, b: Note) => (f === 'extra' ? sameExtra(a.extra, b.extra) : f === 'items' ? JSON.stringify(a.items.map(lineOut)) === JSON.stringify(b.items.map(lineOut)) : f === 'vitals' ? VITALS.every(({ key }) => (a.vitals[key]?.trim() ?? '') === (b.vitals[key] ?? '')) : (a[f] as string).trim() === (b[f] as string).trim())
/** A line from anywhere (the server, a favourite, an earlier visit) as one to edit here. Its number follows the dose as long as it is what the dose gives. */
export const asLine = (i: RxItem & { form?: string | null }): RxLine => { const q = courseQuantity(i, i.form); return { ...i, key: newKey(), byHand: q === null ? i.quantity > 1 : q !== i.quantity } }
export const toNote = (c: Pick<Consultation, 'complaints' | 'findings' | 'diagnosis' | 'advice' | 'followUpOn' | 'vitals' | 'items' | 'extra'> | null): Note =>
  c ? { complaints: c.complaints ?? '', findings: c.findings ?? '', diagnosis: c.diagnosis ?? '', advice: c.advice ?? '', followUpOn: c.followUpOn?.slice(0, 10) ?? '', vitals: vitalsText(c.vitals), items: c.items.map(asLine), extra: extraIn(c.extra) } : EMPTY
/** Today in India, where the hospital is. */
const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)
export const followUpProblem = (d: string) => (!d ? null : d < today() ? 'That day has passed' : d > new Date(Date.now() + 730 * 86_400_000).toISOString().slice(0, 10) ? 'That is more than two years away' : null)

/** What is changed, and can be sent. */
export function changes(note: Note, base: Note): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of ['complaints', 'findings', 'diagnosis', 'advice'] as const) if (!same(f, note, base)) out[f] = note[f]
  const v = vitalsOut(note.vitals, base.vitals)
  if (Object.keys(v).length) out['vitals'] = v
  const x = extraOut(note.extra, base.extra)
  if (Object.keys(x).length) out['extra'] = x
  if (!same('followUpOn', note, base) && !followUpProblem(note.followUpOn)) out['followUpOn'] = note.followUpOn || null
  if (!same('items', note, base)) out['items'] = note.items.map(lineOut)
  return out
}

export type SaveStatus = 'clean' | 'dirty' | 'saving' | 'failed' | 'refused' | 'conflict'
export interface Clash { by: string; at: string | null; theirs: Note; fields: NoteField[] }
export interface DraftState { note: Note; status: SaveStatus; savedAt: string | null; problem: string | null; clash: Clash | null }

const QUIET = 1000, LONGEST = 8000, RETRY = [3000, 6000, 12_000, 30_000]

export class VisitDraft {
  state: DraftState = { note: EMPTY, status: 'clean', savedAt: null, problem: null, clash: null }
  /** Set while the visit is on screen. A draft with nothing left to send is forgotten once it is not. */
  shown = 0
  rev = 0
  private base: Note = EMPTY
  private ready = false
  private heard = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private since = 0
  private tries = 0
  private running: Promise<void> | null = null
  readonly id: string
  readonly who: string
  constructor(id: string, who: string) { this.id = id; this.who = who }

  subscribe = (f: () => void) => { this.heard.add(f); return () => { this.heard.delete(f) } }
  private put(p: Partial<DraftState>) { this.state = { ...this.state, ...p }; this.heard.forEach((f) => f()) }

  /** What the server has. Words typed here and not saved yet stay; everything else follows the server. `suggest` fills an empty note without counting as typed. */
  load(c: Consultation | null, suggest: Partial<Note> = {}) {
    if (this.running || this.state.status === 'conflict') return
    const theirs = toNote(c)
    if (!this.ready) {
      this.ready = true; this.base = theirs; this.rev = c?.draftRev ?? 0
      this.put({ note: c?.draftRev ? theirs : { ...theirs, ...suggest }, savedAt: c?.savedAt ?? null, status: 'clean' })
      return
    }
    if (c) this.take(c, theirs)
  }

  /** Lays the server's version under what was typed here. Only a field that both changed, to different things, is a question. */
  private take(c: Consultation, theirs = toNote(c)) {
    const { note } = this.state, fields: NoteField[] = []
    const next = { ...note }
    for (const f of FIELDS) {
      if (f === 'vitals') {
        const v = { ...note.vitals }
        for (const { key } of VITALS) {
          const mine = note.vitals[key]?.trim() ?? '', was = this.base.vitals[key] ?? '', now = theirs.vitals[key] ?? ''
          if (mine === was) { if (now) v[key] = now; else delete v[key] } else if (now !== was && now !== mine && !fields.includes('vitals')) fields.push('vitals')
        }
        next.vitals = v
      } else if (same(f, note, this.base)) { if (!same(f, note, theirs)) Object.assign(next, { [f]: theirs[f] }) }
      else if (!same(f, theirs, this.base) && !same(f, theirs, note)) fields.push(f)
    }
    this.base = theirs; this.rev = c.draftRev
    if (fields.length) this.put({ note: next, status: 'conflict', problem: null, clash: { by: c.savedByName ?? 'Someone else', at: c.savedAt, theirs, fields } })
    else this.put({ note: next, savedAt: c.savedAt, clash: null })
  }

  set(p: Partial<Note>) {
    this.put({ note: { ...this.state.note, ...p }, ...(this.state.status === 'conflict' || this.state.status === 'refused' ? {} : { status: 'dirty' as const }) })
    this.soon()
  }

  /** The answer to a clash, field by field: 'mine', 'theirs', or both for words. */
  settle(pick: Partial<Record<NoteField, 'mine' | 'theirs' | 'both'>>) {
    const c = this.state.clash
    if (!c) return
    const note = { ...this.state.note }
    for (const f of c.fields) {
      if (pick[f] === 'theirs') Object.assign(note, { [f]: c.theirs[f] })
      if (pick[f] === 'both' && typeof note[f] === 'string') Object.assign(note, { [f]: `${c.theirs[f] as string}\n${note[f] as string}` })
    }
    this.put({ note, clash: null, status: 'dirty' })
    void this.flush()
  }

  /** Throws away what was not saved. */
  discard() { this.stop(); this.tries = 0; this.put({ note: this.base, status: 'clean', problem: null, clash: null }) }

  private stop() { if (this.timer) clearTimeout(this.timer); this.timer = null }
  private soon(wait = QUIET) {
    if (this.state.status === 'conflict' || this.state.status === 'refused') return
    const now = Date.now()
    if (!this.timer && !this.since) this.since = now
    this.stop()
    this.timer = setTimeout(() => { this.timer = null; void this.save() }, Math.max(0, Math.min(wait, this.since + LONGEST - now)))
  }

  /** Saves now whatever is waiting. True when the server has everything that can be saved. */
  async flush(): Promise<boolean> {
    // Opening a visit saves nothing: what the desk wrote as the reason is only offered until the doctor writes something.
    if (this.state.status === 'clean') return true
    this.stop()
    if (this.running) await this.running
    if (this.state.status !== 'conflict' && this.state.status !== 'refused' && Object.keys(changes(this.state.note, this.base)).length) await this.save()
    return this.settled
  }
  /** Nothing typed here is waiting to be saved. */
  get settled() { return this.state.status === 'clean' || (this.state.status === 'dirty' && !Object.keys(changes(this.state.note, this.base)).length) }

  private save(): Promise<void> {
    this.running ??= this.send().finally(() => { this.running = null; if (this.state.status === 'dirty') this.soon(); this.tidy() })
    return this.running
  }
  private async send() {
    this.since = 0
    const sent = this.state.note, body = changes(sent, this.base)
    if (!Object.keys(body).length) { this.put({ status: 'clean', problem: null }); return }
    this.put({ status: 'saving' })
    try {
      const c = await api<Consultation>(`/appointments/${this.id}/consultation`, { method: 'PUT', body: JSON.stringify({ ...body, expectedRev: this.rev }), signal: AbortSignal.timeout(20_000) })
      this.tries = 0; this.rev = c.draftRev
      const before = this.state.note
      this.base = { ...toNote(c), items: body['items'] ? sent.items : this.base.items }
      // A nurse's reading that came in meanwhile shows up in the boxes nobody touched.
      const vitals = { ...before.vitals }
      for (const { key } of VITALS) if ((before.vitals[key] ?? '') === (sent.vitals[key] ?? '') && !vitalProblem(key, before.vitals[key])) { const now = this.base.vitals[key]; if (now) vitals[key] = now; else delete vitals[key] }
      const note = { ...before, vitals }
      this.put({ note, savedAt: c.savedAt, problem: null, status: Object.keys(changes(note, this.base)).length ? 'dirty' : 'clean' })
    } catch (e) {
      const err = e as ApiError
      if (err instanceof ApiError && err.code === 'DRAFT_CHANGED') { this.take(err.body!['saved'] as Consultation); if (this.state.status !== 'conflict') this.put({ status: 'dirty' }); return }
      // No answer, a busy server or a locked screen: it is kept here and sent again. A clear no is said, and waits for the person.
      const later = !(err instanceof ApiError) || err.status >= 500 || [401, 408, 429].includes(err.status)
      this.put({ status: later ? 'failed' : 'refused', problem: err instanceof ApiError && err.status < 500 && err.status !== 401 ? err.message : null })
      if (later) { const wait = RETRY[Math.min(this.tries++, RETRY.length - 1)]!; this.stop(); this.timer = setTimeout(() => { this.timer = null; void this.save() }, wait) }
    }
  }
  /** Tries again at once: the line came back, the screen was unlocked, or the person pressed the button. */
  again() { if (this.state.status === 'failed') { this.stop(); void this.save() } else if (this.state.status === 'refused') { this.put({ status: 'dirty' }); void this.flush() } }

  enter() { this.shown++; return () => { this.shown--; void this.flush().then(() => { if (!this.settled && !this.shown) toast('Your notes for this visit are not saved yet. They are kept here and sent as soon as possible. Do not close this tab.', 'bad') }) } }
  private tidy() { if (!this.shown && this.settled) drafts.delete(this.id) }
}

const drafts = new Map<string, VisitDraft>()
let user: string | null = null
/** Notes belong to the person who typed them. Nobody else signing in here gets them, or sends them under their own name. */
export const draftUser = (id: string | null) => { if (user !== id) { user = id; drafts.clear() } }
export function visitDraft(id: string): VisitDraft {
  let d = drafts.get(id)
  if (!d) { d = new VisitDraft(id, user ?? ''); drafts.set(id, d) }
  return d
}
export const useVisitDraft = (d: VisitDraft) => useSyncExternalStore(d.subscribe, () => d.state)
const open = () => [...drafts.values()].filter((d) => !d.settled)
/** Saves everything that waits, for a few seconds at most. True when nothing is left. */
export async function flushDrafts(ms = 3000): Promise<boolean> {
  await Promise.race([Promise.all(open().map((d) => d.flush())), new Promise((r) => setTimeout(r, ms))])
  return open().length === 0
}
/** After signing in again on a locked screen. */
export const resumeDrafts = () => drafts.forEach((d) => d.again())
window.addEventListener('online', () => drafts.forEach((d) => d.again()))
window.addEventListener('beforeunload', (e) => { if (open().length) { e.preventDefault(); void flushDrafts() } })
