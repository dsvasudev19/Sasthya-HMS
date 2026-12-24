import { AlertTriangle, Lock } from 'lucide-react'
import type { ReactNode } from 'react'
import { ApiError } from '../lib/api'
import { Button } from './ui'

/** Something could not be loaded: what the server said, and a way to try again. Being refused is not a fault, so it reads differently and offers no retry. */
export function LoadError({ error, retry, what = 'This page' }: { error: unknown; retry?: () => void; what?: string }) {
  const refused = error instanceof ApiError && error.status === 403
  const message = error instanceof ApiError && error.status < 500 ? error.message : `${what} could not be loaded. Check the connection and try again.`
  return (
    <div role="alert" className="rounded-2xl bg-surface px-6 py-10 text-center text-sm ring-1 ring-line">
      {refused ? <Lock className="mx-auto mb-2 text-muted" size={22} /> : <AlertTriangle className="mx-auto mb-2 text-amber-600" size={22} />}
      <p className="mx-auto max-w-lg text-ink">{message}</p>
      {!refused && retry && <Button variant="ghost" className="mt-4" onClick={retry}>Try again</Button>}
    </div>
  )
}

export const Loading = ({ children = 'Loading…' }: { children?: ReactNode }) => <p role="status" className="py-10 text-center text-sm text-muted">{children}</p>
export const Empty = ({ children }: { children: ReactNode }) => <div className="py-10 text-center text-sm text-muted">{children}</div>
/** The server's words about a form or a button that did not work. */
export const Problem = ({ error }: { error: unknown }) => (error ? <p role="alert" className="text-sm text-red-600">{(error as Error).message}</p> : null)
