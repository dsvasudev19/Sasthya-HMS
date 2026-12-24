import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus, RotateCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAuth } from '../auth'
import PatientSearch from '../components/PatientSearch'
import { Empty, Load, LoadError, Loading, Notice, Pill, Problem, Tabs } from '../components/States'
import Select from '../components/Select'
import { Button, Field, inputCls, Modal, PageHeader, SearchBox, Table, toast, Toolbar } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, fmtTime } from '../lib/format'
import { useOlder } from '../lib/older'
import type { MessageRow, MessagingSettings, PatientRow } from '../lib/types'

const BADGE = { SENT: 'bg-surface text-ink ring-1 ring-line', DELIVERED: 'bg-brand-100 text-brand-800', QUEUED: 'bg-sky-100 text-sky-700', FAILED: 'bg-red-100 text-red-700', SKIPPED: 'bg-stone-200 text-stone-600' } as const
const STATE: Record<MessageRow['status'], string> = { QUEUED: 'Waiting to go', SENT: 'Sent', DELIVERED: 'Delivered', FAILED: 'Failed', SKIPPED: 'Not sent' }
const LABEL: Record<string, string> = { APPOINTMENT_CONFIRMED: 'Booking confirmation', APPOINTMENT_REMINDER: 'Appointment reminder', FOLLOWUP_REMINDER: 'Follow-up reminder', CARD_EXPIRY: 'Card expiry', REPORT_READY: 'Report ready', MANUAL: 'Written by hand', OTP: 'Sign-in code', FEEDBACK: 'Feedback request', PAYMENT_LINK: 'Payment link', BILL_COPY: 'Bill', PAYMENT_RECEIVED: 'Receipt', RX_COPY: 'Prescription', REPORT_COPY: 'Lab report', TELE_READY: 'Video visit is ready' }
const AUTO: { key: Exclude<keyof MessagingSettings, 'quietFrom' | 'quietTo' | 'freeText' | 'whatsapp' | 'whatsappConnected'>; title: string; hint: string }[] = [
  { key: 'appointmentConfirmed', title: 'Booking confirmation', hint: 'Sent right after an appointment is booked.' },
  { key: 'appointmentReminder', title: 'Appointment reminder', hint: 'One reminder within 24 hours of the visit. Skipped for same-day bookings.' },
  { key: 'followUpReminder', title: 'Follow-up reminder', hint: 'The day before the follow-up date the doctor set.' },
  { key: 'cardExpiry', title: 'Health card expiry', hint: 'One reminder in the last 7 days of a care plan, unless it was renewed.' },
  { key: 'reportReady', title: 'Lab report ready', hint: 'When a report is released to the patient.' },
  { key: 'receiptAfterPayment', title: 'Receipt after a payment', hint: 'When a patient has paid. Not for money from insurers and companies.' },
]
/** What can go by WhatsApp instead of SMS. Papers go there as the PDF itself, by SMS as a private link. */
const BY_WHATSAPP = ['APPOINTMENT_CONFIRMED', 'APPOINTMENT_REMINDER', 'FOLLOWUP_REMINDER', 'CARD_EXPIRY', 'REPORT_READY', 'TELE_READY', 'PAYMENT_LINK', 'FEEDBACK', 'BILL_COPY', 'PAYMENT_RECEIVED', 'RX_COPY', 'REPORT_COPY']

/** These carry a private link that runs out, so they are sent again from the bill, the visit or the report. */
const PAPERS = ['BILL_COPY', 'PAYMENT_RECEIVED', 'RX_COPY', 'REPORT_COPY']

function Toggle({ on, onChange, disabled, label }: { label: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-label={label} aria-checked={on} disabled={disabled} onClick={() => onChange(!on)} className={clsx('relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-50', on ? 'bg-brand-700' : 'bg-stone-300')}>
      <span className={clsx('absolute top-1 size-5 rounded-full bg-white shadow transition-all', on ? 'left-6' : 'left-1')} />
    </button>
  )
}

const useSettings = () => useQuery({ queryKey: ['messaging-settings'], queryFn: () => api<MessagingSettings>('/settings/messaging') })

