import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Empty, Load } from '../../../components/States'
import { Modal, numCls, PageHeader, rowCls, Table } from '../../../components/ui'
import { api } from '../../../lib/api'
import { rupees } from '../../../lib/format'
import { fmtDate } from '../kit'
import { days, month, OpenPdf, SlipLines, type Slip } from './shared'

type Mine = Omit<Slip, 'flags'> & { kind: string; paidOn: string | null }
/** What each person was paid, once it is paid. Nobody else's is ever sent here. */
export default function MyPayslips() {
  const q = useQuery({ queryKey: ['payroll', 'me'], queryFn: () => api<Mine[]>('/payroll/me') }), [open, setOpen] = useState<Mine | null>(null)
  return (
    <div className="pb-6">
      <PageHeader title="My payslips" sub="Only you see this page." />
      <Load q={q} what="Your payslips">{(rows) => (
        <Table label="My payslips" minWidth={620} head={['Month', { label: 'Days paid', right: true }, { label: 'Gross', right: true }, { label: 'Deductions', right: true }, { label: 'Net pay', right: true }, 'Paid on', { label: '', sr: 'Payslip' }]} empty={!rows.length && <Empty>No payslips yet. One appears here when a month has been paid.</Empty>}>
          {rows.map((s) => <tr key={s.id} className={rowCls} onClick={() => setOpen(s)}><td><button className="font-semibold text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); setOpen(s) }}>{month(s.period)}</button>{s.kind === 'FINAL' && <span className="block text-xs text-muted">Final settlement</span>}</td><td className={numCls}>{days(s.paidHalfDays)}</td><td className={numCls}>{rupees(s.grossPaise)}</td><td className={numCls}>{rupees(s.deductionsPaise)}</td><td className={`${numCls} font-semibold`}>{rupees(s.netPaise)}</td><td className="whitespace-nowrap">{fmtDate(s.paidOn)}</td><td className="text-right" onClick={(e) => e.stopPropagation()}><OpenPdf path={`/payroll/me/${s.id}/pdf`}>PDF</OpenPdf></td></tr>)}
        </Table>
      )}</Load>
      {open && <Modal title={month(open.period)} size="lg" onClose={() => setOpen(null)}><SlipLines s={open} /></Modal>}
    </div>
  )
}
