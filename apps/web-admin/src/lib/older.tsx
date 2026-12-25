import { useInfiniteQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Button } from '../components/ui'
import { api } from './api'

interface Row { id: string; createdAt: string }
/** A list that shows its newest rows and gives older ones a page at a time. `size` is how many the server sends at once: fewer means that there are no more. */
export function useOlder<T extends Row>(key: unknown[], path: string, size: number, o: { refetchInterval?: number } = {}) {
  const q = useInfiniteQuery({
    queryKey: [...key, 'pages'],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api<T[]>(pageParam ? `${path}${path.includes('?') ? '&' : '?'}before=${encodeURIComponent(pageParam)}` : path),
    getNextPageParam: (last) => (last.length < size ? undefined : `${last[last.length - 1]!.createdAt}~${last[last.length - 1]!.id}`),
    networkMode: 'always', // without a connection it says so, instead of waiting in silence and looking like an empty list
    ...o,
  })
  // A row that arrives between two pages would otherwise be shown twice.
  const rows = q.data && [...new Map(q.data.pages.flat().map((r) => [r.id, r])).values()]
  const older: ReactNode = q.hasNextPage ? (
    <div className="mt-4 text-center">
      <Button type="button" variant="ghost" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : 'Show older'}</Button>
      {q.isFetchNextPageError && <p role="alert" className="mt-2 text-sm text-red-600">The older ones could not be loaded. Try again.</p>}
    </div>
  ) : null
  return { data: rows, error: q.isFetchNextPageError ? null : q.error, isLoading: q.isPending, refetch: q.refetch, older }
}
