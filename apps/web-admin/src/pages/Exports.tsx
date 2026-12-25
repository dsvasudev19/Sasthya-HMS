import { Empty, numCls, PageHeader, Pill, RowMenu, Table, toast, Toolbar } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpenCheck, Download, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import { useAsk } from '../components/Ask'
import GstSummary from '../components/GstSummary'
import Period, { usePeriod } from '../components/Period'
import Select from '../components/Select'
import { Load, Problem } from '../components/States'
import { Button, Field, inputCls, Modal } from '../components/ui'
import { api, downloadFile } from '../lib/api'
import { fmtDate } from '../lib/format'
import { usePaged } from '../lib/paged'
import { fieldError, restOf } from '../lib/unsaved'

interface Rep { key: string; label: string }
interface Sched { id: string; name: string; report: string; frequency: string; active: boolean; notifyEmail: boolean; lastRunAt: string | null }
interface Run { id: string; report: string; fromDate: string; toDate: string; rows: number; createdAt: string; schedule: { name: string } | null }
const FREQ = { DAILY: 'Every morning, for the day before', WEEKLY: 'Every Monday, for the week before', MONTHLY: 'On the 1st, for the month before' } as Record<string, string>
const WHAT: Record<string, string> = {
  COLLECTIONS: 'Every payment, deposit and refund, by the day it counts for', DISCOUNTS: 'Bills with a discount, who gave it and why', GST_REGISTER: 'Every bill and credit note, by rate', DOCTOR_SHARE: 'What each doctor earned the hospital, and their share',
  RECEIVABLES: 'Bills still open today', CLAIMS: 'Claims with what was asked, approved and paid', GST_PURCHASES: 'GST on the bills of your suppliers',
}

