import { useState } from 'react'
import { addDays, clock, day, istToday, longDate, stamp, useAction, useData } from '@hms/mobile-core'
import { Button, Calendar, Card, Chips, Confirm, Field, Heading, Muted, Note, Row, Screen, Sheet, T, Tag } from '@hms/ui-native'
import { plural, Show, useGo } from '../bits'
import { core, patch, post } from '../core'
import { useMe } from '../session'
import type { Leave, Shift, Task } from '../types'

const URGENCY = { URGENT: { label: 'Urgent', tone: 'bad' }, HIGH: { label: 'High', tone: 'warn' }, NORMAL: null, LOW: null } as const
export function Tasks() {
  const nav = useGo(), { me, can } = useMe(), [scope, setScope] = useState<'mine' | 'created'>('mine')
  const d = useData<Task[]>(core, `/tasks?scope=${scope}`, { every: 60_000 }), act = useAction()
  const [form, setForm] = useState(false), [just, setJust] = useState<Task | null>(null)
  const set = (t: Task, status: 'DONE' | 'OPEN') => act.run(async () => { await patch(`/tasks/${t.id}`, { status }); setJust(status === 'DONE' ? t : null); await d.reload() }, t.id)
  return (
    <Screen onRefresh={d.reload} foot={<Button title="New task" icon="add" onPress={() => setForm(true)} />}>
      <Chips value={scope} onChange={setScope} options={[{ value: 'mine', label: 'For me' }, { value: 'created', label: 'Given by me' }]} />
      {just ? <Note tone="good" action={{ label: 'Undo', onPress: () => void set(just, 'OPEN') }}>{`Done: ${just.title}`}</Note> : null}
      {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
      <Show d={d} isEmpty={(l) => !l.length} empty={{ icon: 'checkbox-outline', title: 'Nothing is open' }}>{(list) => (
        <>{list.map((t) => (
          <Card key={t.id}>
            <Row between style={{ alignItems: 'flex-start' }}><T bold style={{ flex: 1 }}>{t.title}</T>{t.overdue ? <Tag tone="bad" label="Overdue" /> : URGENCY[t.priority] ? <Tag tone={URGENCY[t.priority]!.tone} label={URGENCY[t.priority]!.label} /> : null}</Row>
            {t.details ? <T size="small">{t.details}</T> : null}
            <Muted>{[t.dueAt ? `due ${stamp(t.dueAt, core.client.now())}` : null, scope === 'created' ? (t.assignedTo === me.user.id ? 'for yourself' : `for ${t.assigneeName ?? 'nobody yet'}`) : t.createdBy !== me.user.id ? `from ${t.creatorName ?? 'a colleague'}` : null].filter(Boolean).join(' · ')}</Muted>
            <Row>{t.assignedTo === me.user.id || t.createdBy === me.user.id ? <Button small title="Mark done" kind="ghost" icon="checkmark" loading={act.busy === t.id} onPress={() => void set(t, 'DONE')} /> : null}{t.patient && can('patients:read') ? <Button small kind="quiet" title={t.patient.fullName} onPress={() => nav.open({ at: 'patient', id: t.patient!.id })} /> : null}</Row>
          </Card>
        ))}</>
      )}</Show>
      {form ? <NewTask onClose={() => setForm(false)} onDone={() => { setForm(false); void d.reload() }} /> : null}
    </Screen>
  )
}
function NewTask({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { me, can } = useMe(), act = useAction()
  const people = useData<{ id: string; name: string | null; roles: string[] }[]>(core, can('tasks:manage') ? '/staff-directory' : null)
  const [title, setTitle] = useState(''), [details, setDetails] = useState(''), [who, setWho] = useState(me.user.id), [find, setFind] = useState(''), [due, setDue] = useState<'none' | 'today' | 'tomorrow'>('today'), [priority, setPriority] = useState<Task['priority']>('NORMAL')
  const today = istToday(core.client.now()), found = find.trim().length > 1 ? (people.data ?? []).filter((p) => p.name?.toLowerCase().includes(find.trim().toLowerCase())).slice(0, 6) : []
  const save = () => act.run(async () => { await post('/tasks', { title: title.trim(), details: details.trim() || undefined, priority, assignedTo: who, dueAt: due === 'none' ? null : `${due === 'today' ? today : addDays(today, 1)}T20:00:00+05:30` }); onDone() })
  return (
    <Sheet title="New task" onClose={onClose}>
      <Field label="What needs doing" autoFocus maxLength={160} value={title} onChangeText={setTitle} />
      <Field label="Details (optional)" multiline maxLength={1000} value={details} onChangeText={setDetails} />
      <Chips label="By when" value={due} onChange={setDue} options={[{ value: 'today', label: 'Tonight, 8 pm' }, { value: 'tomorrow', label: 'Tomorrow, 8 pm' }, { value: 'none', label: 'No date' }]} />
      <Chips label="How urgent" value={priority} onChange={setPriority} options={[{ value: 'NORMAL', label: 'Normal' }, { value: 'HIGH', label: 'High' }, { value: 'URGENT', label: 'Urgent' }]} />
      {people.data ? <><T size="small" bold>{`For ${who === me.user.id ? 'me' : people.data.find((p) => p.id === who)?.name ?? 'a colleague'}`}</T><Field label="Give it to somebody else" placeholder="Type their name" value={find} onChangeText={setFind} />{found.map((p) => <Button key={p.id} small kind="ghost" title={p.name ?? 'No name'} onPress={() => { setWho(p.id); setFind('') }} />)}</> : null}
      {act.error ? <Note tone="bad">{act.error.unreachable ? 'No answer from the server. Look at the list before you try again, in case it was saved.' : act.error.message}</Note> : null}
      <Button title="Save task" loading={!!act.busy} disabled={title.trim().length < 2} onPress={() => void save()} />
    </Sheet>
  )
}

const LEAVE = { CASUAL: 'Casual', SICK: 'Sick', EARNED: 'Earned', OTHER: 'Other' } as const
const STATE = { PENDING: { label: 'Waiting for an answer', tone: 'warn' }, APPROVED: { label: 'Approved', tone: 'good' }, REJECTED: { label: 'Refused', tone: 'bad' }, CANCELLED: { label: 'Cancelled', tone: 'plain' } } as const
const SHIFT: Record<string, string> = { DAY: 'Day', EVENING: 'Evening', NIGHT: 'Night', ON_CALL: 'On call' }
const hm = (t: string) => clock(`2026-01-01T${t}:00+05:30`)
export function Shifts() {
  const duty = useData<{ checkedIn: boolean; checkInAt: string | null; checkOutAt: string | null }>(core, '/attendance/me'), roster = useData<{ shifts: Shift[] }>(core, '/roster/me'), leave = useData<Leave[]>(core, '/leave?mine=true')
  const act = useAction(), [out, setOut] = useState(false), [form, setForm] = useState(false), [drop, setDrop] = useState<Leave | null>(null)
  // The press says which of the two it meant, so one sent twice changes nothing. After a lost answer the page asks how things stand before it offers the button again.
  const punch = (action: 'IN' | 'OUT') => act.run(async () => { try { await post('/attendance/punch', { action }) } finally { setOut(false); await duty.reload() } }, 'punch')
  const cancel = () => act.run(async () => { await post(`/leave/${drop!.id}/cancel`); setDrop(null); await leave.reload() }, 'cancel')
  const today = istToday(core.client.now())
  return (
    <Screen onRefresh={async () => { await Promise.all([duty.reload(), roster.reload(), leave.reload()]) }}>
      <Show d={duty}>{(a) => (
        <Card tone="brand">
          <T size="sub" bold>{a.checkedIn && a.checkInAt ? `On duty since ${clock(a.checkInAt)}` : a.checkOutAt ? `You signed out at ${clock(a.checkOutAt)}` : 'You are not signed in for duty'}</T>
          {duty.stale ? <Muted>Signing in and out for duty needs a connection, because the server's clock counts.</Muted> : !a.checkInAt ? <Button title="I am starting duty" icon="log-in" loading={act.busy === 'punch'} onPress={() => void punch('IN')} /> : a.checkedIn ? <Button title="I am going off duty" kind="ghost" icon="log-out" onPress={() => { act.clear(); setOut(true) }} /> : null}
        </Card>
      )}</Show>
      {act.error && !drop && !out ? <Note tone="bad">{act.error.message}</Note> : null}
      <Heading>My next 14 days</Heading>
      <Show d={roster} isEmpty={(r) => !r.shifts.length} empty={{ icon: 'calendar-outline', title: 'No shifts planned for you yet' }}>{(r) => <>{r.shifts.map((s) => <Card key={s.id} tone={s.date === today ? 'info' : undefined}><Row between><T bold>{s.date === today ? 'Today' : day(`${s.date}T12:00:00+05:30`)}</T><Tag label={SHIFT[s.kind] ?? s.kind} /></Row><Muted>{[`${hm(s.startTime)} to ${hm(s.endTime)}`, s.branch].filter(Boolean).join(' · ')}</Muted></Card>)}</>}</Show>
      <Row between><Heading>My leave</Heading><Button small kind="ghost" title="Ask for leave" onPress={() => setForm(true)} /></Row>
      <Show d={leave} isEmpty={(l) => !l.length} empty={{ icon: 'airplane-outline', title: 'No leave asked for' }}>{(l) => <>{l.slice(0, 15).map((x) => <Card key={x.id}><Row between><T bold>{x.fromDate === x.toDate ? longDate(x.fromDate) : `${longDate(x.fromDate)} to ${longDate(x.toDate)}`}</T><Tag tone={STATE[x.status].tone} label={STATE[x.status].label} /></Row><Muted>{[LEAVE[x.kind as keyof typeof LEAVE] ?? x.kind, x.reason].filter(Boolean).join(' · ')}</Muted>{(x.status === 'PENDING' || x.status === 'APPROVED') && x.toDate.slice(0, 10) >= today ? <Button small kind="quiet" title="Cancel this leave" onPress={() => { act.clear(); setDrop(x) }} /> : null}</Card>)}</>}</Show>
      {out ? <Confirm title="Going off duty?" yes="Sign out" no="Stay on duty" busy={act.busy === 'punch'} onYes={() => void punch('OUT')} onNo={() => setOut(false)}>This closes your attendance for this duty. It cannot be opened again from the phone.</Confirm> : null}
      {drop ? <Confirm title="Cancel this leave?" yes="Cancel the leave" no="Keep it" danger busy={act.busy === 'cancel'} error={act.error?.message} onYes={() => void cancel()} onNo={() => setDrop(null)}>{`${longDate(drop.fromDate)} to ${longDate(drop.toDate)}`}</Confirm> : null}
      {form ? <AskLeave today={today} onClose={() => setForm(false)} onDone={() => { setForm(false); void leave.reload() }} /> : null}
    </Screen>
  )
}
function AskLeave({ today, onClose, onDone }: { today: string; onClose: () => void; onDone: () => void }) {
  const act = useAction(), [from, setFrom] = useState<string | null>(null), [to, setTo] = useState<string | null>(null), [end, setEnd] = useState(false), [kind, setKind] = useState<keyof typeof LEAVE>('CASUAL'), [reason, setReason] = useState('')
  const save = () => act.run(async () => { await post('/leave', { fromDate: from, toDate: to ?? from, kind, reason: reason.trim() || undefined }); onDone() })
  const days = from ? Math.round((Date.parse(to ?? from) - Date.parse(from)) / 86_400_000) + 1 : 0
  return (
    <Sheet title="Ask for leave" onClose={onClose}>
      <Chips label="Kind of leave" value={kind} onChange={setKind} options={(Object.keys(LEAVE) as (keyof typeof LEAVE)[]).map((k) => ({ value: k, label: LEAVE[k] }))} />
      <Chips value={end ? 'to' : 'from'} onChange={(v) => setEnd(v === 'to')} options={[{ value: 'from', label: `First day${from ? `: ${longDate(from)}` : ''}` }, { value: 'to', label: `Last day${from ? `: ${longDate(to ?? from)}` : ''}` }]} />
      <Calendar key={end ? 'to' : 'from'} value={end ? to ?? from : from} min={end ? from ?? today : addDays(today, -31)} max={addDays(end && from ? from : today, 365)} onChange={(d) => { if (end) setTo(d); else { setFrom(d); if (to && to < d) setTo(null); setEnd(true) } }} />
      <Field label="Reason (optional)" maxLength={300} value={reason} onChangeText={setReason} />
      {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
      <Button title={from ? `Ask for ${plural(days, 'day')}` : 'Choose the first day'} loading={!!act.busy} disabled={!from} onPress={() => void save()} />
    </Sheet>
  )
}
