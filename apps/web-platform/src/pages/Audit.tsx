import { Button, Empty, LoadError, Loading, PageHeader, SearchBox, Select, Table, Toolbar } from '@hms/ui-web'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import { fmtWhen } from '../lib/format'
import { useDebounced, usePaged } from '../lib/paged'
import { OPERATOR_GROUPS, operatorDetail, operatorWords } from '../lib/words'

interface Row { id: string; action: string; operatorName: string | null; targetTenantId: string | null; tenantName: string | null; createdAt: string; meta: unknown }

/** Every change an operator made, in words. */
export function OperatorTrail({ tenantId, action = '' }: { tenantId?: string; action?: string }) {
  const q = useInfiniteQuery({
    queryKey: ['audit', tenantId ?? '', action], initialPageParam: '' as string,
    queryFn: ({ pageParam }) => api<{ rows: Row[]; next: string | null }>(`/platform/audit?${new URLSearchParams({ limit: '60', ...(action ? { action } : {}), ...(tenantId ? { tenantId } : {}), ...(pageParam ? { before: pageParam } : {}) })}`),
    getNextPageParam: (l) => l.next ?? undefined,
  })
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? []
  if (q.isLoading) return <Loading />
  if (q.error && !rows.length) return <LoadError what="The operator audit" error={q.error} retry={() => void q.refetch()} />
  if (!rows.length) return <Empty>Nothing has been recorded{action || tenantId ? ' that matches' : ' yet'}.</Empty>
  return (
    <>
      <Table label="Operator audit" minWidth={680} head={['When', 'Who', 'What', ...(tenantId ? [] : ['Hospital']), 'Details']}>
        {rows.map((r) => (
          <tr key={r.id} className="align-top"><td className="whitespace-nowrap px-4 py-3 text-muted">{fmtWhen(r.createdAt)}</td><td className="px-4 py-3">{r.operatorName ?? 'An operator'}</td><td className="px-4 py-3 font-medium">{operatorWords(r.action)}</td>
            {!tenantId && <td className="px-4 py-3">{r.targetTenantId && r.tenantName ? <Link className="text-brand-700 hover:underline" to={`/hospitals/${r.targetTenantId}`}>{r.tenantName}</Link> : <span className="text-muted">–</span>}</td>}
            <td className="break-words px-4 py-3 text-muted">{operatorDetail(r.action, r.meta, r.tenantName)}</td></tr>
        ))}
      </Table>
      {q.hasNextPage && <div className="mt-4 text-center"><Button variant="ghost" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : 'Show older entries'}</Button></div>}
    </>
  )
}

export default function Audit() {
  const [params, setParams] = useSearchParams(), about = params.get('about') ?? '', tenant = params.get('hospital') ?? ''
  const [find, setFind] = useState('')
  // The server finds hospitals by name; the one chosen stays in the list whatever is typed.
  const hospitals = usePaged<{ id: string; name: string }>(['hospitals'], '/platform/tenants', { q: useDebounced(find) }, { size: 50 })
  const chosen = useQuery({ queryKey: ['hospital-name', tenant], queryFn: () => api<{ id: string; name: string }>(`/platform/tenants/${tenant}`), enabled: !!tenant })
  const found = hospitals.rows ?? [], options = chosen.data && !found.some((h) => h.id === chosen.data.id) ? [chosen.data, ...found] : found
  const set = (k: string, v: string) => setParams((o) => { const n = new URLSearchParams(o); if (v) n.set(k, v); else n.delete(k); return n }, { replace: true })
  return (
    <div>
      <PageHeader title="Operator audit" sub="Every change made from this console. Nobody can change or delete these entries." />
      <Toolbar>
        <div className="w-64"><Select value={about} onChange={(v) => set('about', v)} ariaLabel="About" options={OPERATOR_GROUPS} /></div>
        <SearchBox value={find} onChange={setFind} placeholder="Name of the hospital" label="Find a hospital" className="w-64" />
        <div className="w-64"><Select value={tenant} onChange={(v) => set('hospital', v)} ariaLabel="Hospital" options={[{ value: '', label: 'Every hospital' }, ...options.map((h) => ({ value: h.id, label: h.name }))]} /></div>
        {hospitals.total > found.length && <p className="text-xs text-muted">{found.length} of {hospitals.total.toLocaleString('en-IN')} hospitals listed. Search by name for the others.</p>}
      </Toolbar>
      <OperatorTrail action={about} tenantId={tenant || undefined} />
    </div>
  )
}
