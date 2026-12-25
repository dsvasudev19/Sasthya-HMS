import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Pager } from '@hms/ui-web'
import { useEffect, useState, type ReactNode } from 'react'
import { api } from './api'

/** What was typed, once the typing has stopped for a moment: the server is not asked for every letter. */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

export interface Paged<T> { rows: T[]; total: number }
/**
 * A list the server searches, filters and pages (see apps/api/src/paging.ts). Empty, false and undefined `params` are left out.
 * Changing any of them goes back to the first page. `data` is the whole answer, for counts over every row; `pager` goes under the table.
 */
export function usePaged<T, D extends object = object>(key: unknown[], path: string, params: Record<string, string | number | boolean | undefined | null> = {}, o: { size?: number; enabled?: boolean; refetchInterval?: number } = {}) {
  const size = o.size ?? 25
  const asked = new URLSearchParams(Object.entries(params).flatMap(([k, v]) => (v === undefined || v === null || v === '' || v === false ? [] : [[k, String(v).trim()]]))).toString()
  const [at, setAt] = useState({ asked, page: 1 })
  const page = at.asked === asked ? at.page : 1
  const setPage = (p: number) => setAt({ asked, page: p })
  const q = useQuery({
    queryKey: [...key, 'page', path, asked, page, size],
    queryFn: () => api<Paged<T> & D>(`${path}${path.includes('?') ? '&' : '?'}${asked ? `${asked}&` : ''}page=${page}&pageSize=${size}`),
    placeholderData: keepPreviousData, enabled: o.enabled, refetchInterval: o.refetchInterval,
    networkMode: 'always',
  })
  const total = q.data?.total ?? 0, pages = Math.max(1, Math.ceil(total / size))
  // The last row of the last page was taken off the list: step back instead of showing an empty page.
  useEffect(() => { if (q.data && !q.isPlaceholderData && page > pages) setAt({ asked, page: pages }) }, [q.data, q.isPlaceholderData, page, pages, asked])
  const pager: ReactNode = <Pager page={page} size={size} total={total} onPage={setPage} busy={q.isFetching} />
  return { data: q.data, rows: q.data?.rows, total, page, setPage, pager, error: q.error, isLoading: q.isPending, refetch: q.refetch }
}
