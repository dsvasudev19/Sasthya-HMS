import clsx from 'clsx'
import { AlertOctagon, AlertTriangle, CircleHelp, Info, Pencil, ShieldCheck } from 'lucide-react'
import type { ReactNode } from 'react'
import { fmtDate } from '../lib/format'
import { OVERRIDE_REASONS, type OverrideReason } from '@hms/contracts'
import { ranked, reasonOk, type AllergyItem, type AllergyStatus, type Answers, type PrescriberReason, type Reasoned, type ReasonedAnswers, type SafetyAlert } from '../lib/safety'
import { Button, inputCls } from './ui'

const said = (a: AllergyItem) => [a.reaction, a.severity?.toLowerCase()].filter(Boolean).join(', ')

/** Whether the patient has allergies, said in a way that "nobody asked" can never be read as "none". */
export function AllergyLine({ status, allergies, className }: { status?: AllergyStatus; allergies: string[]; className?: string }) {
  if (allergies.length) return <p className={clsx('flex items-center gap-1.5 font-semibold text-red-700', className)}><AlertTriangle size={14} className="shrink-0" /> Allergic to {allergies.join(', ')}</p>
  if (status === 'NONE_KNOWN') return <p className={clsx('flex items-center gap-1.5 font-medium text-brand-700', className)}><ShieldCheck size={14} className="shrink-0" /> No known allergies</p>
  return <p className={clsx('flex items-center gap-1.5 font-semibold text-amber-700', className)}><CircleHelp size={14} className="shrink-0" /> Allergy status not recorded</p>
}

/** The full card: each allergy with its reaction, who confirmed it and when, and a way to change it. */
export function AllergyCard({ info, onEdit, children }: { info: { status: AllergyStatus; allergies: AllergyItem[]; confirmedAt: string | null; confirmedBy: string | null }; onEdit?: () => void; children?: ReactNode }) {
  const listed = info.allergies.length > 0
  const tone = listed ? 'bg-red-50 ring-red-200' : info.status === 'NONE_KNOWN' ? 'bg-surface ring-line' : 'bg-amber-50 ring-amber-200'
  return (
    <section aria-label="Allergies" className={clsx('flex items-start gap-3 rounded-2xl p-4 text-sm ring-1', tone)}>
      <div className="min-w-0 flex-1 space-y-1">
        <AllergyLine status={info.status} allergies={info.allergies.map((a) => (said(a) ? `${a.text} (${said(a)})` : a.text))} />
        {info.allergies.some((a) => !a.recognised) && <p className="text-xs text-amber-800">{info.allergies.filter((a) => !a.recognised).map((a) => `“${a.text}”`).join(', ')} cannot be checked automatically. Pick a listed name if one fits.</p>}
        {info.status === 'NOT_RECORDED' && <p className="text-xs text-amber-800">Ask the patient, then record allergies or confirm there are none known.</p>}
        {info.status !== 'NOT_RECORDED' && (info.confirmedBy || info.confirmedAt) && <p className="text-xs text-muted">Confirmed{info.confirmedBy ? ` by ${info.confirmedBy}` : ''}{info.confirmedAt ? ` on ${fmtDate(info.confirmedAt)}` : ''}</p>}
        {children}
      </div>
      {onEdit && <Button variant="ghost" className="shrink-0 !px-3 !py-2" onClick={onEdit}><Pencil size={14} /> {info.status === 'NOT_RECORDED' ? 'Record' : 'Edit'}</Button>}
    </section>
  )
}

const LOOK = {
  STOP: { box: 'bg-red-50 ring-red-300', text: 'text-red-700', icon: AlertOctagon },
  CHECK: { box: 'bg-amber-50 ring-amber-200', text: 'text-amber-800', icon: AlertTriangle },
  INFO: { box: 'bg-surface ring-line', text: 'text-muted', icon: Info },
} as const

/** One alert in a line or two, for beside a medicine while it is being written. */
export function AlertNote({ alert }: { alert: SafetyAlert }) {
  const L = LOOK[alert.level]
  return <p className={clsx('flex items-start gap-1.5 rounded-lg px-2.5 py-2 text-xs ring-1', L.box, L.text)}><L.icon size={14} className="mt-px shrink-0" /><span><b>{alert.title}.</b> {alert.detail}</span></p>
}

