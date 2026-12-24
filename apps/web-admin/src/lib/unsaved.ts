import { useLeaveWarning } from '@hms/ui-web'
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAsk } from '../components/Ask'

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

export { fieldError, restOf } from '@hms/ui-web'
