import { useSearchParams } from 'react-router-dom'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { Tabs } from '../../components/States'
import { Button, PageHeader } from '../../components/ui'
import Documents from './Documents'
import { Detail, Incidents, Mine, ReportForm } from './Incidents'
import Indicators from './Indicators'
import Meetings from './Meetings'

/** Quality and incidents. Anybody can report and read the policies in force; the rest needs the right to it. */
export default function Quality() {
  const { can, canStart } = useAuth(), [params, setParams] = useSearchParams(), [reporting, setReporting] = useState(false)
  const read = can('quality:read'), incident = params.get('incident')
  const tabs = [{ key: 'mine', label: 'My reports' }, ...(read ? [{ key: 'incidents', label: 'Incidents' }, { key: 'indicators', label: 'Indicators' }] : []), { key: 'documents', label: 'Policies' }, ...(read ? [{ key: 'meetings', label: 'Audits and meetings' }] : [])]
  const tab = tabs.find((t) => t.key === params.get('tab'))?.key ?? (read ? 'incidents' : 'mine')
  const show = (id: string | null) => { const p = new URLSearchParams(params); if (id) p.set('incident', id); else p.delete('incident'); setParams(p) }
  return (
    <div className="space-y-5 pb-6">
      <PageHeader title="Quality and incidents" sub="What went wrong or nearly did, what was done about it, and how the hospital is doing.">{canStart('quality') && <Button onClick={() => setReporting(true)}>Report an incident</Button>}</PageHeader>
      <Tabs value={tab} onChange={(t) => setParams({ tab: t })} tabs={tabs} />
      {tab === 'mine' && <Mine onOpen={show} />}
      {tab === 'incidents' && <Incidents onOpen={show} />}
      {tab === 'indicators' && <Indicators />}
      {tab === 'documents' && <Documents />}
      {tab === 'meetings' && <Meetings />}
      {reporting && <ReportForm onClose={() => setReporting(false)} />}
      {incident && <Detail id={incident} onClose={() => show(null)} />}
    </div>
  )
}