/** The alerts with room to answer each: a reason for a red one, a tick for an amber one. */
export function AlertAnswers({ alerts, answers, onAnswer, prescriber = [], checkLabel = 'I have checked this', autoFocus }: { alerts: SafetyAlert[]; answers: Answers; onAnswer: (key: string, value: string | undefined) => void; prescriber?: PrescriberReason[]; checkLabel?: string; autoFocus?: boolean }) {
  const first = alerts.find((a) => a.level === 'STOP')?.key
  return (
    <ul className="space-y-3">
      {alerts.map((a) => {
        const L = LOOK[a.level]
        const before = prescriber.find((p) => p.key === a.key)
        const value = answers[a.key]
        return (
          <li key={a.key} className={clsx('space-y-2 rounded-xl p-3 text-sm ring-1', L.box)}>
            <p className={clsx('flex items-start gap-2 font-semibold', L.text)}><L.icon size={16} className="mt-0.5 shrink-0" /> {a.title}</p>
            <p className="text-xs">{a.detail}</p>
            {a.source && <p className="text-xs text-muted">Source: {a.source}</p>}
            {before && <p className="rounded-lg bg-white px-2.5 py-2 text-xs ring-1 ring-line"><b>{before.by ? `${before.by} went ahead` : 'The doctor went ahead'}</b>{before.reason ? `: “${before.reason}”` : ' after checking this.'}</p>}
            {a.level === 'STOP' && (
              <label className="block text-xs font-medium">Reason for going ahead
                <textarea autoFocus={autoFocus && a.key === first} className={clsx(inputCls, 'mt-1 min-h-16')} maxLength={500} value={value ?? ''} aria-invalid={!!value && !reasonOk(value)} onChange={(e) => onAnswer(a.key, e.target.value || undefined)} />
                {!!value && !reasonOk(value) && <span className="mt-1 block text-red-600">A few more words, please (at least 10 letters).</span>}
              </label>
            )}
            {a.level === 'CHECK' && <label className="flex min-h-10 items-center gap-2 text-xs font-semibold"><input type="checkbox" className="size-4" checked={value !== undefined} onChange={(e) => onAnswer(a.key, e.target.checked ? '' : undefined)} /> {checkLabel}</label>}
          </li>
        )
      })}
    </ul>
  )
}

/** Reasons that can apply to this alert: an allergy is not answered with "the combination is intended". */
const reasonsFor = (a: SafetyAlert): OverrideReason[] => (a.kind.startsWith('ALLERGY') ? ['TOLERATED', 'NOT_ALLERGY', 'BENEFIT', 'NO_ALTERNATIVE', 'OTHER'] : ['INTENDED', 'TOLERATED', 'BENEFIT', 'NO_ALTERNATIVE', 'OTHER'])
/** The same medicine still running from an earlier visit: at a follow-up that is the usual case, so one tick answers for all of them. */
export const continues = (a: SafetyAlert) => a.level === 'CHECK' && a.kind === 'DUPLICATE_INGREDIENT' && a.lines.length === 1

/**
 * The alerts at signing, most serious first. A red one needs a reason from the list, in one press, and words only when no reason on it fits. An amber
 * one needs a tick. Things to know about are shown and ask nothing.
 */
