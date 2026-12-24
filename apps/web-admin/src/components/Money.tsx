import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, WifiOff } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { forgetSent, NotConfirmed, sendAgain, useOrphans, type MoneySend, type Sent } from '../lib/money'
import { Button, Field, inputCls, Modal } from './ui'

const time = (at: number) => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })

/** Letting go of an unconfirmed send is a decision, so it takes a second press after a reminder to look first. */
function LetGo({ onForget }: { onForget: () => void }) {
  const [sure, setSure] = useState(false)
  if (!sure) return <button type="button" className="text-xs font-semibold text-amber-900 underline underline-offset-2" onClick={() => setSure(true)}>It was not saved, start again</button>
  return <span className="flex flex-wrap items-center gap-2 text-xs"><span>Look in the list first. If it is there, starting again would record it twice.</span><button type="button" className="font-semibold text-red-700 underline underline-offset-2" onClick={onForget}>I looked, it is not there</button><button type="button" className="font-semibold underline underline-offset-2" onClick={() => setSure(false)}>Go back</button></span>
}

/** Under every form that moves money or stock: what went wrong, or that the answer never came and how to find out safely. */
export function MoneyNotice({ m, hide }: { m: MoneySend; /** The form explains this refusal itself. */ hide?: boolean }) {
  // Long forms scroll: what happened has to be on screen, not below it.
  const box = useRef<HTMLDivElement>(null)
  const shown = m.unsure || (!!m.error && !hide)
  useEffect(() => { if (shown) box.current?.scrollIntoView({ block: 'nearest' }) }, [shown])
  if (m.unsure) return (
    <div ref={box} role="alert" className="space-y-2 rounded-xl bg-amber-50 p-3.5 text-sm text-amber-900 ring-1 ring-amber-300">
      <p className="flex items-start gap-2"><WifiOff size={16} className="mt-0.5 shrink-0" /><span><b>No answer came back, so we cannot say if this was saved.</b> “Check and retry” sends the same request again. If it was saved the first time, nothing is counted twice.</span></p>
      <div className="flex flex-wrap items-center gap-3"><Button type="button" disabled={m.isPending} onClick={m.retry}>{m.isPending ? 'Checking…' : 'Check and retry'}</Button><LetGo onForget={m.forget} /></div>
    </div>
  )
  if (m.error && !hide) return <div ref={box} role="alert" className="text-sm text-red-600">{m.error.message}</div>
  return null
}

/** The fields of a form that is being saved, or whose answer has not come: what is on screen stays what was sent. */
export function Hold({ m, children, className = 'contents' }: { m: Pick<MoneySend, 'unsure' | 'isPending'>; children: ReactNode; className?: string }) {
  // A fieldset is as wide as its widest part unless told otherwise.
  return <fieldset disabled={m.unsure || m.isPending} className={`min-w-0 ${className}`}>{children}</fieldset>
}

/** Asks why, then moves money or takes something back. The same question as ConfirmModal, for a send whose answer may not come. */
export function MoneyModal({ m, title, action, ready = true, onSend, onClose, children, why = 'Reason (kept on the record)' }: { m: MoneySend; title: string; action: string; ready?: boolean; onSend: (reason: string) => void; onClose: () => void; children?: ReactNode; why?: string }) {
  const [reason, setReason] = useState('')
  return (
    <Modal title={title} onClose={onClose}>
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); onSend(reason.trim()) }}>
        <Hold m={m} className="space-y-4">
          {children}
          <Field label={why}><input className={inputCls} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Go back</Button><Button type="submit" disabled={!ready || reason.trim().length < 3}>{m.isPending ? 'Saving…' : action}</Button></div>
        </Hold>
        <MoneyNotice m={m} />
      </form>
    </Modal>
  )
}

/** For sends whose form has been closed: they wait here, on every page, until somebody finds out what became of them. */
export function UnconfirmedSends() {
  const waiting = useOrphans()
  const qc = useQueryClient()
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null)
  const check = useMutation({
    networkMode: 'always',
    mutationFn: (s: Sent) => sendAgain(s),
    onSuccess: (_, s) => { setSaid({ ok: true, text: `${s.label} is saved, once.` }); void qc.invalidateQueries() },
    onError: (e, s) => { if (!(e instanceof NotConfirmed)) setSaid({ ok: false, text: `${s.label} was not saved. ${e.message}` }) },
  })
  if (waiting.length === 0 && !said) return null
  return (
    <div className="mb-3 shrink-0 space-y-2">
      {waiting.map((s) => (
        <div key={s.key} role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-2.5 text-sm text-amber-900 ring-1 ring-amber-300">
          <WifiOff size={17} className="shrink-0" /><p className="min-w-0 flex-1"><b>{s.label}, {time(s.at)}: not confirmed.</b> No answer came back. Checking again cannot count it twice.</p>
          <LetGo onForget={() => forgetSent(s)} />
          <Button className="!py-2" disabled={check.isPending} onClick={() => { setSaid(null); check.mutate(s) }}>{check.isPending ? 'Checking…' : 'Check and retry'}</Button>
        </div>
      ))}
      {said && <div role="status" className={`flex items-center gap-3 rounded-2xl px-4 py-2.5 text-sm ring-1 ${said.ok ? 'bg-brand-50 text-brand-800 ring-brand-200' : 'bg-red-50 text-red-800 ring-red-200'}`}>{said.ok && <CheckCircle2 size={17} className="shrink-0" />}<p className="min-w-0 flex-1">{said.text}</p><button className="text-xs font-semibold underline underline-offset-2" onClick={() => setSaid(null)}>Close</button></div>}
    </div>
  )
}
