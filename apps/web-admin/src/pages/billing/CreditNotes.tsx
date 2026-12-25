import { Empty, numCls, SearchBox, Table } from '@hms/ui-web'
import { useMutation } from '@tanstack/react-query'
import { FileDown } from 'lucide-react'
import { useState } from 'react'
import InvoiceModal from '../../components/InvoiceModal'
import { Load } from '../../components/States'
import { Button } from '../../components/ui'
import { openFile } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { useDebounced, usePaged } from '../../lib/paged'

interface NoteRow { id: string; noteNo: string; kind: string; reason: string; totalPaise: number; createdAt: string; withinTime: boolean; invoice: { id: string; invoiceNo: string; customerName: string | null; patient: { fullName: string } | null } }

/** Every reduction of a bill issued under a GSTIN. They are made by themselves when money is refunded, goods come back or a bill with GST is cancelled. */
export default function CreditNotes() {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const find = useDebounced(q.trim())
  const notes = usePaged<NoteRow>(['credit-notes'], '/credit-notes', { q: find })
  const pdf = useMutation({ mutationFn: (id: string) => openFile(`/credit-notes/${id}/pdf`) })
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="mr-auto max-w-xl text-sm text-muted">Made by the system when a hospital with a GSTIN refunds money, takes goods back, or cancels a bill with GST.</p>
        <SearchBox value={q} onChange={setQ} placeholder="Credit note or bill number" label="Search credit notes" />
      </div>
      {pdf.error && <p role="alert" className="mb-3 text-sm text-red-600">{pdf.error.message}</p>}
      <Load q={notes} what="The credit notes">{({ rows: data }) => (
        <Table label="Credit notes" minWidth={720} head={['Credit note', 'Against bill', 'Customer', 'Date', 'Reason', { label: 'Amount', right: true }, { label: '', sr: 'Actions' }]} empty={data.length === 0 && <Empty>{q ? 'No credit note matches.' : 'No credit notes yet.'}</Empty>}>
              {data.map((n) => (
                <tr key={n.id} className="hover:bg-surface/60"><td className="whitespace-nowrap font-semibold">{n.noteNo}</td><td className="whitespace-nowrap"><button className="font-medium text-brand-700 underline-offset-2 hover:underline" onClick={() => setOpen(n.invoice.id)}>{n.invoice.invoiceNo}</button></td><td>{n.invoice.patient?.fullName ?? n.invoice.customerName ?? 'Walk-in'}</td><td className="text-muted">{fmtDate(n.createdAt)}</td>
                  <td className="text-muted">{n.reason}{!n.withinTime && <span className="block text-xs text-amber-700">Too late to reduce GST</span>}</td><td className={`${numCls} font-semibold`}>{rupees(n.totalPaise)}</td>
                  <td className="text-right"><Button size="sm" variant="ghost" disabled={pdf.isPending} onClick={() => pdf.mutate(n.id)}><FileDown size={14} /> PDF</Button></td></tr>
              ))}
            </Table>
      )}</Load>
      {notes.pager}
      {open && <InvoiceModal invoiceId={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