/** Spreadsheets for the accountant. The GST parts are downloaded where their figures are shown. */
export default function Exports() {
  const ask = useAsk(), qc = useQueryClient()
  const { can } = useAuth()
  const [params] = useSearchParams()
  const everyBranch = can('branches:all'), period = usePeriod('last'), { from, to } = period
  const reports = useQuery({ queryKey: ['export-reports'], queryFn: () => api<Rep[]>('/exports/reports') })
  const scheds = usePaged<Sched>(['export-scheds'], '/exports/schedules/list', {}, { size: 10, enabled: everyBranch })
  const runs = usePaged<Run>(['export-runs'], '/exports/runs', {}, { size: 10, enabled: everyBranch })
  const [adding, setAdding] = useState(false)
  const get = useMutation({ mutationFn: (v: { path: string; name: string }) => downloadFile(v.path, v.name) })
  const run = useMutation({ mutationFn: (s: Sched) => api(`/exports/schedules/${s.id}/run`, { method: 'POST', body: '{}' }), onSuccess: (_, s) => { toast(`“${s.name}” is ready to download`); for (const k of ['export-runs', 'export-scheds']) void qc.invalidateQueries({ queryKey: [k] }) } })
  const stop = useMutation({ mutationFn: (s: Sched) => api(`/exports/schedules/${s.id}`, { method: 'DELETE' }), onSuccess: (_, s) => { toast(`“${s.name}” stopped`); void qc.invalidateQueries({ queryKey: ['export-scheds'] }) } })
  const label = (k: string) => reports.data?.find((r) => r.key === k)?.label ?? 'Report'
  const wanted = params.get('report'), busy = get.isPending ? get.variables.path : null
  return (
    <div className="space-y-8 pb-6">
      <div>
        <PageHeader title="Exports" sub="Registers and GST figures for your accountant. The files open in Excel.">{everyBranch && can('billing:read') && <Link to="/exports/accounting" className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold outline-none ring-1 ring-line hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200"><BookOpenCheck size={16} /> Tally and other accounts</Link>}</PageHeader>
        <Toolbar><Period p={period} /></Toolbar>
        <Problem error={get.error} />
        <Load q={reports} what="The list of reports">{(list) => (
          <Table label="Registers" minWidth={560} head={['Register', 'What is in it', { label: '', sr: 'Actions' }]}>
            {list.filter((r) => WHAT[r.key]).map((r) => { const path = `/exports/${r.key}?from=${from}&to=${to}`; return <tr key={r.key} className={r.key === wanted ? 'bg-brand-50' : undefined}><td className="whitespace-nowrap font-medium">{r.label}</td><td className="text-muted">{WHAT[r.key]}</td><td className="text-right"><Button size="sm" variant="ghost" disabled={!!busy} onClick={() => get.mutate({ path, name: `${r.key.toLowerCase()}-${from}-to-${to}.csv` })}><Download size={14} /> {busy === path ? 'Preparing…' : 'Download'}</Button></td></tr> })}
          </Table>
        )}</Load>
        <p className="mt-2 text-xs text-muted">Each download is noted in the audit trail with your name.</p>
      </div>
      {can('billing:read') && <GstSummary from={from} to={to} />}
      {/* Scheduled reports cover the whole hospital, so they are for people who may see every branch. */}
      {everyBranch && (
        <section>
          <div className="mb-3 flex flex-wrap items-center gap-3"><div className="mr-auto"><h2 className="font-semibold">Scheduled reports</h2><p className="text-sm text-muted">Reports for the whole hospital that are made on a fixed day and wait here.</p></div><Button variant="ghost" onClick={() => setAdding(true)}><Plus size={16} /> Schedule a report</Button></div>
          <Problem error={run.error ?? stop.error} />
          <div className="grid items-start gap-5 xl:grid-cols-2">
            <div><Load q={scheds} what="The schedules">{({ rows: on }) => (
              <Table label="Scheduled reports" minWidth={420} head={['Report', 'When', { label: '', sr: 'Actions' }]} empty={on.length ? undefined : <Empty>Nothing is scheduled.</Empty>}>
                {on.map((s) => <tr key={s.id}><td><span className="font-medium">{s.name}</span><span className="block text-xs text-muted">{label(s.report)}{s.notifyEmail ? ', tells you by email' : ''}</span></td><td className="text-muted">{FREQ[s.frequency]}{s.lastRunAt && <span className="block text-xs">last made {fmtDate(s.lastRunAt)}</span>}</td><td className="text-right"><RowMenu label={`Actions for ${s.name}`} items={[{ label: 'Make it now', disabled: run.isPending, onSelect: () => run.mutate(s) }, { label: 'Stop it', danger: true, onSelect: () => void ask({ title: `Stop “${s.name}”?`, body: 'Reports already made stay in the list.', yes: 'Stop it', danger: true }).then((v) => v !== null && stop.mutate(s)) }]} /></td></tr>)}
              </Table>)}</Load>{scheds.pager}</div>
            <div><Load q={runs} what="The finished reports">{({ rows: list }) => (
              <Table label="Ready to download" minWidth={420} head={['Ready', { label: 'Rows', right: true }, { label: '', sr: 'Actions' }]} empty={list.length ? undefined : <Empty>Reports appear here once they are made.</Empty>}>
                {list.map((r) => <tr key={r.id}><td><span className="font-medium">{label(r.report)}</span>{r.schedule && <Pill className="ml-2 bg-surface text-muted ring-1 ring-line">{r.schedule.name}</Pill>}<span className="block text-xs text-muted">{fmtDate(r.fromDate)} to {fmtDate(r.toDate)}</span></td><td className={numCls}>{r.rows}</td><td className="text-right"><Button size="sm" variant="ghost" disabled={!!busy} aria-label={`Download ${label(r.report)}, ${fmtDate(r.fromDate)}`} onClick={() => get.mutate({ path: `/exports/runs/${r.id}/download`, name: `${r.report.toLowerCase()}-${r.fromDate.slice(0, 10)}.csv` })}><Download size={14} /></Button></td></tr>)}
              </Table>
            )}</Load>{runs.pager}</div>
          </div>
        </section>
      )}
      {adding && <Schedule reports={reports.data ?? []} onClose={() => setAdding(false)} />}
    </div>
  )
}

function Schedule({ reports, onClose }: { reports: Rep[]; onClose: () => void }) {
  const qc = useQueryClient()
  const { me } = useAuth()
  const [f, setF] = useState({ name: '', report: '', frequency: 'MONTHLY', notifyEmail: false })
  const create = useMutation({ mutationFn: () => api('/exports/schedules', { method: 'POST', body: JSON.stringify(f) }), onSuccess: () => { toast(`“${f.name}” is scheduled`); void qc.invalidateQueries({ queryKey: ['export-scheds'] }); onClose() } })
  const ok = f.name.trim().length > 1 && !!f.report
  return (
    <Modal title="Schedule a report" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ok && !create.isPending) create.mutate() }}>
        <Field label="Report" required><Select value={f.report} onChange={(report) => setF({ ...f, report, name: f.name || (reports.find((r) => r.key === report)?.label ?? '') })} placeholder="Choose the report" ariaLabel="Report" options={reports.map((r) => ({ value: r.key, label: r.label }))} /></Field>
        <Field label="When" required><Select value={f.frequency} onChange={(frequency) => setF({ ...f, frequency })} ariaLabel="When" options={Object.entries(FREQ).map(([value, l]) => ({ value, label: l }))} /></Field>
        <Field label="Name" required error={fieldError(create.error, 'name')}><input className={inputCls} maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" disabled={me?.services?.email === false} checked={f.notifyEmail} onChange={(e) => setF({ ...f, notifyEmail: e.target.checked })} /> Tell me by email when it is ready{me?.services?.email === false && ' (no email service is connected here)'}</label>
        <Problem error={restOf(create.error, 'name')} />
        <Button type="submit" className="w-full" disabled={!ok || create.isPending}>{create.isPending ? 'Saving…' : 'Schedule it'}</Button>
      </form>
    </Modal>
  )
}
