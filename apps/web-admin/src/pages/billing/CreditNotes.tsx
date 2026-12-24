import { useMutation, useQuery } from '@tanstack/react-query'
import { FileDown, Search } from 'lucide-react'
import { useState } from 'react'
import InvoiceModal from '../../components/InvoiceModal'
import { Load } from '../../components/States'
import { Button } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'

interface NoteRow { id: string; noteNo: string; kind: string; reason: string; totalPaise: number; createdAt: string; withinTime: boolean; invoice: { id: string; invoiceNo: string; customerName: string | null; patient: { fullName: string } | null } }

/** Every reduction of a bill issued under a GSTIN. They are made by themselves when money is refunded, goods come back or a bill with GST is cancelled. */
export default function CreditNotes() {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const notes = useQuery({ queryKey: ['credit-notes', q], queryFn: () => api<NoteRow[]>(`/credit-notes${q ? `?q=${encodeURIComponent(q)}` : ''}`) })
  const pdf = useMutation({ mutationFn: (id: string) => openFile(`/credit-notes/${id}/pdf`) })
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="mr-auto max-w-xl text-sm text-muted">Made by the system when a hospital with a GSTIN refunds money, takes goods back, or cancels a bill with GST.</p>
        <label className="flex min-w-60 items-center gap-2 rounded-full bg-surface px-4 py-2.5 ring-1 ring-line focus-within:ring-4 focus-within:ring-brand-100"><Search size={16} className="text-muted" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Credit note or bill number" aria-label="Search credit notes" className="w-full bg-transparent text-sm outline-none" /></label>
      </div>
      {pdf.error && <p role="alert" className="mb-3 text-sm text-red-600">{pdf.error.message}</p>}
      <Load q={notes} what="The credit notes">{(data) => (
        <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="bg-surface text-xs font-semibold"><tr>{['Credit note', 'Against bill', 'Customer', 'Date', 'Reason', 'Amount'].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}<th><span className="sr-only">Paper</span></th></tr></thead>
            <tbody className="divide-y divide-line">
              {data.map((n) => (
                <tr key={n.id} className="hover:bg-surface/60"><td className="whitespace-nowrap px-4 py-3 font-semibold">{n.noteNo}</td><td className="whitespace-nowrap px-4 py-3"><button className="font-medium text-brand-700 underline-offset-2 hover:underline" onClick={() => setOpen(n.invoice.id)}>{n.invoice.invoiceNo}</button></td><td className="px-4 py-3">{n.invoice.patient?.fullName ?? n.invoice.customerName ?? 'Walk-in'}</td><td className="px-4 py-3 text-muted">{fmtDate(n.createdAt)}</td>
                  <td className="px-4 py-3 text-muted">{n.reason}{!n.withinTime && <span className="block text-xs text-amber-700">Too late to reduce GST</span>}</td><td className="px-4 py-3 font-semibold">{rupees(n.totalPaise)}</td>
                  <td className="px-3 py-2 text-right"><Button variant="ghost" className="!px-3 !py-1.5 text-xs" disabled={pdf.isPending} onClick={() => pdf.mutate(n.id)}><FileDown size={14} /> PDF</Button></td></tr>
              ))}
            </tbody>
          </table>
          {data.length === 0 && <p className="py-10 text-center text-sm text-muted">{q ? 'No credit note matches.' : 'No credit notes yet.'}</p>}
        </div>
      )}</Load>
      {open && <InvoiceModal invoiceId={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
