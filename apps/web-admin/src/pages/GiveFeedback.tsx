import { AuthCard, Problem } from '@hms/ui-web'
import { useMutation, useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useRef, useState, type KeyboardEvent } from 'react'
import { useParams } from 'react-router-dom'
import { Loading, LoadError } from '../components/States'
import { Button, Field, inputCls } from '../components/ui'
import { api, ApiError } from '../lib/api'
import { drName } from '../lib/doctors'

/** The page a patient reaches from the link in their message. No sign-in. */
export default function GiveFeedback() {
  const { tenantId, token } = useParams(), path = `/public/feedback/${tenantId}/${token}`
  const q = useQuery({ queryKey: ['public-feedback', tenantId, token], queryFn: () => api<{ hospital: string; doctor: string | null; answered: boolean; context: string }>(path) })
  const [score, setScore] = useState<number | null>(null), [comment, setComment] = useState(''), box = useRef<HTMLDivElement>(null)
  const send = useMutation({ mutationFn: () => api(path, { method: 'POST', body: JSON.stringify({ score, comment: comment.trim() || undefined }) }) })
  const onKey = (e: KeyboardEvent) => { const d = ['ArrowRight', 'ArrowUp'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowDown'].includes(e.key) ? -1 : 0; if (!d) return; e.preventDefault(); const n = Math.min(10, Math.max(0, (score ?? (d > 0 ? -1 : 11)) + d)); setScore(n); box.current?.querySelectorAll('button')[n]?.focus() }
  if (q.error instanceof ApiError && [400, 404].includes(q.error.status)) return <AuthCard title="This link does not work" sub="It may have been cut short when it was copied. Open it again from the message you received."><span /></AuthCard>
  if (!q.data) return <AuthCard title="Your visit">{q.error ? <LoadError error={q.error} what="This page" retry={() => void q.refetch()} /> : <Loading />}</AuthCard>
  const d = q.data
  if (send.isSuccess || d.answered) return <AuthCard title="Thank you" sub={send.isSuccess ? `Your answer has been sent to ${d.hospital}.` : `${d.hospital} already has your answer.`}><p className="text-sm text-muted">If you need help with your treatment, please call the hospital. This page is not read straight away.</p></AuthCard>
  return (
    <AuthCard wide title={`How was your ${d.context === 'ADMISSION' ? 'stay' : 'visit'}?`} sub={`${d.hospital}${d.doctor ? `, with ${drName(d.doctor)}` : ''}`}>
      <Field label="How likely are you to recommend us to family or friends?" group>
        <div ref={box} role="radiogroup" aria-label="From 0, not at all likely, to 10, very likely" onKeyDown={onKey} className="grid grid-cols-6 gap-1.5 sm:grid-cols-11">{Array.from({ length: 11 }, (_, i) => <button key={i} type="button" role="radio" aria-checked={score === i} tabIndex={score === i || (score === null && i === 0) ? 0 : -1} onClick={() => setScore(i)} className={clsx('h-11 rounded-lg text-sm font-semibold outline-none ring-1 transition focus-visible:ring-4 focus-visible:ring-brand-200', score === i ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface')}>{i}</button>)}</div>
        <span className="mt-1 flex justify-between text-xs font-normal text-muted"><span>0: not at all likely</span><span>10: very likely</span></span>
      </Field>
      <Field label="Anything you would like to tell us? (optional)"><textarea className={inputCls} rows={4} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
      <Problem error={send.error} />
      <Button className="w-full" disabled={score === null || send.isPending} onClick={() => send.mutate()}>{send.isPending ? 'Sending…' : 'Send my answer'}</Button>
      <p className="text-xs text-muted">{d.hospital} sees your answer together with your name.</p>
    </AuthCard>
  )
}
