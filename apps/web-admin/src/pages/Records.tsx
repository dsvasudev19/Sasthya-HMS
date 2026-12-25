import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import { Tabs } from '../components/States'
import { PageHeader } from '../components/ui'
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
    <div className="pb-6">
      <PageHeader title="Medical records" sub="Case files after discharge, the registers, copies given out and the figures of the hospital." />
      <div className="mb-5"><Tabs value={tab ?? ''} onChange={(k) => setParams({ tab: k }, { replace: true })} tabs={tabs.map(([key, label]) => ({ key, label }))} /></div>
      {tab === 'files' ? <Files onOpen={setOpen} /> : tab === 'missing' ? <Missing onOpen={setOpen} /> : tab === 'mlc' ? <Mlc /> : tab === 'births' ? <Vital key="b" kind="births" /> : tab === 'deaths' ? <Vital key="d" kind="deaths" /> : tab === 'copies' ? <Copies /> : tab === 'statistics' ? <Statistics /> : <Setup />}
      {open && <FileModal id={open} onClose={() => setOpen(null)} />}</div>
  )
}
