import { istDate } from '@hms/contracts'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../../auth'
import { Empty, Load, Notice, Tabs } from '../../../components/States'
import { Button, PageHeader } from '../../../components/ui'
import { fmtDate, useTab } from '../kit'
import Bedside from './Bedside'
import Donors, { Donations } from './Donors'
import { CentreForm, Reactions, Registers } from './Records'
import Requests from './Requests'
import { AskForBlood, useSetup, type Setup } from './shared'
import Stock, { Receive } from './Stock'

const TABS = { stock: 'Stock', requests: 'Requests', bedside: 'At the bedside', donors: 'Donors', donations: 'Testing', reactions: 'Reactions', registers: 'Registers', setup: 'Set-up' } as const
type Tab = keyof typeof TABS

export default function BloodBank() {
  const setup = useSetup()
  return <Load q={setup} what="The blood bank">{(s) => <Page setup={s} />}</Load>
}

function Page({ setup }: { setup: Setup }) {
  const { can, canStart, branchId } = useAuth(), c = setup.centre, bank = can('blood:bank'), licensed = c?.kind === 'LICENSED', live = canStart('blood_bank')
  // A ward opens this page to give blood; the blood bank opens it for its stock.
  const order: Tab[] = bank ? ['stock', 'requests', 'bedside', 'donors', 'donations', 'reactions', 'registers', 'setup'] : ['bedside', 'requests', 'stock', 'reactions', 'setup']
  const shown = order.filter((t) => (!['donors', 'donations'].includes(t) || licensed) && (t !== 'registers' || bank) && (t !== 'setup' || can('blood:manage')))
  const [tab, setTab] = useTab(shown), [open, setOpen] = useState<'ask' | 'receive' | 'donor' | null>(null)
  if (!c) return (
    <div className="pb-6"><PageHeader title="Blood bank" sub={can('blood:manage') ? 'Say what kind of blood bank this is, then start.' : undefined} />
      {can('blood:manage') && branchId !== 'all' ? <CentreForm setup={setup} /> : <Empty>{branchId === 'all' ? 'Choose one branch at the top to see its blood bank.' : 'The blood bank of this branch is not set up yet. Ask an administrator.'}</Empty>}</div>
  )
  return (
    <div className="pb-6">
      <PageHeader title="Blood bank" sub={`${c.name}, ${licensed ? 'licensed blood centre' : `storage centre supplied by ${c.motherCentre}`}`}>
        {live && tab === 'stock' && bank && <Button onClick={() => setOpen('receive')}><Plus size={16} /> Receive a bag</Button>}
        {live && ['requests', 'bedside'].includes(tab) && can('blood:request') && <Button onClick={() => setOpen('ask')}><Plus size={16} /> Ask for blood</Button>}
        {live && tab === 'donors' && <Button onClick={() => setOpen('donor')}><Plus size={16} /> Add a donor</Button>}
      </PageHeader>
      {bank && c.licenceValidUntil && c.licenceValidUntil < istDate() && <div className="mb-4"><Notice tone="red">The {licensed ? 'licence' : 'approval'} ended on {fmtDate(c.licenceValidUntil)}. Renew it, then change the date under Set-up.</Notice></div>}
      <Tabs value={tab} onChange={setTab} tabs={shown.map((key) => ({ key, label: TABS[key] }))} />
      <div className="mt-5">
        {tab === 'stock' && <Stock />}{tab === 'requests' && <Requests />}{tab === 'bedside' && <Bedside />}{tab === 'donors' && <Donors adding={open === 'donor'} onAdded={() => setOpen(null)} />}
        {tab === 'donations' && <Donations />}{tab === 'reactions' && <Reactions />}{tab === 'registers' && <Registers />}{tab === 'setup' && <CentreForm setup={setup} />}
      </div>
      {open === 'ask' && <AskForBlood onClose={() => setOpen(null)} />}
      {open === 'receive' && <Receive setup={setup} onClose={() => setOpen(null)} />}
    </div>
  )
}
