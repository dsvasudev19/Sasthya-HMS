import { Empty, numCls, PageHeader, Table, toast } from '@hms/ui-web'
import { istDate } from '@hms/contracts'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Send, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import MedicineSearch from '../../components/MedicineSearch'
import { Hold, MoneyNotice } from '../../components/Money'
import Select from '../../components/Select'
import { Button, Field, inputCls } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { useMoney } from '../../lib/money'
import type { Batch, Medicine } from '../../lib/types'
import { medName } from './shared'

interface Item { batch: Batch; med: string; qty: string }

export default function Transfers() {
  const qc = useQueryClient()
  const { me, branch } = useAuth()
  const targets = (me?.branches ?? []).filter((b) => b.id !== branch?.id)
  const [to, setTo] = useState('')
  const [items, setItems] = useState<Item[]>([])
  const [note, setNote] = useState('')
  const [pick, setPick] = useState<Medicine | null>(null)
  const batches = useQuery({ queryKey: ['batches', pick?.id], queryFn: () => api<{ batches: Batch[] }>(`/medicines/${pick!.id}/batches`), enabled: !!pick })
  const today = istDate()
  const send = useMoney({
    scope: 'transfer', label: 'Stock transfer', path: '/pharmacy/transfers', body: () => ({ toBranchId: to, note: note || undefined, items: items.map((i) => ({ batchId: i.batch.id, qty: Number(i.qty) })) }),
    onSuccess: () => { toast(`Stock sent to ${targets.find((b) => b.id === to)?.name ?? 'the branch'}`); setItems([]); setNote(''); for (const k of ['medicines', 'batches', 'pharmacy-alerts']) qc.invalidateQueries({ queryKey: [k] }) },
  })
  if (targets.length === 0) return <div><PageHeader title="Transfer stock" /><Empty>Stock moves between branches. You work in one branch, so there is nowhere to send it.</Empty></div>
  return (
    <div className="max-w-3xl">
      <PageHeader title="Transfer stock" sub={`From ${branch?.name ?? 'this branch'} to another branch. Batch and expiry go with it.`} />
      <Hold m={send} className="space-y-4">
        <Field label="Send to" required><Select value={to} onChange={setTo} placeholder="Choose branch" options={targets.map((b) => ({ value: b.id, label: b.name, hint: b.code }))} /></Field>
        {items.length > 0 && (
          <Table label="Stock to send" dense minWidth={520} head={['Medicine', 'Batch', 'Expiry', { label: 'Here', right: true }, { label: 'Send', right: true, className: 'w-28' }, { label: '', sr: 'Actions' }]}>
            {items.map((i, k) => <tr key={i.batch.id}><td className="font-medium">{i.med}</td><td>{i.batch.batchNo}</td><td className="text-muted">{fmtDate(i.batch.expiryDate)}</td><td className={numCls}>{i.batch.qtyOnHand}</td><td><input autoFocus className={`${inputCls} !py-2 text-right tabular-nums`} inputMode="numeric" value={i.qty} onChange={(e) => setItems(items.map((x, j) => (j === k ? { ...x, qty: String(Math.min(i.batch.qtyOnHand, Number(e.target.value.replace(/\D/g, '') || 0)) || '') } : x)))} aria-label={`How many of ${i.med} to send`} /></td><td className="text-right"><button type="button" className="rounded-lg p-2 text-muted outline-none hover:text-red-700 focus-visible:ring-2 focus-visible:ring-brand-500" aria-label={`Take out ${i.med}`} onClick={() => setItems(items.filter((_, j) => j !== k))}><Trash2 size={15} /></button></td></tr>)}
          </Table>
        )}
        <MedicineSearch placeholder="Find a medicine to send" onPick={setPick} />
        {pick && (
          <div className="rounded-2xl p-4 ring-1 ring-line"><p className="mb-2 text-sm font-semibold">Which batch of {medName(pick)}?</p>
            <div className="flex flex-wrap gap-2">{batches.data?.batches.filter((b) => b.qtyOnHand > 0 && b.expiryDate.slice(0, 10) > today && !items.some((i) => i.batch.id === b.id)).map((b) => <button key={b.id} type="button" className="rounded-xl px-3 py-2 text-left text-sm font-medium outline-none ring-1 ring-line hover:bg-surface focus-visible:ring-2 focus-visible:ring-brand-500" onClick={() => { setItems([...items, { batch: b, med: medName(pick), qty: '' }]); setPick(null) }}>{b.batchNo}<span className="block text-xs font-normal text-muted">expires {fmtDate(b.expiryDate)}, {b.qtyOnHand} here</span></button>)}{batches.data && !batches.data.batches.some((b) => b.qtyOnHand > 0 && b.expiryDate.slice(0, 10) > today) && <p className="text-sm text-muted">None of it can be sent: this branch has no stock in date.</p>}</div></div>
        )}
        <Field label="Note (optional)"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <Button disabled={!to || items.length === 0 || items.some((i) => !Number(i.qty))} onClick={() => send.send()}><Send size={16} /> {send.isPending ? 'Saving…' : 'Send stock'}</Button>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={send} /></div>
    </div>
  )
}
