import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Button } from '@hms/ui-web'
import { api } from './api'

/** A list that shows its newest rows and gives older ones a page at a time. `next` says how to ask for what follows the last row on screen. */
export function useOlder<T extends { id: string }>(key: unknown[], path: string, next: (last: T) => Record<string, string>, size = 200) {
  const q = useInfiniteQuery({
    queryKey: [...key, 'pages'],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api<T[]>(pageParam ? `${path}${path.includes('?') ? '&' : '?'}${pageParam}` : path),
    getNextPageParam: (last) => (last.length < size ? undefined : new URLSearchParams(next(last[last.length - 1]!)).toString()),
    placeholderData: keepPreviousData,
  })
  const data = q.data && [...new Map(q.data.pages.flat().map((r) => [r.id, r])).values()]
  const older: ReactNode = q.hasNextPage ? (
    <div className="mt-4 text-center">
      <Button type="button" variant="ghost" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : 'Show older'}</Button>
      {q.isFetchNextPageError && <p role="alert" className="mt-2 text-sm text-red-600">The older ones could not be loaded. Try again.</p>}
    </div>
  ) : null
  return { data, error: q.isFetchNextPageError ? null : q.error, isLoading: q.isPending, refetch: q.refetch, older, more: q.hasNextPage }
}
