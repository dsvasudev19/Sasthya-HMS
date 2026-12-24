import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAsk } from '../../components/Ask'
import { ChargePicker, type Line } from '../../components/Charges'
import InvoiceModal from '../../components/InvoiceModal'
import { Hold, MoneyNotice } from '../../components/Money'
import Select from '../../components/Select'
import { LoadError, Loading, Problem } from '../../components/States'
import { Button, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { useMoney } from '../../lib/money'
import { FinalBillModal } from '../ipd/Account'

type Type = 'CONSULTATION' | 'ER' | 'OT' | 'LAB' | 'PHARMACY' | 'IPD'
interface Item { type: Type; id: string; at: string; patient: { id: string | null; name: string; patientNo: string | null }; what: string; doctor: string | null; pendingPaise: number; branch: string | null; /** A patient who has gone home without the final bill. */ finalBill?: boolean }
interface List { items: Item[]; count: number; pendingPaise: number; may: { bill: boolean; waive: boolean } }
const TYPE: Record<Type, string> = { CONSULTATION: 'Visit', ER: 'Emergency', OT: 'Operation', LAB: 'Lab', PHARMACY: 'Pharmacy', IPD: 'Inpatient' }

/** Emergency visits and operations can have charges added right here; the other kinds already know their price. */
function BillModal({ item, onClose, onBilled }: { item: Item; onClose: () => void; onBilled: (invoiceId: string) => void }) {
  const qc = useQueryClient()
  const [lines, setLines] = useState<Line[]>([])
  const adds = item.type === 'ER' || item.type === 'OT'
  const [included, setIncluded] = useState<string[] | null>(null)
  const bill = useMoney<{ id: string; invoice?: null; included?: string[] }>({ scope: `unbilled:${item.id}`, label: `Bill for ${item.patient.name}`, path: `/billing/unbilled/${item.type}/${item.id}/bill`, body: () => ({ items: lines }), onSuccess: (r) => { for (const k of ['unbilled', 'invoices', 'patient']) void qc.invalidateQueries({ queryKey: [k] }); if (r.invoice === null) setIncluded(r.included ?? []); else onBilled(r.id) } })
  if (included) return <Modal title="Nothing to bill" onClose={onClose}><p className="text-sm">Everything done for {item.patient.name} is included in {included.length ? `package ${included.join(', ')}` : 'their package'}.</p><Button className="mt-4 w-full" onClick={onClose}>Close</Button></Modal>
  return (
    <Modal title={`Bill ${item.patient.name}`} onClose={onClose} size={adds ? 'lg' : 'md'}>
      <div className="space-y-4 text-sm">
        <p><span className="font-semibold">{item.what}</span>, {fmtDate(item.at)}{item.pendingPaise > 0 ? `. Already noted: ${rupees(item.pendingPaise)}.` : ''}</p>
        {item.type === 'CONSULTATION' && <p className="text-muted">The consultation fee on the price list is used. A free visit on the health card is used first, if there is one.</p>}
        {item.type === 'ER' && <p className="text-muted">Registration and the doctor's fee are added by themselves, once they have a price.</p>}
        {adds && <Hold m={bill} className="block"><ChargePicker lines={lines} onChange={setLines} first={item.type === 'ER' ? ['EMERGENCY', 'PROCEDURE'] : ['THEATRE', 'CONSUMABLE']} /></Hold>}
        <MoneyNotice m={bill} />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Go back</Button><Button disabled={bill.isPending || bill.unsure} onClick={() => bill.send()}>{bill.isPending ? 'Making the bill…' : 'Make the bill'}</Button></div>
      </div>
    </Modal>
  )
}

/** Care that was given and has no bill: each row is billed, or settled with a reason. */
export default function Unbilled() {
  const ask = useAsk()
  const qc = useQueryClient()
  const [days, setDays] = useState<'7' | '30' | '90' | '180'>('30')
  const [billing, setBilling] = useState<Item | null>(null)
  const [invoice, setInvoice] = useState<string | null>(null)
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['unbilled', days], queryFn: () => api<List>(`/billing/unbilled?days=${days}`) })
  const none = useMutation({ mutationFn: (v: { item: Item; reason: string }) => api(`/billing/unbilled/${v.item.type}/${v.item.id}/no-charge`, { method: 'POST', body: JSON.stringify({ reason: v.reason }) }), onSettled: () => qc.invalidateQueries({ queryKey: ['unbilled'] }) })
  const settle = async (item: Item) => {
    const shop = item.type === 'PHARMACY'
    const reason = await ask({ title: shop ? 'How was this settled?' : `No charge for ${item.patient.name}?`, body: <>{item.what}, {fmtDate(item.at)}.{item.pendingPaise > 0 ? ` ${rupees(item.pendingPaise)} will not be collected.` : ''} It leaves this list, with your name and reason in the audit trail.</>, yes: shop ? 'Settled' : 'No charge', input: { label: shop ? 'Bill number or reason' : 'Why?', placeholder: shop ? 'Billed at the counter' : 'Follow-up within the week' } })
    if (reason) none.mutate({ item, reason })
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="mr-auto max-w-2xl text-sm text-muted">Visits, emergency cases, operations, tests, medicines and inpatient stays that were given but never billed. Discharged patients without a final bill are listed however long ago they left. Bill each one, or say why there is no charge.</p>
        <div className="w-40"><Select value={days} onChange={setDays} ariaLabel="How far back" options={[{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }, { value: '180', label: 'Last 6 months' }]} /></div>
      </div>
      <Problem error={none.error} />
      {isLoading ? <Loading /> : error || !data ? <LoadError error={error} retry={() => void refetch()} what="The list" /> : data.items.length === 0 ? (
        <p className="rounded-2xl bg-surface py-12 text-center text-sm text-muted"><CheckCircle2 className="mx-auto mb-2 text-emerald-600" size={24} />Everything in this period has been billed or settled.</p>
      ) : (
        <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="bg-surface text-xs font-semibold"><tr>{['Date', 'Patient', 'What was done', 'Noted so far', ''].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {data.items.map((i) => (
                <tr key={`${i.type}${i.id}`}>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">{fmtDate(i.at)}</td>
                  <td className="px-4 py-3">{i.patient.id ? <Link to={`/patients/${i.patient.id}`} className="font-medium hover:underline">{i.patient.name}</Link> : <span className="font-medium">{i.patient.name}</span>}<span className="block text-xs text-muted">{i.patient.patientNo ?? 'No patient record'}{i.branch ? ` · ${i.branch}` : ''}</span></td>
                  <td className="px-4 py-3"><span className="mr-2 rounded-full bg-surface px-2 py-0.5 text-xs font-semibold ring-1 ring-line">{TYPE[i.type]}</span>{i.what.replace(/^Emergency /, '')}{i.doctor && <span className="block text-xs text-muted">Dr {i.doctor.replace(/^Dr\.?\s+/i, '')}</span>}</td>
                  <td className="px-4 py-3">{i.pendingPaise > 0 ? rupees(i.pendingPaise) : <span className="text-muted">Nothing</span>}</td>
                  <td className="px-3 py-3"><span className="flex justify-end gap-1.5">
                    {data.may.bill && (i.pendingPaise === 0 || data.may.waive) && <Button variant="ghost" className="!px-3 !py-1.5 text-xs" disabled={none.isPending} onClick={() => void settle(i)}>{i.type === 'PHARMACY' ? 'Settled' : 'No charge'}</Button>}
                    {data.may.bill && i.type !== 'PHARMACY' && <Button className="!px-3 !py-1.5 text-xs" onClick={() => setBilling(i)}>{i.finalBill ? 'Final bill' : 'Bill'}</Button>}
                  </span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {billing?.finalBill && <FinalBillModal stay={{ id: billing.id, patient: { id: billing.patient.id!, fullName: billing.patient.name } }} onClose={() => setBilling(null)} />}
      {billing && !billing.finalBill && <BillModal item={billing} onClose={() => setBilling(null)} onBilled={(id) => { setBilling(null); setInvoice(id) }} />}
      {invoice && <InvoiceModal invoiceId={invoice} onClose={() => setInvoice(null)} />}
    </div>
  )
}