export function AlertReasons({ alerts, answers, onAnswer, onAllergies, firstRef }: { alerts: SafetyAlert[]; answers: ReasonedAnswers; onAnswer: (key: string, value: Reasoned | undefined) => void; onAllergies?: () => void; firstRef?: React.Ref<HTMLElement> }) {
  const again = alerts.filter(continues), rest = ranked(alerts.filter((a) => !continues(a)))
  // A medicine given at every visit is on several papers at once. To the doctor it is one medicine.
  const running = [...new Map([...again].reverse().map((a) => [a.lines[0], a])).values()].reverse()
  return (
    <ul className="space-y-2.5">
      {rest.map((a, i) => {
        const L = LOOK[a.level], r = answers[a.key]
        return (
          <li key={a.key} className={clsx('space-y-2 rounded-xl p-3 text-sm ring-1', L.box)}>
            <p className={clsx('flex items-start gap-2 font-semibold', L.text)}><L.icon size={16} className="mt-0.5 shrink-0" /> {a.title}</p>
            <p className="text-sm text-ink">{a.detail}</p>
            {a.source && <p className="text-xs text-muted">Source: {a.source}</p>}
            {a.level === 'STOP' && a.kind === 'ALLERGY_STATUS' && onAllergies && <Button ref={i === 0 ? (firstRef as React.Ref<HTMLButtonElement>) : undefined} type="button" size="sm" onClick={onAllergies}>Record allergies now</Button>}
            {a.level === 'STOP' && (
              <fieldset className="space-y-1.5"><legend className="mb-1 text-xs font-medium">{a.kind === 'ALLERGY_STATUS' ? 'Or say why you are going ahead without asking' : 'Why are you going ahead?'}</legend>
                <div className="flex flex-wrap gap-1.5">
                  {(a.kind === 'ALLERGY_STATUS' ? (['OTHER'] as const) : reasonsFor(a)).map((code, j) => <button key={code} ref={i === 0 && j === 0 && !(a.kind === 'ALLERGY_STATUS' && onAllergies) ? (firstRef as React.Ref<HTMLButtonElement>) : undefined} type="button" aria-pressed={r?.code === code} onClick={() => onAnswer(a.key, r?.code === code ? undefined : { ...r, code })} className={clsx('min-h-9 rounded-lg px-3 py-1.5 text-left text-sm outline-none ring-1 transition focus-visible:ring-4 focus-visible:ring-brand-200', r?.code === code ? 'bg-brand-700 font-semibold text-white ring-brand-700' : 'bg-white text-ink ring-line hover:bg-surface')}>{OVERRIDE_REASONS[code]}</button>)}
                </div>
                {r?.code && <label className="block text-xs">{r.code === 'OTHER' ? 'Your reason' : 'Anything to add (optional)'}<input autoFocus={r.code === 'OTHER'} className={clsx(inputCls, 'mt-1')} maxLength={400} value={r.words ?? ''} onChange={(e) => onAnswer(a.key, { ...r, words: e.target.value })} />{r.code === 'OTHER' && !!r.words && !reasonOk(r.words) && <span className="mt-1 block text-red-700">A few more words, please (at least 10 letters).</span>}</label>}
              </fieldset>
            )}
            {a.level === 'CHECK' && <label className="flex min-h-9 items-center gap-2 text-sm font-semibold"><input ref={i === 0 ? (firstRef as React.Ref<HTMLInputElement>) : undefined} type="checkbox" className="size-4 accent-brand-700" checked={!!r?.ticked} onChange={(e) => onAnswer(a.key, e.target.checked ? { ticked: true } : undefined)} /> I have checked this</label>}
          </li>
        )
      })}
      {again.length > 0 && (
        <li className={clsx('space-y-2 rounded-xl p-3 text-sm ring-1', LOOK.CHECK.box)}>
          <p className={clsx('flex items-start gap-2 font-semibold', LOOK.CHECK.text)}><AlertTriangle size={16} className="mt-0.5 shrink-0" /> {running.length === 1 ? 'One medicine is' : `${running.length} medicines are`} still running from an earlier prescription</p>
          <ul className="list-disc space-y-0.5 pl-5">{running.map((a) => <li key={a.key}>{a.detail}</li>)}</ul>
          <label className="flex min-h-9 items-center gap-2 font-semibold"><input ref={rest.length === 0 ? (firstRef as React.Ref<HTMLInputElement>) : undefined} type="checkbox" className="size-4 accent-brand-700" checked={again.every((a) => answers[a.key]?.ticked)} onChange={(e) => again.forEach((a) => onAnswer(a.key, e.target.checked ? { ticked: true } : undefined))} /> This prescription continues them. The patient does not take both.</label>
        </li>
      )}
    </ul>
  )
}

/** What the check does and does not cover, next to every place it is used. */
export function SafetyScope({ rules, className }: { rules: number; className?: string }) {
  return <p className={clsx('text-xs text-muted', className)}>Interactions are checked only against rules your hospital has entered ({rules || 'none yet'}). This is a decision aid: it compares ingredients and drug classes and does not replace clinical judgement.</p>
}
