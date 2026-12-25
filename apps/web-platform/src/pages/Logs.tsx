import { Bars, Button, ConfirmModal, Empty, inputCls, Kpi, LoadError, Loading, Modal, numCls, PageHeader, Panel, Pill, Problem, RowMenu, SearchBox, Select, Table, toast, Toolbar } from '@hms/ui-web'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pause, Play } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import { fmtDate, fmtWhen } from '../lib/format'
import { operatorWords } from '../lib/words'

type Level = 'INFO' | 'WARN' | 'ERROR' | 'SECURITY'
interface Log { id: string; createdAt: string; level: Level; source: string; message: string; route: string | null; method: string | null; status: number | null; durationMs: number | null; requestId: string | null; tenantId: string | null; tenantName: string | null; meta: unknown }
interface Stats { totals: Record<string, number>; series: { hour: string; level: string; n: number }[]; failingRoutes: { route: string; method: string; n: number }[]; noisyHospitals: { tenantId: string; name: string | null; n: number }[] }
const LEVEL: Record<Level, [string, string]> = { ERROR: ['Error', 'bg-red-100 text-red-700'], SECURITY: ['Security', 'bg-violet-100 text-violet-800'], WARN: ['Warning', 'bg-amber-100 text-amber-800'], INFO: ['Note', 'bg-surface text-muted ring-1 ring-line'] }
const KEYS = ['level', 'source', 'status', 'tenantId', 'q'] as const
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' })

