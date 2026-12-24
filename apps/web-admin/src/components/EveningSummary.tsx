import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { fmtDate, fmtTime, rupees } from '../lib/format'
import { Load, Notice, Problem } from './States'
import { Button, Field, inputCls, Modal, toast } from './ui'

type Channel = 'SMS' | 'WHATSAPP' | 'EMAIL'
interface Summary {
  enabled: boolean; time: string; mine: { channel: Channel; to: string; changed: boolean } | null; last: { date: string; status: string; error: string | null; sentAt: string | null } | null
  ways: { channel: Channel; to: string | null; ready: boolean }[]
  figures: { receivedPaise: number; refundedPaise: number; byMethod: Record<string, number>; billedPaise: number; bills: number; discountPaise: number; duesPaise: number; visits: { total: number; completed: number }; admitted: number; discharged: number; cashDifferencePaise: number | null; notClosed: string[] }
}
const WAY: Record<string, string> = { CASH: 'Cash', UPI: 'UPI', CARD: 'Card', CHEQUE: 'Cheque', BANK_TRANSFER: 'Bank transfer', INSURANCE: 'Insurance' }, BY: Record<Channel, string> = { SMS: 'SMS', WHATSAPP: 'WhatsApp', EMAIL: 'Email' }

/** The day's figures on the owner's phone every evening: when it goes out, and whether this person wants it. */
export default function EveningSummary({ onClose }: { onClose: () => void }) {
  const { can } = useAuth(), qc = useQueryClient(), key = ['day-summary']
  const q = useQuery({ queryKey: key, queryFn: () => api<Summary>('/analytics/day-summary') }), done = () => void qc.invalidateQueries({ queryKey: key })
  const [time, setTime] = useState<string | null>(null), [asked, setAsked] = useState<{ channel: Channel; to: string } | null>(null), [code, setCode] = useState('')
  const set = useMutation({ mutationFn: (v: { enabled: boolean; time: string }) => api('/settings/day-summary', { method: 'PUT', body: JSON.stringify(v) }), onSuccess: () => { setTime(null); toast('Saved'); done() } })
  const ask = useMutation({ mutationFn: (channel: Channel) => api<{ to: string }>('/analytics/day-summary/code', { method: 'POST', body: JSON.stringify({ channel }) }), onSuccess: (r, channel) => { setCode(''); setAsked({ channel, to: r.to }) } })
  const confirm = useMutation({ mutationFn: () => api('/analytics/day-summary/subscribe', { method: 'POST', body: JSON.stringify({ channel: asked!.channel, code }) }), onSuccess: () => { setAsked(null); toast('You will get the summary'); done() } })
  const stop = useMutation({ mutationFn: () => api('/analytics/day-summary/subscribe', { method: 'DELETE' }), onSuccess: () => { toast('You will not get it any more'); done() } })
  return (
    <Modal title="Evening summary" onClose={onClose} dirty={time !== null}>
      <Load q={q} what="The evening summary">{(d) => {
        const f = d.figures, ways = d.ways.filter((w) => w.ready && w.to)
        const rows: [string, string][] = [['Collected (the parts are after money given back)', rupees(f.receivedPaise)], ...Object.entries(f.byMethod).filter(([, v]) => v !== 0).map(([k, v]): [string, string] => [` ${WAY[k] ?? k}`, rupees(v)]), ['Given back', rupees(f.refundedPaise)], [`Billed, ${f.bills} ${f.bills === 1 ? 'bill' : 'bills'}`, rupees(f.billedPaise)], ['Discounts', rupees(f.discountPaise)], ['Still to collect, all open bills', rupees(f.duesPaise)], ['Visits', `${f.visits.total}, ${f.visits.completed} done`], ['Admitted and discharged', `${f.admitted} and ${f.discharged}`], ['Cash counted', f.cashDifferencePaise === null ? 'not yet' : f.cashDifferencePaise === 0 ? 'tallies' : `${rupees(Math.abs(f.cashDifferencePaise))} ${f.cashDifferencePaise < 0 ? 'short' : 'over'}`]]
        return (
          <div className="space-y-5 text-sm">
            <section><h3 className="font-semibold">What it says, as of now</h3>
              <dl className="mt-2 divide-y divide-line rounded-xl px-3 ring-1 ring-line">{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-3 py-1.5"><dt className={k.startsWith(' ') ? 'pl-4 text-muted' : ''}>{k.trim()}</dt><dd className="text-right tabular-nums">{v}</dd></div>)}</dl>
              {f.notClosed.length > 0 && <p className="mt-2 text-muted">The day is not closed yet, and the message says so if that is still so in the evening.</p>}
            </section>
            <section className="border-t border-line pt-4"><h3 className="font-semibold">When it goes out</h3>
              {can('settings:write') ? (
                <form className="mt-2 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); set.mutate({ enabled: true, time: time ?? d.time }) }}>
                  <label className="grid gap-1 font-medium">Every evening at<input type="time" min="16:00" max="23:59" required className={`${inputCls} !w-36`} value={time ?? d.time} onChange={(e) => setTime(e.target.value)} /></label>
                  {(!d.enabled || (time !== null && time !== d.time)) && <Button type="submit" disabled={set.isPending}>{d.enabled ? 'Save the time' : 'Switch it on'}</Button>}
                  {d.enabled && <Button type="button" variant="ghost" disabled={set.isPending} onClick={() => set.mutate({ enabled: false, time: d.time })}>Switch it off</Button>}
                </form>
              ) : <p className="mt-1 text-muted">{d.enabled ? `Every evening at ${fmtTime(`2026-01-01T${d.time}:00+05:30`)}.` : 'It is switched off for the hospital. Your administrator can switch it on.'}</p>}
              <Problem error={set.error} />
            </section>
            <section className="border-t border-line pt-4"><h3 className="font-semibold">To you</h3>
              {d.mine && !asked && <div className="mt-2 flex flex-wrap items-center gap-3"><p>By {BY[d.mine.channel] === 'Email' ? 'email' : BY[d.mine.channel]} to {d.mine.to}{!d.enabled && ', once it is switched on'}.</p><Button size="sm" variant="ghost" disabled={stop.isPending} onClick={() => stop.mutate()}>Stop sending it to me</Button></div>}
              {d.mine?.changed && <div className="mt-2"><Notice>Your number or address has changed since. Confirm the new one, or nothing is sent.</Notice></div>}
              {!asked && (!d.mine || d.mine.changed) && (ways.length === 0 ? <div className="mt-2"><Notice title="It cannot be sent yet">No message or email service is connected here, or you have no number or address of your own under My account.</Notice></div>
                : <><p className="mt-1 text-muted">Only people who see the hospital’s money can ask for it, each for themselves. A code confirms that the number or address is yours.</p><div className="mt-2 flex flex-wrap gap-2">{ways.map((w) => <Button key={w.channel} size="sm" variant="ghost" disabled={ask.isPending} onClick={() => ask.mutate(w.channel)}>{BY[w.channel]} to {w.to}</Button>)}</div></>)}
              {asked && <form className="mt-2 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); confirm.mutate() }}><Field label={`Code sent to ${asked.to}`}><input autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={6} className={`${inputCls} !w-36`} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field><Button type="submit" disabled={code.length !== 6 || confirm.isPending}>Confirm</Button><Button type="button" variant="ghost" onClick={() => setAsked(null)}>Back</Button></form>}
              <Problem error={ask.error ?? confirm.error ?? stop.error} />
              {d.last && <p className="mt-2 text-xs text-muted">Last one, {fmtDate(d.last.date)}: {d.last.status === 'SENT' ? `sent${d.last.sentAt ? ` at ${fmtTime(d.last.sentAt)}` : ''}` : d.last.status === 'FAILED' ? `not sent. ${d.last.error ?? ''}` : 'on its way'}.</p>}
            </section>
          </div>
        )
      }}</Load>
    </Modal>
  )
}
