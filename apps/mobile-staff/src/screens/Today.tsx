import { View } from 'react-native'
import { clock, istToday, longDate, useData, useWaiting } from '@hms/mobile-core'
import { LinkRow, Muted, Note, Screen, T, type Icon } from '@hms/ui-native'
import { areasFor, type Area } from '../access'
import { plural, useGo } from '../bits'
import { core } from '../core'
import { useMe } from '../session'
import type { ErBoard, Inpatient, LabAlert, LabOrder, Task, Today as Day } from '../types'

const LOOK: Record<Area, { icon: Icon; title: string }> = {
  emergency: { icon: 'medkit', title: 'Emergency' }, 'lab-alerts': { icon: 'flask', title: 'Critical lab results' }, queue: { icon: 'people', title: 'Queue and check-in' }, ward: { icon: 'bed', title: 'Wards' },
  samples: { icon: 'eyedrop', title: 'Collect samples' }, tasks: { icon: 'checkbox', title: 'My tasks' }, shifts: { icon: 'calendar', title: 'My shifts and leave' },
}
/** One area with what is waiting in it. Each reads its own list, so a slow or refused one never holds up the others. */
function Line({ at }: { at: Area }) {
  const nav = useGo(), { me } = useMe()
  const path = { emergency: '/er/board', 'lab-alerts': '/lab/alerts?view=open', queue: '/dashboard/today', ward: '/ipd/admissions', samples: '/lab/orders?status=ORDERED', tasks: '/tasks?scope=mine', shifts: '/attendance/me' }[at]
  const d = useData<unknown>(core, path, { every: 60_000 })
  const says = (): { sub?: string; badge?: string; bad?: boolean } => {
    if (d.data === null) return { sub: d.loading ? 'Loading' : d.error?.unreachable ? 'No connection' : d.error?.message }
    if (at === 'emergency') { const s = (d.data as ErBoard).stats; return { sub: `${s.waiting} waiting, ${s.inTreatment} in treatment`, badge: s.breaches ? `${s.breaches} waiting too long` : undefined, bad: s.breaches > 0 } }
    if (at === 'lab-alerts') { const l = d.data as LabAlert[], crit = l.filter((a) => a.kind === 'CRITICAL').length; return { sub: l.length ? `${plural(crit, 'critical result')}, ${l.length - crit} corrected` : 'Nothing waiting', badge: l.length ? `${l.length} open` : undefined, bad: crit > 0 } }
    if (at === 'queue') { const l = (d.data as Day).appointments, mine = l.filter((a) => a.doctor?.id === me.user.id), of = mine.length ? mine : l, w = of.filter((a) => a.status === 'CHECKED_IN').length; return { sub: `${mine.length ? 'Your patients: ' : ''}${w} waiting, ${of.filter((a) => a.status === 'SCHEDULED').length} still to come` } }
    if (at === 'ward') { const l = d.data as Inpatient[], mine = l.filter((a) => a.doctorId === me.user.id).length; return { sub: mine ? `${plural(mine, 'patient')} under you, ${l.length} in all` : `${plural(l.length, 'patient')} in bed` } }
    if (at === 'samples') { const n = (d.data as LabOrder[]).length; return { sub: n ? `${plural(n, 'order')} to collect` : 'Nothing to collect' } }
    if (at === 'tasks') { const l = d.data as Task[], late = l.filter((t) => t.overdue).length; return { sub: l.length ? `${l.length} open` : 'Nothing open', badge: late ? `${late} overdue` : undefined } }
    const a = d.data as { checkedIn: boolean; checkInAt: string | null; checkOutAt: string | null }
    return { sub: a.checkedIn && a.checkInAt ? `On duty since ${clock(a.checkInAt)}` : a.checkOutAt ? `Signed out at ${clock(a.checkOutAt)}` : 'Not signed in for duty today' }
  }
  const s = says()
  return <LinkRow icon={LOOK[at].icon} title={LOOK[at].title} sub={[s.sub, d.stale && d.asOf ? `as of ${clock(d.asOf)}` : null].filter(Boolean).join(', ')} badge={s.badge} tone={s.bad ? 'bad' : undefined} onPress={() => nav.open({ at })} />
}

export default function Today() {
  const { me, refresh } = useMe(), nav = useGo(), { entries } = useWaiting(core)
  const areas = areasFor(me), refused = entries.filter((e) => e.state === 'refused').length
  return (
    <Screen onRefresh={refresh}>
      <View><T size="head" bold role="header">{`Hello${me.user.name ? `, ${me.user.name.replace(/^Dr\.?\s+/i, 'Dr ')}` : ''}`}</T><Muted>{longDate(istToday(core.client.now()))}</Muted></View>
      {refused ? <Note tone="bad" action={{ label: 'Look at them', onPress: () => nav.open({ at: 'waiting' }) }}>{`${plural(refused, 'entry was', 'entries were')} not accepted by the server and ${refused === 1 ? 'needs' : 'need'} you.`}</Note>
        : entries.length ? <Note tone="warn" icon="cloud-upload" action={{ label: 'See them', onPress: () => nav.open({ at: 'waiting' }) }}>{`${plural(entries.length, 'entry', 'entries')} on this phone only, waiting for a connection.`}</Note> : null}
      {areas.map((at) => <Line key={at} at={at} />)}
      {areas.length === 0 ? <Muted>Your role has no work in the phone app. Please use the web app on a computer.</Muted> : null}
    </Screen>
  )
}