function Settings() {
  const { can } = useAuth()
  const qc = useQueryClient()
  const canEdit = can('settings:write')
  const q = useSettings()
  const save = useMutation({ mutationFn: ({ freeText: _, whatsappConnected: _w, ...s }: MessagingSettings) => api<MessagingSettings>('/settings/messaging', { method: 'PUT', body: JSON.stringify(s) }), onSuccess: (s) => { qc.setQueryData(['messaging-settings'], s); toast('Saved') } })
  const [quiet, setQuiet] = useState<{ quietFrom: string; quietTo: string } | null>(null)
  const saved = q.data?.quietFrom
  useEffect(() => setQuiet(null), [saved, q.data?.quietTo])
  const { data } = q
  if (!data) return <Load q={q} what="The message settings" />
  const at = quiet ?? data
  return (
    <div className="max-w-2xl space-y-3">
      {AUTO.map((a) => (
        <div key={a.key} className="flex items-center justify-between gap-4 rounded-2xl p-4 ring-1 ring-line">
          <div><p className="font-semibold">{a.title}</p><p className="text-sm text-muted">{a.hint}</p></div>
          <Toggle label={a.title} on={data[a.key]} disabled={!canEdit || save.isPending} onChange={(v) => save.mutate({ ...data, [a.key]: v })} />
        </div>
      ))}
      <form className="flex flex-wrap items-end gap-4 rounded-2xl p-4 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); save.mutate({ ...data, ...at }) }}>
        <div className="min-w-56 flex-1"><p className="font-semibold">Quiet hours</p><p className="text-sm text-muted">Reminders due at night wait for the morning. Booking confirmations and reports still go at once. Put the same time twice for no quiet hours.</p></div>
        {([['quietFrom', 'From'], ['quietTo', 'Until']] as const).map(([k, l]) => <label key={k} className="grid gap-1 text-sm font-medium">{l}<input type="time" required disabled={!canEdit} className={`${inputCls} !w-36`} value={at[k]} onChange={(e) => setQuiet({ quietFrom: at.quietFrom, quietTo: at.quietTo, [k]: e.target.value })} /></label>)}
        {quiet && canEdit && <Button type="submit" disabled={save.isPending}>Save</Button>}
      </form>
      <fieldset className="rounded-2xl p-4 ring-1 ring-line" disabled={!canEdit || !data.whatsappConnected || save.isPending}>
        <legend className="px-1 font-semibold">By WhatsApp</legend>
        {data.whatsappConnected ? <p className="text-sm text-muted">Tick what goes by WhatsApp to patients who agreed to it. Record the agreement on the patient’s page. Everybody else, and anyone whose number is not on WhatsApp, gets an SMS.</p>
          : <p className="text-sm text-muted">WhatsApp is not connected on this installation, so everything goes by SMS. It needs a WhatsApp Business account with Meta and approved texts; whoever runs this installation sets it up.</p>}
        <div className="mt-3 grid gap-2 sm:grid-cols-2">{BY_WHATSAPP.map((k) => <label key={k} className={clsx('flex items-center gap-2 text-sm', !data.whatsappConnected && 'text-muted')}><input type="checkbox" className="size-4 accent-brand-700" checked={data.whatsapp.includes(k)} onChange={(e) => save.mutate({ ...data, whatsapp: e.target.checked ? [...data.whatsapp, k] : data.whatsapp.filter((x) => x !== k) })} /> {LABEL[k]}</label>)}</div>
      </fieldset>
      {!canEdit && <p className="text-sm text-muted">Your administrator can change these.</p>}
      <Problem error={save.error} />
      <p className="text-xs text-muted">Patients can opt out of reminders (booking confirmations and report alerts are always sent). Messages go out in the patient's language, English or Hindi.</p>
    </div>
  )
}

function SendModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const [patient, setPatient] = useState<PatientRow | null>(null)
  const [text, setText] = useState('')
  const send = useMutation({ mutationFn: () => api('/messages', { method: 'POST', body: JSON.stringify({ patientId: patient!.id, text }) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['messages'] }); toast('Message on its way'); onClose() } })
  return (
    <Modal title="Send a message" onClose={onClose}>
      <div className="space-y-4">
        <Field label="Patient"><PatientSearch value={patient} onChange={setPatient} allowCreate={false} autoFocus /></Field>
        <Field label="Message" hint={`${text.length} of 500 letters. It goes out under the hospital’s name.`}><textarea className={`${inputCls} min-h-24`} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <Problem error={send.error} />
        <Button className="w-full" disabled={!patient || text.trim().length < 2 || send.isPending} onClick={() => send.mutate()}>{send.isPending ? 'Sending…' : 'Send the message'}</Button>
      </div>
    </Modal>
  )
}

