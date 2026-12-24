import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Check, ChevronDown, ChevronRight, X } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import ButtonLink from './ButtonLink'
import SetupGuide from './SetupGuide'
import { Button } from './ui'

interface Step { key: string; title: string; detail: string; done: boolean; href: string; optional?: boolean }
interface Status { steps: Step[]; percent: number; ready: boolean; manage: boolean }
const KEY = 'hms.setup.hidden'
/** Steps with a short form of their own. */
const GUIDED: Record<string, 'details' | 'doctor'> = { profile: 'details', gst: 'details', doctors: 'doctor' }

/**
 * The way from an empty account to the first patient seen and billed: one next step at a time, then the things that can wait. It reads the hospital's own
 * records, so a step ticks itself when it is done, wherever it was done.
 */
export default function SetupCard() {
  const { can, me } = useAuth(), manages = can('settings:write', 'team:manage'), key = `${KEY}.${me?.tenant.id}`
  const { data } = useQuery({ queryKey: ['setup', me?.tenant.id], queryFn: () => api<Status>('/setup/status'), staleTime: 10_000, refetchOnWindowFocus: true, enabled: manages })
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(key) === '1' } catch { return false } }), [later, setLater] = useState(false), [guide, setGuide] = useState<null | 'details' | 'doctor'>(null), store = me?.tenant.kind === 'PHARMACY'
  if (!data || !data.manage || data.ready || hidden) return null
  const main = data.steps.filter((s) => !s.optional), rest = data.steps.filter((s) => s.optional && !s.done), next = main.find((s) => !s.done)!, done = main.filter((s) => s.done).length
  return (
    <section aria-label="Setting up" className="rounded-2xl border border-line bg-white p-5 shadow-sm">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1"><h2 className="text-base font-semibold">{done === 0 ? (store ? 'Get ready for your first sale' : 'Get ready for your first patient') : 'Finish setting up'}</h2><p className="text-sm text-muted">{done} of {main.length} steps done</p></div>
        <button type="button" onClick={() => { setHidden(true); try { localStorage.setItem(key, '1') } catch { /* private mode */ } }} className="rounded-lg p-1.5 text-muted outline-none hover:bg-surface hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200" aria-label="Hide these steps"><X size={16} /></button>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface ring-1 ring-line" role="progressbar" aria-label="Set-up" aria-valuenow={done} aria-valuemin={0} aria-valuemax={main.length}><div className="h-full rounded-full bg-brand-600" style={{ width: `${(done / main.length) * 100}%` }} /></div>
      <ol className="mt-4 space-y-1">
        {main.map((s, i) => (
          <li key={s.key} className={clsx('flex items-center gap-3 rounded-xl px-3', s === next ? 'bg-brand-50 py-3 ring-1 ring-brand-200' : 'py-1.5')}>
            <span className={clsx('grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold', s.done ? 'bg-brand-600 text-white' : s === next ? 'bg-brand-700 text-white' : 'bg-surface text-muted ring-1 ring-line')}>{s.done ? <Check size={13} aria-label="Done" /> : i + 1}</span>
            <span className="min-w-0 flex-1">{s === next ? <><span className="block text-sm font-semibold">{s.title}</span><span className="block text-sm text-muted">{s.detail}</span></> : <Link to={s.href} className={clsx('rounded text-sm outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200', s.done ? 'text-muted' : 'font-medium')}>{s.title}</Link>}</span>
            {s === next && (store || !GUIDED[s.key] ? <ButtonLink to={s.href} size="sm">{s.key === 'first' ? 'Start' : 'Set up'} <ChevronRight size={14} /></ButtonLink> : <Button size="sm" onClick={() => setGuide(GUIDED[s.key]!)}>Set up <ChevronRight size={14} /></Button>)}
          </li>
        ))}
      </ol>
      {rest.length > 0 && (
        <div className="mt-3 border-t border-line pt-3">
          <button type="button" aria-expanded={later} onClick={() => setLater((v) => !v)} className="inline-flex items-center gap-1.5 rounded text-sm font-medium text-muted outline-none hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200"><ChevronDown size={15} className={clsx('transition', later && 'rotate-180')} />{rest.length} more that can wait</button>
          {later && <ul className="mt-2 grid gap-1 md:grid-cols-2">{rest.map((s) => <li key={s.key}><Link to={s.href} className="block rounded-xl px-3 py-2 outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200"><span className="block text-sm font-medium">{s.title}</span><span className="block text-xs text-muted">{s.detail}</span></Link></li>)}</ul>}
        </div>
      )}
      {guide && <SetupGuide at={guide} onClose={() => setGuide(null)} />}
    </section>
  )
}
