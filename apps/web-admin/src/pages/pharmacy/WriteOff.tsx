import { toast } from '@hms/ui-web'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Hold, MoneyNotice } from '../../components/Money'
import Select from '../../components/Select'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { fmtDate } from '../../lib/format'
import { useMoney } from '../../lib/money'

export interface Shelf { id: string; medicineId: string; name: string; batchNo: string; expiryDate: string; qtyOnHand: number; branch: string }
type Reason = 'EXPIRED' | 'DAMAGE' | 'COUNT_CORRECTION'
export const STOCK_KEYS = ['batches', 'medicines', 'pharmacy-alerts', 'pharmacy-dashboard', 'rep-stock', 'rep-exp', 'reorder']

/** Takes stock off the books: all of an expired batch, or what broke or is missing. It asks how many and why, because it cannot be undone from here. */
export default function WriteOff({ b, expired, onClose }: { b: Shelf; expired: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const [qty, setQty] = useState(expired ? String(b.qtyOnHand) : '')
  const [reason, setReason] = useState<Reason>(expired ? 'EXPIRED' : 'DAMAGE')
  const [note, setNote] = useState('')
  const n = Number(qty)
  const m = useMoney({
    scope: `write-off:${b.id}`, label: `Write-off of ${n} ${b.name}`, path: '/pharmacy/adjustments', body: () => ({ batchId: b.id, qtyDelta: -n, reason, note: note.trim() || undefined }),
    onSuccess: () => { for (const k of STOCK_KEYS) void qc.invalidateQueries({ queryKey: [k] }); toast(`${n} of ${b.name}, batch ${b.batchNo}, written off`); onClose() },
  })
  const ready = n > 0 && n <= b.qtyOnHand && (reason !== 'COUNT_CORRECTION' || note.trim().length > 2)
  return (
    <Modal title={`Write off ${b.name}`} onClose={onClose}>
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (ready) m.send() }}>
        <Hold m={m} className="space-y-4">
          <p className="text-muted">Batch <b className="text-ink">{b.batchNo}</b> at {b.branch}, {expired ? 'expired' : 'expires'} {fmtDate(b.expiryDate)}. {b.qtyOnHand} in stock.</p>
          <Field label="How many" error={n > b.qtyOnHand ? `Only ${b.qtyOnHand} are in stock.` : null}><input className={inputCls} inputMode="numeric" autoFocus value={qty} onFocus={(e) => e.target.select()} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} /></Field>
          <Field label="Why"><Select value={reason} onChange={setReason} options={[{ value: 'EXPIRED', label: 'Expired' }, { value: 'DAMAGE', label: 'Broken or damaged' }, { value: 'COUNT_CORRECTION', label: 'Missing when counted' }]} /></Field>
          <Field label={reason === 'COUNT_CORRECTION' ? 'What was found' : 'Note (optional)'}><input className={inputCls} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <p className="text-xs text-muted">They leave the stock at once and can no longer be sold. Your name stays on the record.</p>
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Keep them</Button><Button type="submit" variant="danger" disabled={!ready}>{m.isPending ? 'Saving…' : `Write off ${n || ''}`}</Button></div>
        </Hold>
        <MoneyNotice m={m} />
      </form>
    </Modal>
  )
}