export default function Logs() {
  const qc = useQueryClient(), [params, setParams] = useSearchParams()
  const f = Object.fromEntries(KEYS.map((k) => [k, params.get(k) ?? ''])) as Record<(typeof KEYS)[number], string>, filtered = KEYS.some((k) => f[k])
  const set = (k: (typeof KEYS)[number], v: string) => setParams((o) => { const n = new URLSearchParams(o); if (v) n.set(k, v); else n.delete(k); return n }, { replace: true })
  const [live, setLive] = useState(true), [sel, setSel] = useState<Log | null>(null), [older, setOlder] = useState<Log[]>([]), [next, setNext] = useState<string | null>(null), [purging, setPurging] = useState(false)
  const query = new URLSearchParams({ limit: '80', ...Object.fromEntries(Object.entries(f).filter(([k, v]) => v && (k !== 'status' || v.length === 3))) }).toString()
  // What is being read stays still: once older entries are on screen the list no longer refreshes by itself.
  const list = useQuery({ queryKey: ['logs', query], queryFn: () => api<{ rows: Log[]; next: string | null }>(`/platform/logs?${query}`), refetchInterval: live && older.length === 0 ? 5000 : false, placeholderData: keepPreviousData })
  const stats = useQuery({ queryKey: ['log-stats'], queryFn: () => api<Stats>('/platform/logs/stats?hours=24'), refetchInterval: 60_000 }).data
  useEffect(() => { setOlder([]); setNext(null) }, [query])
  const rows = [...(list.data?.rows ?? []), ...older], more = next ?? (older.length === 0 ? list.data?.next ?? null : null)
  const load = useMutation({ mutationFn: () => api<{ rows: Log[]; next: string | null }>(`/platform/logs?${query}&before=${encodeURIComponent(more!)}`), onSuccess: (r) => { setOlder((o) => [...o, ...r.rows]); setNext(r.next) } })
  const hours = Array.from({ length: 24 }, (_, i) => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 - (23 - i) * 3_600_000))
  const errorsAt = (h: Date) => (stats?.series ?? []).filter((x) => x.level === 'ERROR' && Math.abs(new Date(x.hour).getTime() - h.getTime()) < 1_800_000).reduce((a, x) => a + x.n, 0)
  return (
    <div>
      <PageHeader title="System logs" sub="What the service has recorded about its own work, newest first.">
        <Button variant="ghost" aria-pressed={live} onClick={() => setLive(!live)}>{live ? <><Pause size={15} /> Stop refreshing</> : <><Play size={15} /> Refresh by itself</>}</Button>
        <RowMenu label="More" items={[{ label: 'Delete old logs now', danger: true, onSelect: () => setPurging(true) }]} />
      </PageHeader>
      {stats && (
        <div className="mb-5 space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{(Object.keys(LEVEL) as Level[]).map((l) => <Kpi key={l} label={{ ERROR: 'Errors', SECURITY: 'Security events', WARN: 'Warnings', INFO: 'Notes' }[l]} value={(stats.totals[l] ?? 0).toLocaleString('en-IN')} sub="in 24 hours" onClick={() => set('level', f.level === l ? '' : l)} />)}</div>
          {(stats.totals.ERROR ?? 0) > 0 && <div className="grid items-start gap-4 lg:grid-cols-3">
            <Panel title="Errors by the hour"><Bars items={hours.map((h) => ({ label: h.toLocaleTimeString('en-IN', { hour: 'numeric', timeZone: 'Asia/Kolkata' }), value: errorsAt(h) }))} height={120} /></Panel>
            <Panel title="Where they happen"><ul className="text-sm">{stats.failingRoutes.map((r) => <li key={r.method + r.route}><button type="button" onClick={() => set('q', r.route)} className="flex min-h-9 w-full items-center justify-between gap-3 text-left hover:underline"><span className="truncate font-mono text-xs">{r.method} {r.route}</span><b>{r.n}</b></button></li>)}</ul></Panel>
            <Panel title="Hospitals with the most trouble">{stats.noisyHospitals.length === 0 ? <p className="text-sm text-muted">None.</p> : <ul className="text-sm">{stats.noisyHospitals.map((h) => <li key={h.tenantId}><button type="button" onClick={() => set('tenantId', h.tenantId)} className="flex min-h-9 w-full items-center justify-between gap-3 text-left hover:underline"><span className="truncate">{h.name ?? 'A hospital that was removed'}</span><b>{h.n}</b></button></li>)}</ul>}</Panel>
          </div>}
        </div>
      )}
      <Toolbar>
        <SearchBox value={f.q} onChange={(v) => set('q', v)} placeholder="Message, address or request number" label="Search the logs" className="w-80 max-sm:w-full" />
        <div className="w-40"><Select value={f.level} onChange={(v) => set('level', v)} ariaLabel="Kind" options={[{ value: '', label: 'Every kind' }, ...(Object.keys(LEVEL) as Level[]).map((l) => ({ value: l, label: LEVEL[l][0] }))]} /></div>
        <input className={`${inputCls} !w-32`} placeholder="Source" aria-label="Source" value={f.source} onChange={(e) => set('source', e.target.value)} />
        <input className={`${inputCls} !w-28`} placeholder="Status" aria-label="Status number" inputMode="numeric" maxLength={3} value={f.status} onChange={(e) => set('status', e.target.value.replace(/\D/g, ''))} />
        {f.tenantId && <Pill className="bg-brand-50 text-brand-800">Only {rows.find((r) => r.tenantId === f.tenantId)?.tenantName ?? stats?.noisyHospitals.find((h) => h.tenantId === f.tenantId)?.name ?? 'one hospital'}</Pill>}
        {filtered && <Button variant="ghost" onClick={() => setParams({}, { replace: true })}>Clear</Button>}
      </Toolbar>
      {list.isLoading ? <Loading /> : list.error && !rows.length ? <LoadError what="The logs" error={list.error} retry={() => void list.refetch()} /> : rows.length === 0 ? <Empty>{filtered ? 'No entry matches.' : 'Nothing has been recorded yet.'}</Empty> : (
        <Table label="System logs" minWidth={860} dense head={['When', 'Kind', 'What happened', 'Hospital', { label: 'Status', right: true }, { label: 'Took', right: true }]}>
          {rows.map((r) => (
            <tr key={r.id}><td className="whitespace-nowrap text-xs text-muted">{fmtDate(r.createdAt)}<span className="block">{clock(r.createdAt)}</span></td><td><Pill className={LEVEL[r.level][1]}>{LEVEL[r.level][0]}</Pill></td>
              <td className="max-w-lg"><button type="button" onClick={() => setSel(r)} className="block w-full truncate text-left hover:underline">{r.method && <span className="mr-1.5 font-mono text-xs font-semibold">{r.method}</span>}{r.source === 'platform' ? operatorWords(r.message) : r.message}</button><span className="text-xs text-muted">{r.source}</span></td>
              <td className="text-muted">{r.tenantName ?? '–'}</td><td className={numCls}>{r.status ?? ''}</td><td className={`${numCls} text-muted`}>{r.durationMs != null ? `${r.durationMs} ms` : ''}</td></tr>
          ))}
        </Table>
      )}
      <Problem error={load.error} />
      {more && <div className="mt-4 text-center"><Button variant="ghost" disabled={load.isPending} onClick={() => load.mutate()}>{load.isPending ? 'Loading…' : 'Show older entries'}</Button></div>}
      {sel && (
        <Modal title={LEVEL[sel.level][0]} size="lg" onClose={() => setSel(null)}>
          <div className="space-y-4 text-sm"><p className="break-words font-semibold">{sel.message}</p>
            <dl className="divide-y divide-line">{([['When', `${fmtWhen(sel.createdAt)} (${clock(sel.createdAt)})`], ['Source', sel.source], ['Address', sel.route ? `${sel.method ?? ''} ${sel.route}` : null], ['Status', sel.status], ['Took', sel.durationMs != null ? `${sel.durationMs} ms` : null], ['Hospital', sel.tenantName], ['Request number', sel.requestId]] as const).filter(([, v]) => v != null && v !== '').map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2"><dt className="text-muted">{k}</dt><dd className="select-all break-all text-right">{v}</dd></div>)}</dl>
            {sel.meta != null && <pre className="max-h-72 overflow-auto rounded-xl bg-surface p-3 text-xs">{JSON.stringify(sel.meta, null, 2)}</pre>}
            {sel.requestId && <Button variant="ghost" onClick={() => { setParams({ q: sel.requestId! }, { replace: true }); setSel(null) }}>Show everything in this request</Button>}</div>
        </Modal>
      )}
      {purging && <ConfirmModal title="Delete old logs now?" action="Delete them" danger onClose={() => setPurging(false)} onConfirm={() => api<{ removed: number }>('/platform/logs', { method: 'DELETE' }).then((r) => { toast(`${r.removed.toLocaleString('en-IN')} old entries deleted`); for (const k of ['logs', 'log-stats']) void qc.invalidateQueries({ queryKey: [k] }) })}><p>Entries older than the time set on the System page are deleted for good. This also happens by itself every day. The audits are never touched.</p></ConfirmModal>}
    </div>
  )
}
