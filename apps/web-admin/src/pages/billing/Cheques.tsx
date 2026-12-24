import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { Hold, MoneyNotice } from '../../components/Money'
import { Load } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { useMoney } from '../../lib/money'

interface Cheque { kind: 'payment' | 'deposit' | 'company'; id: string; amountPaise: number; reference: string | null; receivedAt: string; number: string; customer: string }

function Decide({ c, outcome, onClose }: { c: Cheque; outcome: 'CLEARED' | 'BOUNCED'; onClose: () => void }) {
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  const back = outcome === 'BOUNCED'
  const go = useMoney({ scope: `cheque:${c.id}`, label: `Cheque of ${rupees(c.amountPaise)}, ${c.number}`, path: `/billing/cheques/${c.kind}/${c.id}`, body: () => ({ outcome, note: note.trim() || undefined }), onSuccess: () => { for (const k of ['cheques', 'invoices', 'invoice', 'advances', 'advance', 'collections', 'patient-advances', 'company', 'companies']) void qc.invalidateQueries({ queryKey: [k] }); onClose() } })
  return (
    <Modal title={back ? 'Cheque came back unpaid' : 'Cheque cleared'} onClose={onClose}>
      <Hold m={go} className="space-y-4 text-sm">
        <p><b>{rupees(c.amountPaise)}</b> from {c.customer}{c.reference ? `, cheque ${c.reference}` : ''}.</p>
        <p>{!back ? 'The money is in the bank. Nothing else changes.' : c.kind === 'payment' ? `${c.number} becomes unpaid again, and today's collections go down by this amount.` : c.kind === 'company' ? `The company owes this money again, and the bills it paid are open again. The tax it deducted stays on them.` : `The deposit ${c.number} can no longer be used. Any bill it paid becomes unpaid again, and today's collections go down by this amount.`}</p>
        <Field label={back ? 'What the bank said' : 'Note (optional)'}><input className={inputCls} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder={back ? 'Insufficient funds' : ''} /></Field>
        <div className="flex gap-2"><Button className="flex-1" disabled={back && note.trim().length < 3} onClick={() => go.send()}>{go.isPending ? 'Saving…' : back ? 'Mark as unpaid' : 'Mark as cleared'}</Button><Button variant="ghost" onClick={onClose}>Cancel</Button></div>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={go} /></div>
    </Modal>
  )
}

/** Cheques taken but not yet in the bank account. Until they clear, the money can still disappear. */
export default function Cheques() {
  const { can } = useAuth()
  const q = useQuery({ queryKey: ['cheques'], queryFn: () => api<Cheque[]>('/billing/cheques') })
  const [act, setAct] = useState<{ c: Cheque; outcome: 'CLEARED' | 'BOUNCED' } | null>(null)
  if (!q.data) return <Load q={q} what="The cheques" />
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">{q.data.length ? `${rupees(q.data.reduce((n, c) => n + c.amountPaise, 0))} in cheques is waiting for the bank.` : ''}</p>
      <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-surface text-xs font-semibold"><tr>{['From', 'For', 'Cheque', 'Taken on', 'Amount', ''].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">{q.data.map((c) => (
            <tr key={c.id}><td className="px-4 py-3 font-semibold">{c.customer}</td><td className="px-4 py-3">{c.kind === 'deposit' ? 'Deposit ' : c.kind === 'company' ? 'Company payment ' : 'Bill '}{c.number}</td><td className="px-4 py-3 text-muted">{c.reference ?? '-'}</td><td className="px-4 py-3 text-muted">{fmtDate(c.receivedAt)}</td><td className="px-4 py-3 font-semibold">{rupees(c.amountPaise)}</td>
              <td className="px-3 py-3 text-right">{can('billing:close') && <span className="inline-flex gap-1"><Button variant="ghost" className="!px-3 !py-1.5 text-xs" onClick={() => setAct({ c, outcome: 'CLEARED' })}>Cleared</Button><Button variant="ghost" className="!px-3 !py-1.5 text-xs !text-red-700" onClick={() => setAct({ c, outcome: 'BOUNCED' })}>Came back unpaid</Button></span>}</td></tr>))}</tbody>
        </table>
        {q.data.length === 0 && <p className="py-10 text-center text-sm text-muted">No cheque is waiting for the bank.</p>}
      </div>
      {act && <Decide {...act} onClose={() => setAct(null)} />}
    </div>
  )
}
