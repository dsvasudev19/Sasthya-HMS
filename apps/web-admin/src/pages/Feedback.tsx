import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Kpi, LineChart, Panel } from '../components/charts'
import { Empty, Load } from '../components/States'
import { PageHeader, Table } from '../components/ui'
import { api } from '../lib/api'
import { drName } from '../lib/doctors'
import { fmtDate } from '../lib/format'

interface F { days: number; sent: number; responses: number; responseRatePct: number; nps: number | null; average: number | null; promoters: number; passives: number; detractors: number; weeks: { weekEnding: string; responses: number; nps: number | null }[]; byDoctor: { doctorId: string; doctor: string | null; responses: number; nps: number | null; average: number }[]; comments: { id: string; score: number; comment: string; patient: string | null; at: string; context: string }[] }
const CONTEXT: Record<string, string> = { VISIT: 'after a visit', ADMISSION: 'after a stay' }

export default function Feedback() {
  const q = useQuery({ queryKey: ['feedback'], queryFn: () => api<F>('/feedback') })
  return (
    <div className="space-y-5 pb-6">
      <PageHeader title="Feedback" sub={q.data ? `What patients answered in the last ${q.data.days} days. They are sent a link after a visit or a stay.` : 'What patients answered after a visit or a stay.'} />
      <Load q={q} what="The feedback">{(f) => {
        // A week without answers has no score, which is not the same as a score of zero.
        const weeks = f.weeks.filter((w) => w.nps !== null)
        return (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Kpi label="Recommendation score" value={f.nps ?? '-'} sub="from -100 to 100: those who gave 9 or 10, less those who gave 0 to 6, in percent" />
              <Kpi label="Average answer" value={f.average !== null ? `${f.average} of 10` : '-'} />
              <Kpi label="Answers" value={f.responses} sub={f.sent ? `${f.responseRatePct}% of ${f.sent} asked` : 'nobody was asked yet'} />
              <Kpi label="Unhappy patients" value={f.detractors} tone={f.detractors ? 'warn' : 'plain'} sub="gave 0 to 6" />
            </div>
            {f.responses === 0 ? <div className="rounded-2xl ring-1 ring-line"><Empty>No answers yet. The link goes out with the messages after a visit, once messages are connected.</Empty></div> : (
              <>
                <Panel title="What patients wrote, the unhappiest first">
                  {f.comments.length === 0 ? <p className="text-sm text-muted">Nobody has written a comment yet.</p> : <ul className="divide-y divide-line">{f.comments.map((c) => <li key={c.id} className="flex gap-3 py-3 text-sm first:pt-0 last:pb-0"><span className={clsx('grid size-9 shrink-0 place-items-center rounded-xl font-bold tabular-nums', c.score <= 6 ? 'bg-amber-100 text-amber-800' : 'bg-brand-100 text-brand-800')} title={`${c.score} of 10`}>{c.score}</span><div><p>{c.comment}</p><p className="mt-0.5 text-xs text-muted">{[c.patient ?? 'Name not given', CONTEXT[c.context], fmtDate(c.at)].filter(Boolean).join(', ')}</p></div></li>)}</ul>}
                </Panel>
                <div className="grid gap-5 lg:grid-cols-2">
                  <Panel title="By doctor"><Table label="Answers by doctor" minWidth={420} dense head={['Doctor', { label: 'Answers', right: true }, { label: 'Average', right: true }, { label: 'Score', right: true }]} empty={f.byDoctor.length === 0 && <Empty>No answer is linked to a doctor yet.</Empty>}>{f.byDoctor.map((d) => <tr key={d.doctorId}><td className="font-medium">{drName(d.doctor)}</td><td className="text-right tabular-nums">{d.responses}</td><td className="text-right tabular-nums">{d.average}</td><td className="text-right tabular-nums">{d.nps ?? '-'}</td></tr>)}</Table></Panel>
                  <Panel title="Score by week">{weeks.length < 2 ? <Empty>Shown once there are answers in two weeks.</Empty> : <LineChart labels={weeks.map((w) => fmtDate(w.weekEnding))} series={[{ name: 'Score', values: weeks.map((w) => w.nps!) }]} height={180} />}</Panel>
                </div>
              </>
            )}
          </>
        )
      }}</Load>
    </div>
  )
}