export default function Messages() {
  const { can, me } = useAuth()
  const qc = useQueryClient()
  const [tab, setTab] = useState<'log' | 'auto'>('log')
  const [status, setStatus] = useState('')
  const [sending, setSending] = useState(false), [text, setText] = useState(''), [q, setQ] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 250); return () => clearTimeout(t) }, [text])
  const { data = [], isLoading, error, refetch, older } = useOlder<MessageRow>(['messages', status, q], `/messages?${new URLSearchParams({ ...(status ? { status } : {}), ...(q ? { q } : {}) })}`, 100, { refetchInterval: 15_000 })
  const settings = useSettings()
  const usage = useQuery({ queryKey: ['messages-usage'], queryFn: () => api<{ month: string; sent: number; delivered: number; queued: number; failed: number }>('/messages/usage') })
  const retry = useMutation({ mutationFn: (id: string) => api(`/messages/${id}/retry`, { method: 'POST' }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['messages'] }); toast('Trying again') }, onError: (e: Error) => toast(e.message, 'bad') })
  return (
    <div className="pb-6">
      <PageHeader title="Messages" sub="Texts to patients: what was sent, and what goes out automatically.">
        {tab === 'log' && can('messages:write') && settings.data?.freeText && <Button onClick={() => setSending(true)}><Plus size={16} /> New message</Button>}
      </PageHeader>
      {me?.services?.messages === false && <div className="mb-4"><Notice title="No SMS service is connected">Messages are kept in this list, but no patient receives them. Whoever runs this installation connects a service.</Notice></div>}
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'log', label: 'Sent' }, { key: 'auto', label: 'Automatic' }]} />
      <div className="mt-5">{tab === 'auto' ? <Settings /> : (
        <>
          <Toolbar>
            <SearchBox value={text} onChange={setText} label="Search by patient or number" placeholder="Patient or number" className="w-full sm:w-72" />
            <div className="w-44"><Select value={status} onChange={setStatus} ariaLabel="Which messages" options={[{ value: '', label: 'All messages' }, { value: 'QUEUED', label: 'Waiting to go' }, { value: 'SENT', label: 'Sent' }, { value: 'DELIVERED', label: 'Delivered' }, { value: 'FAILED', label: 'Failed' }]} /></div>
            {usage.data && <p className="ml-auto text-sm text-muted">This month: <b className="text-ink">{usage.data.sent.toLocaleString('en-IN')}</b> sent{usage.data.delivered > 0 && <>, {usage.data.delivered.toLocaleString('en-IN')} delivered</>}{usage.data.queued > 0 && <>, {usage.data.queued} waiting</>}{usage.data.failed > 0 && <>, <span className="font-semibold text-red-600">{usage.data.failed} failed</span></>}</p>}
          </Toolbar>
          {error ? <LoadError error={error} retry={() => void refetch()} what="The messages" /> : (
            <Table label="Messages" minWidth={760} head={['When', 'Patient', 'What it is', 'Message', 'Status', { label: '', sr: 'Actions' }]} empty={isLoading ? <Loading /> : data.length === 0 && <Empty>{status || q ? 'No message matches.' : 'No messages yet. They appear here when an appointment is booked.'}</Empty>}>
              {data.map((m) => (
                <tr key={m.id} className="[&>td]:!align-top">
                  <td className="whitespace-nowrap text-muted">{fmtDate(m.createdAt)}<span className="block text-xs">{fmtTime(m.createdAt)}</span></td>
                  <td className="font-medium">{m.patient?.fullName ?? '-'}<span className="block text-xs font-normal tabular-nums text-muted">{m.toPhone}</span></td>
                  <td className="text-muted">{LABEL[m.template] ?? 'Message'}{m.channel === 'WHATSAPP' && <span className="block text-xs">by WhatsApp</span>}</td>
                  <td className="max-w-sm text-sm text-muted">{m.body}{m.error && <span className={clsx('mt-1 block font-medium', m.status === 'FAILED' ? 'text-red-600' : 'text-ink')}>{m.error}</span>}</td>
                  <td><Pill className={BADGE[m.status]}>{m.status === 'QUEUED' && m.attempts > 0 ? 'Trying again' : STATE[m.status]}</Pill></td>
                  <td className="text-right">{m.status === 'FAILED' && can('messages:write') && !PAPERS.includes(m.template) && <Button size="sm" variant="ghost" disabled={retry.isPending} onClick={() => retry.mutate(m.id)} aria-label={`Send again to ${m.patient?.fullName ?? m.toPhone}`}><RotateCw size={14} /> Send again</Button>}</td>
                </tr>
              ))}
            </Table>
          )}
          {older}
        </>
      )}</div>
      {sending && <SendModal onClose={() => setSending(false)} />}
    </div>
  )
}
