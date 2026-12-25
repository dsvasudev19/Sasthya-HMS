import { istDate } from '@hms/contracts'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Empty, Load, Pill } from '../../components/States'
import { Button, inputCls, Modal, numCls, Table, Toolbar } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { toast } from '../../components/ui'
import { DownloadButton, PILL, when } from '../plant/parts'

interface Figure { key: string; label: string; unit: string; better: 'lower' | 'higher' | null; numeratorText: string; denominatorText: string; missingText: string; note: string | null; value: number | null; median: number | null; numerator: number; denominator: number; missing: number; before?: number | null }
interface List extends Figure { how: 'average' | 'share' | 'rate'; total: number; rows: { ref: string; what: string; at: string; href: string; hit: boolean | null; value: number | null; weight?: number }[] }
const n = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 1 })
const month = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })

function Behind({ f, m, onClose }: { f: Figure; m: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['quality', 'behind', f.key, m], queryFn: () => api<List>(`/quality/indicators/${f.key}?month=${m}`) }), [only, setOnly] = useState(false)
  return (
    <Modal title={f.label} onClose={onClose} size="xl" dirty={false}><div className="space-y-4 text-sm">
      <dl className="space-y-1"><div><dt className="inline font-semibold">Counted: </dt><dd className="inline">{f.numeratorText} ({n(f.numerator)})</dd></div><div><dt className="inline font-semibold">Out of: </dt><dd className="inline">{f.denominatorText} ({n(f.denominator)})</dd></div>{f.missing > 0 && <div className="text-amber-800"><dt className="inline font-semibold">Could not be counted: </dt><dd className="inline">{f.missing}. {f.missingText}</dd></div>}</dl>{f.note && <p className="text-muted">{f.note}</p>}
      {f.missing > 0 && <label className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={only} onChange={(e) => setOnly(e.target.checked)} />Only what could not be counted</label>}
      <Load q={q} what="The records">{(d) => { const rows = only ? d.rows.filter((r) => r.hit === null) : d.rows; return <>
        <Table label={`Records behind ${f.label}`} minWidth={560} head={['Record', 'What', 'When', { label: d.how === 'average' ? `Value (${d.unit})` : 'Counted', right: true }]} empty={rows.length === 0 && <Empty>No record in this month.</Empty>}>{rows.map((r, i) => <tr key={i}><td><Link className="font-semibold text-brand-700 hover:underline" to={r.href}>{r.ref}</Link></td><td>{r.what}</td><td className="whitespace-nowrap">{when(r.at)}</td><td className={numCls}>{r.hit === null ? <Pill className={PILL.warn}>Not countable</Pill> : r.value !== null ? n(r.value) : r.weight !== undefined ? `${n(r.weight)} days` : r.hit ? 'Yes' : 'No'}</td></tr>)}</Table>
        {d.total > d.rows.length && <p className="text-xs text-muted">The first {n(d.rows.length)} of {n(d.total)}. All of them are in the figure.</p>}</> }}</Load>
    </div></Modal>
  )
}

/** Figures from the hospital's own records. What could not be counted is said beside each. */
export default function Indicators() {
  const [m, setM] = useState(istDate().slice(0, 7)), [open, setOpen] = useState<Figure | null>(null)
  const q = useQuery({ queryKey: ['quality', 'indicators', m], queryFn: () => api<{ running: boolean; indicators: Figure[] }>(`/quality/indicators?month=${m}`), enabled: !!m })
  return (
    <div className="space-y-4">
      <Toolbar><label className="flex items-center gap-2 text-sm">Month <input type="month" className={`${inputCls} !w-44`} max={istDate().slice(0, 7)} value={m} onChange={(e) => setM(e.target.value)} /></label><span className="mr-auto" /><DownloadButton path={`/quality/report.csv?month=${m}`} name={`quality-${m}.csv`}>Spreadsheet</DownloadButton><Button variant="ghost" onClick={() => void openFile(`/quality/report.pdf?month=${m}`).catch((e: Error) => toast(e.message, 'bad'))}>Report (PDF)</Button></Toolbar>
      <p className="text-sm text-muted">Worked out from what your staff record here. It helps you collect evidence for your quality work; it is no accreditation.</p>
      <Load q={q} what="The indicators">{(d) => <>{d.running && <p className="text-sm text-amber-800">{month(m)} is not over, so these figures still change.</p>}
        <Table label={`Indicators, ${month(m)}`} minWidth={760} head={['Indicator', { label: 'Value', right: true }, { label: 'Out of', right: true }, { label: 'Could not be counted', right: true }, { label: 'Month before', right: true }]} empty={d.indicators.length === 0 && <Empty>None of the modules these figures come from is switched on.</Empty>}>{d.indicators.map((f) => (
          <tr key={f.key}><td><button type="button" className="text-left font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-300" onClick={() => setOpen(f)}>{f.label}</button><p className="text-xs text-muted">{f.better === 'lower' ? 'Lower is better' : f.better === 'higher' ? 'Higher is better' : 'Neither high nor low is better by itself'}</p></td>
            <td className={numCls}>{f.value === null ? <span className="text-muted">Nothing to count</span> : <><b className="font-semibold">{n(f.value)}</b> {f.unit}{f.median !== null && <p className="text-xs text-muted">middle value {n(f.median)}</p>}</>}</td><td className={numCls}>{n(f.denominator)}</td><td className={`${numCls} ${f.missing ? 'font-semibold text-amber-800' : 'text-muted'}`}>{f.missing || '-'}</td><td className={`${numCls} text-muted`}>{f.before === null || f.before === undefined ? '-' : n(f.before)}</td></tr>))}</Table></>}</Load>
      {open && <Behind f={open} m={m} onClose={() => setOpen(null)} />}
    </div>
  )
}
