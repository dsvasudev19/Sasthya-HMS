import { useLeaveWarning } from '@hms/ui-web'
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAsk } from '../components/Ask'
import { ApiError } from './api'

/** Work that is not saved yet: closing the tab warns, and a link to another page asks first. */
export function useUnsaved(dirty: boolean) {
  const ask = useAsk(), nav = useNavigate()
  useLeaveWarning(dirty)
  useEffect(() => {
    if (!dirty) return
    const f = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest?.('a[href^="/"]') as HTMLAnchorElement | null
      if (!a || a.target === '_blank' || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return
      const to = a.getAttribute('href')!
      if (to === window.location.pathname + window.location.search) return
      e.preventDefault(); e.stopPropagation()
      void ask({ title: 'Leave without saving?', body: 'What you changed on this page will be lost.', yes: 'Leave without saving', danger: true }).then((v) => { if (v !== null) nav(to) })
    }
    // Before the page's own links hear the press.
    document.addEventListener('click', f, true)
    return () => document.removeEventListener('click', f, true)
  }, [dirty, ask, nav])
}

/** What the server said about one box of a form, to show beside that box. */
export function fieldError(error: unknown, ...path: string[]): string | null {
  const issues = error instanceof ApiError ? (error.body?.issues as { path?: (string | number)[]; message: string }[] | undefined) : undefined
  return issues?.find((i) => path.includes(String(i.path?.[0] ?? '')))?.message ?? null
}
/** The error to show under the form: nothing when every part of it is already beside its box. */
export function restOf(error: unknown, ...shown: string[]): unknown {
  const issues = error instanceof ApiError ? (error.body?.issues as { path?: (string | number)[] }[] | undefined) : undefined
  return issues?.length && issues.every((i) => shown.includes(String(i.path?.[0] ?? ''))) ? null : error
}
