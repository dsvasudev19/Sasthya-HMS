import { type Column, Empty, Kpi, numCls, Table } from '@hms/ui-web'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { useState } from 'react'
import { api, downloadFile } from '../lib/api'
import { rupees } from '../lib/format'
import { taxText } from '../lib/tax'
import type { TaxCategory } from '@hms/billing-core/gst'
import { Load, Notice } from './States'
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
    <section className="space-y-4">
      <div><h2 className="font-semibold">GST summary</h2><p className="text-sm text-muted">For the dates above and the branch you are viewing, arranged like GSTR-1. Your accountant checks it and files the return; nothing is sent to the GST portal from here.</p></div>
      <Load q={q} what="The GST summary">{(s) => {
        const a = s.attention
        const items = [
          a.receipts.bills > 0 && `${a.receipts.bills} bills (${rupees(a.receipts.totalPaise)}) were plain receipts, because no GSTIN was in use. They are not in the figures below.`,
          a.withoutGstin > 0 && `${a.withoutGstin} bills charged GST without a GSTIN on them.`,
          a.undecidedPaise > 0 && `${rupees(a.undecidedPaise)} was billed for items whose GST has not been decided. Settle them under Settings, Price list.`,
          a.withoutHsnPaise > 0 && `${rupees(a.withoutHsnPaise)} of sales have no HSN or SAC code.`,
          a.lateCreditNotes.length > 0 && `${a.lateCreditNotes.length} credit notes came after 30 November of the next year, so their GST (${rupees(a.lateCreditNotes.reduce((n, x) => n + x.taxPaise, 0))}) is not taken off.`,
        ].filter((x): x is string => !!x)
        const box = (label: string, v: Sums, sub: string) => <Kpi label={label} value={rupees(v.cgstPaise + v.sgstPaise + v.igstPaise)} sub={`on ${rupees(v.valuePaise)}, ${sub}`} />
        const num = (label: string): Column => ({ label, right: true }), TAX = ['Taxable value', 'CGST', 'SGST/UTGST', 'IGST'].map(num)
        const tax = (r: Sums) => <>{[r.valuePaise, r.cgstPaise, r.sgstPaise, r.igstPaise].map((v, i) => <td key={i} className={numCls}>{rupees(v)}</td>)}</>
        const rate = (r: { gstPercent: number }) => <td className={numCls}>{r.gstPercent}%</td>
        const business = [...s.b2b, ...s.b2cLarge]
        const body: Record<Part, { head: (string | Column)[]; rows: React.ReactNode[] }> = {
          b2c: { head: ['State', num('GST'), ...TAX], rows: s.b2c.map((r, i) => <tr key={i}><td>{r.place}</td>{rate(r)}{tax(r)}</tr>) },
          b2b: { head: ['Bill', 'Customer', 'GSTIN', num('GST'), ...TAX], rows: business.map((r, i) => <tr key={i}><td className="whitespace-nowrap font-medium">{r.docNo}</td><td>{r.customer}</td><td>{r.customerGstin || '-'}</td>{rate(r)}{tax(r)}</tr>) },
          exempt: { head: ['Buyer', 'Treatment', num('Value')], rows: s.exempt.map((r, i) => <tr key={i}><td>{r.buyer}</td><td>{taxText({ taxCategory: r.category, gstPercent: 0 })}</td><td className={numCls}>{rupees(r.valuePaise)}</td></tr>) },
          hsn: { head: ['HSN or SAC', 'Buyer', num('Quantity'), num('GST'), ...TAX], rows: s.hsn.map((r, i) => <tr key={i}><td>{r.hsn || <span className="text-amber-800">Not entered</span>}</td><td>{r.buyer === 'B2B' ? 'Business' : 'Patient'}</td><td className={numCls}>{r.quantity}{r.unit ? ` ${r.unit}` : ''}</td>{rate(r)}{tax(r)}</tr>) },
          credit: { head: ['Credit note', 'Against', 'Customer', num('GST'), ...TAX], rows: s.creditNotes.map((r, i) => <tr key={i}><td className="whitespace-nowrap font-medium">{r.docNo}</td><td className="whitespace-nowrap">{r.against}</td><td>{r.customer}</td>{rate(r)}{tax(r)}</tr>) },
          docs: { head: ['Paper', 'From', 'To', num('Total'), num('Cancelled')], rows: s.documents.map((r, i) => <tr key={i}><td>{r.nature}</td><td className="whitespace-nowrap">{r.first}</td><td className="whitespace-nowrap">{r.last}</td><td className={numCls}>{r.count}</td><td className={numCls}>{r.cancelled}</td></tr>) },
        }
        return (
          <>
            <Notice title={items.length > 1 ? 'Look at these first' : undefined} items={items} />
            <div className="grid gap-3 sm:grid-cols-3">{box('GST on bills', s.totals.sales, `${s.totals.documents} bills`)}{box('Taken off by credit notes', s.totals.credits, `${s.totals.creditNotes} notes`)}{box('Net GST', s.totals.net, 'bills less credit notes')}</div>
            <div className="flex flex-wrap items-center gap-2">
              {PARTS.map((p) => <button key={p.k} aria-pressed={part === p.k} onClick={() => setPart(p.k)} className={`rounded-xl px-3.5 py-2 text-sm font-medium outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200 ${part === p.k ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-muted ring-line hover:text-ink'}`}>{p.label}</button>)}
              <Button variant="ghost" className="ml-auto" disabled={dl.isPending} onClick={() => dl.mutate()}><Download size={15} /> CSV</Button>
            </div>
            {dl.error && <p role="alert" className="text-sm text-red-600">{dl.error.message}</p>}
            <Table label={PARTS.find((p) => p.k === part)!.label} minWidth={760} dense head={body[part].head} empty={body[part].rows.length ? undefined : <Empty>Nothing here for these dates.</Empty>}>{body[part].rows}</Table>
          </>
        )
      }}</Load>
    </section>
  )
}
