import { Empty, numCls, Table } from '@hms/ui-web'
import { istDate } from '@hms/contracts'
import Select from '../../components/Select'
import { useMutation } from '@tanstack/react-query'
import { Download, FileDown } from 'lucide-react'
import { useState } from 'react'
import { Load, Notice } from '../../components/States'
import { Button, Field, inputCls } from '../../components/ui'
import { downloadFile, openFile } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { usePaged } from '../../lib/paged'

interface Row { date: string; branch: string; billNo: string; patient: string; patientAddress: string; prescriber: string; prescriberAddress: string; prescriberRegNo: string; medicine: string; maker: string; batchNo: string; expiry: string; qty: number; returnedQty: number }
interface Register { from: string; to: string; schedule: string; unclassified: number }
type Schedule = 'H1' | 'H' | 'X'
const NOTE: Record<Schedule, string> = {
  H1: 'The separate Schedule H1 register: prescriber, patient, medicine and quantity. Keep it for three years and open it for inspection.',
  H: 'Schedule H medicines sold, with the prescriber recorded at the counter.',
  X: 'A working copy only. The law also asks for a bound, page-numbered register and the second copy of each prescription on paper.',
}

/** Read straight from the sales, so it always matches the bills and nobody can edit it. */
export default function Registers({ from, to }: { from: string; to: string }) {
  const [schedule, setSchedule] = useState<Schedule>('H1')
  const [range, setRange] = useState({ from, to })
  const today = istDate()
  const path = `/pharmacy/registers?schedule=${schedule}&from=${range.from}&to=${range.to}`
  const q = usePaged<Row, Register>(['registers'], '/pharmacy/registers', { schedule, from: range.from, to: range.to }, { enabled: !!range.from && !!range.to && range.from <= range.to })
  const file = useMutation({ mutationFn: (f: 'pdf' | 'csv') => (f === 'pdf' ? openFile(`${path}&format=pdf`) : downloadFile(`${path}&format=csv`, `schedule-${schedule.toLowerCase()}-register-${range.from}-to-${range.to}.csv`)) })
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Register" className="w-44"><Select value={schedule} onChange={setSchedule} ariaLabel="Register" options={[{ value: 'H1', label: 'Schedule H1' }, { value: 'H', label: 'Schedule H' }, { value: 'X', label: 'Schedule X' }]} /></Field>
        <div className="w-40"><Field label="From"><input type="date" className={inputCls} value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field></div>
        <div className="w-40"><Field label="To"><input type="date" className={inputCls} value={range.to} min={range.from} max={today} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field></div>
        <span className="ml-auto flex gap-2"><Button variant="ghost" disabled={!q.data || file.isPending} onClick={() => file.mutate('pdf')}><FileDown size={16} /> PDF</Button><Button variant="ghost" disabled={!q.data || file.isPending} onClick={() => file.mutate('csv')}><Download size={16} /> CSV</Button></span>
      </div>
      <p className="text-sm text-muted">{NOTE[schedule]}</p>
      {file.error && <p role="alert" className="text-sm text-red-600">{file.error.message}</p>}
      <Load q={q} what="The register">{(r) => (
        <>
          {r.unclassified > 0 && <Notice title={`${r.unclassified} ${r.unclassified === 1 ? 'sale is' : 'sales are'} not in any register`}>They were made while the medicine was only marked “scheduled”, without saying H, H1 or X. Choose the class under Inventory, Tax check. The pharmacist decides whether these sales belong here and writes them in by hand.</Notice>}
          <Table label={`Schedule ${schedule} register`} minWidth={900} head={['Date', 'Bill', 'Patient', 'Prescriber', 'Medicine', 'Batch', { label: 'Quantity', right: true }]} empty={r.total ? undefined : <Empty>No Schedule {schedule} sales in these dates.</Empty>}>
            {r.rows.map((x, i) => (
              <tr key={i} className="[&_td]:!align-top"><td className="whitespace-nowrap">{fmtDate(x.date)}</td><td><span className="font-semibold">{x.billNo}</span><span className="block text-xs text-muted">{x.branch}</span></td>
                <td>{x.patient}{x.patientAddress && <span className="block text-xs text-muted">{x.patientAddress}</span>}</td>
                <td>{x.prescriber || '-'}<span className="block text-xs text-muted">{[x.prescriberRegNo, x.prescriberAddress].filter(Boolean).join(' · ')}</span></td>
                <td className="font-medium">{x.medicine}<span className="block text-xs font-normal text-muted">{x.maker}</span></td><td>{x.batchNo}<span className="block whitespace-nowrap text-xs text-muted">exp {fmtDate(x.expiry)}</span></td>
                <td className={numCls}>{x.qty}{x.returnedQty > 0 && <span className="block text-xs text-muted">{x.returnedQty} returned later</span>}</td></tr>
            ))}
          </Table>
          {q.pager}
        </>
      )}</Load>
    </div>
  )
}
