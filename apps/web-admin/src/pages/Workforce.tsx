import { Empty, PageHeader, Tabs } from '@hms/ui-web'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import { ModuleNotice } from '../components/AccountNotices'
import TeamDirectory from '../components/TeamDirectory'
import Policies from './settings/Policies'
import Roles from './settings/Roles'
import Duty from './staff/Duty'
import Leave from './staff/Leave'
import Payouts from './staff/Payouts'
import Roster from './staff/Roster'

type Tab = 'people' | 'roles' | 'policies' | 'duty' | 'roster' | 'leave' | 'payouts'

/** Everyone who works here: who they are and what they may do, always; duty, roster, leave and payouts where the plan includes them. */
export default function Workforce() {
  const { can, hasFeature, isReadOnly } = useAuth()
  const [params, setParams] = useSearchParams()
  const work = hasFeature('workforce') || isReadOnly('workforce')
  const all: { key: Tab; label: string; show: boolean }[] = [
    { key: 'people', label: 'People', show: can('team:manage') }, { key: 'roles', label: 'Roles', show: can('team:manage') }, { key: 'policies', label: 'Access policies', show: can('policies:manage') },
    { key: 'duty', label: 'Duty', show: work }, { key: 'roster', label: 'Roster', show: work }, { key: 'leave', label: 'Leave', show: work }, { key: 'payouts', label: 'Doctor payouts', show: work && can('payouts:read') },
  ]
  const tabs = all.filter((t) => t.show)
  const tab = tabs.find((t) => t.key === params.get('tab'))?.key ?? tabs[0]?.key
  const manages = can('team:manage')
  return (
    <div className="pb-6">
      <PageHeader title="Staff" sub={manages ? `People, what they may do${work ? ', duty, leave and payouts' : ''}.` : 'Your duty, roster and leave.'} />
      {tab && <div className="mb-5"><Tabs value={tab} onChange={(t) => setParams(t === tabs[0]!.key ? {} : { tab: t })} tabs={tabs} /></div>}
      {tab && !['people', 'roles', 'policies'].includes(tab) && <ModuleNotice feature="workforce" />}
      {tab === 'people' ? <TeamDirectory /> : tab === 'roles' ? <Roles /> : tab === 'policies' ? <Policies /> : tab === 'duty' ? <Duty /> : tab === 'roster' ? <Roster /> : tab === 'leave' ? <Leave /> : tab === 'payouts' ? <Payouts /> : <Empty>Duty, roster and leave are not part of your hospital’s plan.</Empty>}
    </div>
  )
}
