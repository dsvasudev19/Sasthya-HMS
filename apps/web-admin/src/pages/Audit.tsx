import { istDate } from '@hms/contracts'
import { AUDIT_GROUPS, auditDetail, auditLink, auditWords, Empty, LoadError, Loading, PageHeader, Table, Toolbar } from '@hms/ui-web'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import Select from '../components/Select'
import { Button, inputCls } from '../components/ui'
import { canOpen } from '../lib/access'
import { api } from '../lib/api'
import { fmtDate, fmtTime } from '../lib/format'

interface Catalog { permissions: { key: string; label: string }[] }
interface Row { id: string; action: string; entity: string; entityId: string | null; actorName: string | null; meta: Record<string, unknown> | null; createdAt: string }

/** Who did what, and when. Read-only: the record itself cannot be changed by anyone. */
export default function Audit() {
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const get = (k: string) => params.get(k) ?? '', set = (k: string, v: string) => setParams((o) => { const n = new URLSearchParams(o); if (v) n.set(k, v); else n.delete(k); return n }, { replace: true })
  const group = get('about'), from = get('from'), to = get('to'), actor = get('by')
  const people = useQuery({ queryKey: ['team'], queryFn: () => api<{ members: { identityId: string; name: string | null }[] }>('/team'), enabled: can('team:manage') })
  const cat = useQuery({ queryKey: ['permissions'], queryFn: () => api<Catalog>('/permissions'), enabled: can('team:manage') })
  const permission = (k: string) => cat.data?.permissions.find((p) => p.key === k)?.label ?? k.replace(':', ', ')
  const q = useInfiniteQuery({
    queryKey: ['audit', group, from, to, actor],
    initialPageParam: '' as string,
    queryFn: ({ pageParam }) => api<{ rows: Row[]; next: string | null }>(`/audit?${new URLSearchParams({ limit: '50', ...(group ? { action: group } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), ...(actor ? { actor } : {}), ...(pageParam ? { before: pageParam } : {}) })}`),
    getNextPageParam: (last) => last.next ?? undefined,
  })
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [], filtered = !!(group || from || to || actor)
  return (
    <div className="pb-6">
      <PageHeader title="Audit trail" sub="Who did what, and when. Nobody can change or delete these entries." />
      <Toolbar>
        <div className="w-60"><Select value={group} onChange={(v) => set('about', v)} ariaLabel="About" options={AUDIT_GROUPS} /></div>
        {people.data && <div className="w-56"><Select value={actor} onChange={(v) => set('by', v)} ariaLabel="Person" options={[{ value: '', label: 'Everyone' }, ...people.data.members.map((p) => ({ value: p.identityId, label: p.name ?? 'No name' }))]} /></div>}
        <div className="flex flex-wrap items-center gap-2 text-sm"><input type="date" aria-label="From" className={`${inputCls} !w-40`} value={from} max={to || istDate()} onChange={(e) => set('from', e.target.value)} /><span className="text-muted">to</span><input type="date" aria-label="To" className={`${inputCls} !w-40`} value={to} min={from || undefined} max={istDate()} onChange={(e) => set('to', e.target.value)} /></div>
        {filtered && <Button variant="ghost" onClick={() => setParams({}, { replace: true })}>Clear</Button>}
      </Toolbar>
      {q.isLoading ? <Loading>Loading the audit trail…</Loading> : q.error && rows.length === 0 ? <LoadError what="The audit trail" error={q.error} retry={() => void q.refetch()} /> : rows.length === 0 ? <Empty>{filtered ? 'Nothing was recorded that matches. Try other dates or another person.' : 'Nothing has been recorded yet.'}</Empty> : (
        <Table label="Audit trail" minWidth={680} head={['When', 'Who', 'What', 'Details']}>
          {rows.map((r) => { const to = auditLink(r.entity, r.entityId), what = auditWords(r.action); return (
            <tr key={r.id} className="align-top">
              <td className="whitespace-nowrap px-4 py-3"><time dateTime={r.createdAt}>{fmtDate(r.createdAt)}<span className="block text-xs text-muted">{fmtTime(r.createdAt)}</span></time></td>
              <td className="px-4 py-3">{r.actorName ?? (typeof r.meta?.['by'] === 'string' && r.entity === 'support' ? r.meta['by'] : <span className="text-muted">The system</span>)}</td>
              <td className="px-4 py-3">{to && canOpen(to.split('?')[0]!, can) ? <Link to={to} className="font-medium text-brand-700 hover:underline">{what}</Link> : <span className="font-medium">{what}</span>}</td>
              <td className="break-words px-4 py-3 text-muted">{auditDetail(r.meta, permission)}</td>
            </tr>
          ) })}
        </Table>
      )}
      {q.hasNextPage && <div className="mt-4 text-center"><Button variant="ghost" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>{q.isFetchingNextPage ? 'Loading…' : 'Show older entries'}</Button></div>}
    </div>
  )
}
