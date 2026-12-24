import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { Button, Field, inputCls, Modal } from './ui'

interface Question {
  title: string
  body?: ReactNode
  /** What the button does, in words: "Cancel the order", not "OK". */
  yes: string
  danger?: boolean
  /** Asks for a line of text as well. The answer is that text. */
  input?: { label: string; placeholder?: string; min?: number; max?: number; optional?: boolean }
}
type Ask = (q: Question) => Promise<string | null>

const Ctx = createContext<Ask | null>(null)

/** One place for "are you sure?" and "say why". The answer is null when the person changes their mind, otherwise the text they gave ('' when none was asked for). */
export function AskProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<{ q: Question; done: (v: string | null) => void } | null>(null)
  const [text, setText] = useState('')
  const ask = useCallback<Ask>((q) => new Promise((done) => { setText(''); setOpen({ q, done }) }), [])
  const finish = (v: string | null) => { open?.done(v); setOpen(null) }
  const i = open?.q.input
  const ready = !i || (i.optional && !text.trim()) || text.trim().length >= (i.min ?? 3)
  return (
    <Ctx.Provider value={ask}>
      {children}
      {open && (
        <Modal title={open.q.title} onClose={() => finish(null)}>
          <form onSubmit={(e) => { e.preventDefault(); if (ready) finish(text.trim()) }} className="space-y-4">
            {open.q.body && <div className="text-sm text-muted">{open.q.body}</div>}
            {i && <Field label={i.label}><input className={inputCls} value={text} onChange={(e) => setText(e.target.value)} placeholder={i.placeholder} maxLength={i.max ?? 200} autoFocus /></Field>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => finish(null)} autoFocus={!i}>Go back</Button>
              <Button type="submit" disabled={!ready} className={open.q.danger ? '!bg-red-600 hover:!bg-red-700' : undefined}>{open.q.yes}</Button>
            </div>
          </form>
        </Modal>
      )}
    </Ctx.Provider>
  )
}

export function useAsk(): Ask {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAsk outside AskProvider')
  return v
}
