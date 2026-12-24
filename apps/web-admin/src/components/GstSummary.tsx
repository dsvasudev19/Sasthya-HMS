import { useMutation, useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { useState } from 'react'
import { api, downloadFile } from '../lib/api'
import { rupees } from '../lib/format'
import { taxText } from '../lib/tax'
import type { TaxCategory } from '@hms/billing-core/gst'
import { Load, Notice } from './Load'
import { Button } from './ui'

interface Sums { valuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number }
interface Summary {
  totals: { sales: Sums; credits: Sums; net: Sums; documents: number; creditNotes: number }
  b2b: (Sums & { docNo: string; customer: string; customerGstin: string; gstPercent: number })[]
  b2cLarge: Summary['b2b']
  b2c: (Sums & { gstin: string; place: string; gstPercent: number })[]
  exempt: (Sums & { gstin: string; buyer: string; category: TaxCategory })[]
  hsn: (Sums & { gstin: string; buyer: string; hsn: string; unit: string; gstPercent: number; quantity: number })[]
  creditNotes: (Sums & { docNo: string; against: string; customer: string; gstPercent: number })[]
  documents: { gstin: string; nature: string; first: string; last: string; count: number; cancelled: number }[]
  attention: { undecidedPaise: number; withoutHsnPaise: number; withoutGstin: number; lateCreditNotes: { noteNo: string; against: string; taxPaise: number }[]; receipts: { bills: number; totalPaise: number; taxablePaise: number } }
}
const PARTS = [
  { k: 'b2c', label: 'Patients', report: 'GST_B2C' }, { k: 'b2b', label: 'Businesses', report: 'GST_B2B' }, { k: 'exempt', label: 'Exempt and nil', report: 'GST_EXEMPT' },
  { k: 'hsn', label: 'HSN and SAC', report: 'GST_HSN' }, { k: 'credit', label: 'Credit notes', report: 'GST_CREDIT_NOTES' }, { k: 'docs', label: 'Bill numbers', report: 'GST_DOCUMENTS' },
] as const
type Part = (typeof PARTS)[number]['k']

/** The month's GST figures in the order the outward supplies return (GSTR-1) asks for them, with what to look at first. */
export default function GstSummary({ from, to }: { from: string; to: string }) {
  const q = useQuery({ queryKey: ['gst-summary', from, to], queryFn: () => api<Summary>(`/exports/gst-summary?from=${from}&to=${to}`), enabled: !!from && !!to && from <= to })
  const [part, setPart] = useState<Part>('b2c')
  const report = PARTS.find((p) => p.k === part)!.report
  const dl = useMutation({ mutationFn: () => downloadFile(`/exports/${report}?from=${from}&to=${to}`, `${report.toLowerCase()}-${from}-to-${to}.csv`) })
  return (
    <section className="space-y-4 rounded-2xl p-5 ring-1 ring-line">
      <div><h2 className="font-semibold">GST summary</h2><p className="text-xs text-muted">For the dates above and the branch you are viewing, arranged like GSTR-1. Your accountant checks it and files the return; nothing is sent to the GST portal from here.</p></div>
      <Load q={q} what="the GST summary">{(s) => {
        const a = s.attention
        const items = [
          a.receipts.bills > 0 && `${a.receipts.bills} bills (${rupees(a.receipts.totalPaise)}) were plain receipts, because no GSTIN was in use. They are not in the figures below.`,
          a.withoutGstin > 0 && `${a.withoutGstin} bills charged GST without a GSTIN on them.`,
          a.undecidedPaise > 0 && `${rupees(a.undecidedPaise)} was billed for items whose GST has not been decided. Settle them in Settings, Price list.`,
          a.withoutHsnPaise > 0 && `${rupees(a.withoutHsnPaise)} of sales have no HSN or SAC code.`,
          a.lateCreditNotes.length > 0 && `${a.lateCreditNotes.length} credit notes came after 30 November of the next year, so their GST (${rupees(a.lateCreditNotes.reduce((n, x) => n + x.taxPaise, 0))}) is not taken off.`,
        ].filter((x): x is string => !!x)
        const box = (label: string, v: Sums, sub: string) => <div className="rounded-xl bg-surface p-4 ring-1 ring-line"><p className="text-xs text-muted">{label}</p><p className="mt-1 text-xl font-bold">{rupees(v.cgstPaise + v.sgstPaise + v.igstPaise)}</p><p className="text-xs text-muted">GST on {rupees(v.valuePaise)} · {sub}</p></div>
        const head = (...h: string[]) => <thead className="bg-surface text-xs font-semibold"><tr>{h.map((x) => <th key={x} className="whitespace-nowrap px-4 py-3">{x}</th>)}</tr></thead>
        const tax = (r: Sums) => <><td className="px-4 py-2.5">{rupees(r.valuePaise)}</td><td className="px-4 py-2.5">{rupees(r.cgstPaise)}</td><td className="px-4 py-2.5">{rupees(r.sgstPaise)}</td><td className="px-4 py-2.5">{rupees(r.igstPaise)}</td></>
        const TAX = ['Taxable value', 'CGST', 'SGST/UTGST', 'IGST']
        const td = (x: React.ReactNode, i = 0) => <td key={i} className="px-4 py-2.5">{x}</td>
        const business = [...s.b2b, ...s.b2cLarge]
        const body: Record<Part, { n: number; table: React.ReactNode }> = {
          b2c: { n: s.b2c.length, table: <>{head('State', 'GST', ...TAX)}<tbody className="divide-y divide-line">{s.b2c.map((r, i) => <tr key={i}>{td(r.place)}{td(`${r.gstPercent}%`)}{tax(r)}</tr>)}</tbody></> },
          b2b: { n: business.length, table: <>{head('Bill', 'Customer', 'GSTIN', 'GST', ...TAX)}<tbody className="divide-y divide-line">{business.map((r, i) => <tr key={i}>{td(r.docNo)}{td(r.customer)}{td(r.customerGstin ?? '-')}{td(`${r.gstPercent}%`)}{tax(r)}</tr>)}</tbody></> },
          exempt: { n: s.exempt.length, table: <>{head('Buyer', 'Treatment', 'Value')}<tbody className="divide-y divide-line">{s.exempt.map((r, i) => <tr key={i}>{td(r.buyer)}{td(taxText({ taxCategory: r.category, gstPercent: 0 }))}{td(rupees(r.valuePaise))}</tr>)}</tbody></> },
          hsn: { n: s.hsn.length, table: <>{head('HSN or SAC', 'Buyer', 'Quantity', 'GST', ...TAX)}<tbody className="divide-y divide-line">{s.hsn.map((r, i) => <tr key={i}>{td(r.hsn || <span className="text-amber-700">Not entered</span>)}{td(r.buyer === 'B2B' ? 'Business' : 'Patient')}{td(`${r.quantity}${r.unit ? ` ${r.unit}` : ''}`)}{td(`${r.gstPercent}%`)}{tax(r)}</tr>)}</tbody></> },
          credit: { n: s.creditNotes.length, table: <>{head('Credit note', 'Against', 'Customer', 'GST', ...TAX)}<tbody className="divide-y divide-line">{s.creditNotes.map((r, i) => <tr key={i}>{td(r.docNo)}{td(r.against)}{td(r.customer)}{td(`${r.gstPercent}%`)}{tax(r)}</tr>)}</tbody></> },
          docs: { n: s.documents.length, table: <>{head('Paper', 'From', 'To', 'Total', 'Cancelled')}<tbody className="divide-y divide-line">{s.documents.map((r, i) => <tr key={i}>{td(r.nature)}{td(r.first)}{td(r.last)}{td(r.count)}{td(r.cancelled)}</tr>)}</tbody></> },
        }
        return (
          <>
            <Notice title={items.length > 1 ? 'Look at these first' : undefined} items={items} />
            <div className="grid gap-3 sm:grid-cols-3">{box('GST on bills', s.totals.sales, `${s.totals.documents} bills`)}{box('Taken off by credit notes', s.totals.credits, `${s.totals.creditNotes} notes`)}{box('Net GST', s.totals.net, 'bills less credit notes')}</div>
            <div className="flex flex-wrap items-center gap-2">
              {PARTS.map((p) => <button key={p.k} aria-pressed={part === p.k} onClick={() => setPart(p.k)} className={`rounded-full px-3.5 py-2 text-sm font-medium ring-1 focus-visible:ring-4 focus-visible:ring-brand-200 ${part === p.k ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white text-muted ring-line hover:text-ink'}`}>{p.label}</button>)}
              <Button variant="ghost" className="ml-auto !py-2" disabled={dl.isPending} onClick={() => dl.mutate()}><Download size={15} /> CSV</Button>
            </div>
            {dl.error && <p role="alert" className="text-sm text-red-600">{dl.error.message}</p>}
            <div className="max-h-96 overflow-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[640px] text-left text-sm">{body[part].table}</table>{body[part].n === 0 && <p className="py-8 text-center text-sm text-muted">Nothing here for these dates.</p>}</div>
          </>
        )
      }}</Load>
    </section>
  )
}
