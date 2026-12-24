import { Loading } from '@hms/ui-web'
import { Component, lazy, Suspense, type ComponentType, type ReactNode } from 'react'
import { Button } from '../components/ui'

const ONCE = 'hms.reloaded'
const store = (f: (s: Storage) => void) => { try { f(sessionStorage) } catch { /* private mode */ } }

/**
 * A page that is fetched when it is first opened. After an update of the app its old file is gone from the server: a second try covers a dropped line,
 * and then the app loads itself afresh once, which brings the new version. If that does not help either, `Waiting` says so and lets the person try again.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function page(load: () => Promise<{ default: ComponentType }>) {
  return lazy(async () => {
    try { const m = await load().catch(async () => { await new Promise((r) => setTimeout(r, 800)); return load() }); store((s) => s.removeItem(ONCE)); return m } catch (e) {
      let tried = true
      store((s) => { tried = s.getItem(ONCE) === '1'; s.setItem(ONCE, '1') })
      // Nothing typed is thrown away: a page with unsaved work asks before it reloads, and then stays as it is.
      if (!tried && navigator.onLine) { window.location.reload(); await new Promise((r) => setTimeout(r, 3000)) }
      throw e
    }
  })
}

class Caught extends Component<{ children: ReactNode; at?: string }, { error: Error | null; at?: string }> {
  state: { error: Error | null; at?: string } = { error: null, at: this.props.at }
  static getDerivedStateFromError(error: Error) { return { error } }
  /** Going to another page leaves the trouble behind. */
  static getDerivedStateFromProps(p: { at?: string }, s: { at?: string }) { return p.at !== s.at ? { error: null, at: p.at } : null }
  render() {
    const { error } = this.state
    if (!error) return this.props.children
    const gone = /fetch|import|module script|load/i.test(error.message)
    return (
      <div role="alert" className="mx-auto max-w-md py-16 text-center text-sm">
        <h1 className="text-lg font-semibold">{gone ? 'This page could not be loaded' : 'Something went wrong on this page'}</h1>
        <p className="mt-2 text-muted">{gone ? 'The connection dropped, or the app was updated a moment ago.' : 'What was saved is safe. Load the page again, and tell your administrator if it keeps happening.'}</p>
        <Button className="mt-5" onClick={() => { store((s) => s.removeItem(ONCE)); window.location.reload() }}>{gone ? 'Try again' : 'Load the page again'}</Button>
      </div>
    )
  }
}
/** What stands in for a page while it is on its way, or when it did not come. `at` is where the person is: a change of it starts afresh. */
export const Waiting = ({ children, quiet, at }: { children: ReactNode; quiet?: boolean; at?: string }) => <Caught at={at}><Suspense fallback={quiet ? null : <Loading />}>{children}</Suspense></Caught>
