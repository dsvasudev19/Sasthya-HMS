import clsx from 'clsx'
import { AlertOctagon, AlertTriangle, CircleHelp, Info, Pencil, ShieldCheck } from 'lucide-react'
import type { ReactNode } from 'react'
import { fmtDate } from '../lib/format'
import { reasonOk, type AllergyItem, type AllergyStatus, type Answers, type PrescriberReason, type SafetyAlert } from '../lib/safety'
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
            {a.source && <p className="text-[11px] text-muted">Source: {a.source}</p>}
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

/** What the check does and does not cover, next to every place it is used. */
export function SafetyScope({ rules, className }: { rules: number; className?: string }) {
  return <p className={clsx('text-[11px] text-muted', className)}>Interactions are checked only against rules your hospital has entered ({rules}). This is a decision aid: it compares ingredients and drug classes and does not replace clinical judgement.</p>
}
