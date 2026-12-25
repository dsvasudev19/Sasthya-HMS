import { createContext, useCallback, useContext, useState, type FormEvent, type ReactNode } from 'react'
import { Problem } from './States'
import { Button, Field, inputCls, Modal } from './ui'

/** One action at a time, with its error kept for the screen. */
export function useAct() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const run = useCallback(async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); return true } catch (e) { setError(e as Error); return false } finally { setBusy(false) } }, [])
  return { busy, error, run, clear: () => setError(null) }
}

interface Why { label: string; placeholder?: string; min?: number; max?: number; optional?: boolean; long?: boolean }
/**
 * Asks before something that cannot be taken back, or that affects someone else. With `reason`, the person also says why.
 * It stays open while the work is done, and shows what went wrong where the question was asked.
 */
export function ConfirmModal({ title, children, action, danger, reason, onConfirm, onClose }: { title: string; children?: ReactNode; /** What the button does, in words: "Cancel the order", not "OK". */ action: string; danger?: boolean; reason?: string | Why; onConfirm: (reason: string) => Promise<unknown> | unknown; onClose: () => void }) {
  const act = useAct()
  const [text, setText] = useState('')
  const why: Why | undefined = typeof reason === 'string' ? { label: reason } : reason
  const ready = !why || (why.optional && !text.trim()) || text.trim().length >= (why.min ?? 3)
  const submit = async (e: FormEvent) => { e.preventDefault(); e.stopPropagation(); if (ready && await act.run(async () => onConfirm(text.trim()))) onClose() }
  const box = why && { className: inputCls, value: text, placeholder: why.placeholder, maxLength: why.max ?? 200, autoFocus: true, onChange: (e: { target: { value: string } }) => setText(e.target.value) }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4 text-sm">
        {children && <div className="space-y-2 text-muted">{children}</div>}
        {why && <Field label={why.label}>{why.long ? <textarea rows={2} {...box} /> : <input {...box} />}</Field>}
        <Problem error={act.error} />
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose} autoFocus={!why}>Go back</Button><Button type="submit" disabled={act.busy || !ready} className={danger ? '!bg-red-600 hover:!bg-red-700' : undefined}>{act.busy ? 'Please wait…' : action}</Button></div>
      </form>
    </Modal>
  )
}

interface Question {
  title: string
  body?: ReactNode
  yes: string
  danger?: boolean
  /** Asks for a line of text as well. The answer is that text. */
  input?: Why
  /** Done while the dialog is still open, so that a refusal is shown in it. */
  run?: (text: string) => Promise<unknown>
}
type Ask = (q: Question) => Promise<string | null>
const Ctx = createContext<Ask | null>(null)

/** The same dialog for "are you sure?" and "say why", asked from anywhere. The answer is null when the person changes their mind, otherwise the text they gave ('' when none was asked for). */
export function AskProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<{ q: Question; done: (v: string | null) => void } | null>(null)
  const ask = useCallback<Ask>((q) => new Promise((done) => setOpen({ q, done })), [])
  return (
    <Ctx.Provider value={ask}>
      {children}
      {open && <ConfirmModal title={open.q.title} action={open.q.yes} danger={open.q.danger} reason={open.q.input} onConfirm={async (text) => { await open.q.run?.(text); open.done(text) }} onClose={() => { open.done(null); setOpen(null) }}>{open.q.body}</ConfirmModal>}
    </Ctx.Provider>
  )
}
export function useAsk(): Ask {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAsk outside AskProvider')
  return v
}
