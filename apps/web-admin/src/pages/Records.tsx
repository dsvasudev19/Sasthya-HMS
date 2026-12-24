import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import Copies from './records/Copies'
import Files, { FileModal, Missing } from './records/Files'
import Mlc from './records/Mlc'
import Setup from './records/Setup'
import Statistics from './records/Statistics'
import Vital from './records/Vital'

const TABS: [string, string, string[]][] = [['files', 'Case files', ['records:read']], ['missing', 'Asked of doctors', ['records:read']], ['mlc', 'Medico-legal', ['records:mlc']], ['births', 'Births', ['records:read', 'clinical:read']], ['deaths', 'Deaths', ['records:read', 'clinical:read']], ['copies', 'Copies given out', ['records:read']], ['statistics', 'Statistics', ['records:read']], ['setup', 'Set-up', ['records:read']]]
/** Medical records: case files after discharge, the registers, copies given out and the figures of the hospital. */
export default function Records() {
  const [params, setParams] = useSearchParams(), { can } = useAuth()
  const tabs = TABS.filter(([, , needs]) => can(...needs)), tab = tabs.find(([k]) => k === params.get('tab'))?.[0] ?? tabs[0]?.[0]
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => { const id = params.get('file'); if (id) { setParams({}, { replace: true }); setOpen(id) } }, [params, setParams])
  return (
    <div className="px-px"><div className="mb-6 flex flex-wrap items-center gap-4"><h1 className="text-3xl font-semibold tracking-tight">Medical records</h1><div className="flex w-full flex-wrap gap-1 rounded-2xl bg-surface p-1 ring-1 ring-line lg:w-fit" role="tablist">{tabs.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams({ tab: k }, { replace: true })} className={clsx('rounded-xl px-4 py-2 text-sm font-medium outline-none focus-visible:ring-4 focus-visible:ring-brand-200', tab === k ? 'bg-white text-brand-700 shadow-sm' : 'text-muted hover:text-ink')}>{l}</button>)}</div></div>
      {tab === 'files' ? <Files onOpen={setOpen} /> : tab === 'missing' ? <Missing onOpen={setOpen} /> : tab === 'mlc' ? <Mlc /> : tab === 'births' ? <Vital key="b" kind="births" /> : tab === 'deaths' ? <Vital key="d" kind="deaths" /> : tab === 'copies' ? <Copies /> : tab === 'statistics' ? <Statistics /> : <Setup />}
      {open && <FileModal id={open} onClose={() => setOpen(null)} />}</div>
  )
}
