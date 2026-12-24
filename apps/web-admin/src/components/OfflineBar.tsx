import { buttonCls, Button, Field, inputCls, Modal, toast } from '@hms/ui-web'
import { ShieldCheck, WifiOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { fmtTime } from '../lib/format'
import { refresh, setPin, signedIn, useOffline } from '../offline/engine'
import { pinProblem } from '../offline/rules'

const n = (k: number) => `${k} ${k === 1 ? 'record' : 'records'}`

/** Tells the part that works in a cut who is signed in. Draws nothing. */
export function OfflineLink() {
  const { me, can } = useAuth(), may = can('offline:use'), { ready } = useOffline()
  useEffect(() => { signedIn(me && !me.mustChangePassword ? { id: me.user.id, can: may } : null) }, [me, may, ready])
  return null
}

/** On a computer that is kept ready: whether it is, whether there is a connection, and what still waits. Nothing on any other computer. */
export function OfflineBar() {
  const { me, can, branchId } = useAuth(), o = useOffline(), [pin, setPinOpen] = useState(false)
  if (!o.ready || !me || !can('offline:use')) return null
  const mine = o.people.find((p) => p.id === me.user.id), attention = o.attention > 0 && <Link to="/offline-records" className="font-semibold underline underline-offset-2">{n(o.attention)} from an internet cut {o.attention === 1 ? 'needs' : 'need'} attention</Link>
  const line = 'mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl px-4 text-sm'
  if (o.reach === 'offline') return (
    <div role="status" className={`${line} bg-amber-50 py-3 text-amber-900 ring-1 ring-amber-200`}>
      <WifiOff size={17} aria-hidden /><p className="min-w-0 flex-1"><b>No connection{o.since ? ` since ${fmtTime(new Date(o.since).toISOString())}` : ''}.</b> {mine?.hasPin && mine.filledAt ? 'Arrivals, vitals and medicine sales can go on here with your PIN.' : 'You have no PIN on this computer, so nothing can be entered here until the connection is back.'}{o.waiting ? ` ${n(o.waiting)} waiting to be sent.` : ''}</p>
      {mine?.hasPin && mine.filledAt && <a href="/offline" className={buttonCls({ size: 'sm' })}>Work without internet</a>}
    </div>)
  const here = o.computer?.branchId === branchId
  return (
    <div role="status" className={`${line} ${o.problem || o.attention ? 'bg-amber-50 py-2.5 text-amber-900 ring-1 ring-amber-200' : 'bg-surface py-2 text-muted'}`}>
      <ShieldCheck size={16} aria-hidden />
      <p className="min-w-0 flex-1">{o.problem ?? (o.sending ? `Sending ${n(o.waiting)} from the internet cut…` : o.waiting ? `${n(o.waiting)} from the internet cut still to be sent.` : !mine?.hasPin ? 'This computer is kept ready for an internet cut. Set your PIN to be able to use it then.' : !here ? 'This computer is kept ready for another branch. Its lists are brought up to date when you work in that branch.' : `Online. Ready for an internet cut${mine.filledAt ? `, lists of ${fmtTime(new Date(mine.filledAt).toISOString())}` : ', lists are being fetched'}.`)}</p>
      {attention}
      {!mine?.hasPin && !o.waiting && here && <Button size="sm" variant="ghost" onClick={() => setPinOpen(true)}>Set my PIN</Button>}
      {mine?.hasPin && here && !o.waiting && !o.sending && <button type="button" onClick={() => setPinOpen(true)} className="rounded-lg px-1 text-xs font-semibold underline-offset-2 outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">Change PIN</button>}
      {pin && <PinModal onClose={() => setPinOpen(false)} />}
    </div>
  )
}

function PinModal({ onClose }: { onClose: () => void }) {
  const [a, setA] = useState(''), [b, setB] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [tried, setTried] = useState(false)
  const wrong = pinProblem(a), differ = a !== b ? 'The two are not the same.' : null
  const save = async () => { setTried(true); if (wrong || differ) return; setBusy(true); setError(null); try { await setPin(a); await refresh(); toast('Your PIN is set. This computer is ready for you.'); onClose() } catch (e) { setError((e as Error).message) } finally { setBusy(false) } }
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 12)
  return (
    <Modal title="Your PIN for an internet cut" onClose={onClose} dirty={false}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
        <p className="text-sm text-muted">It opens the stored lists on this computer when there is no connection, for you only. It is not your password, and nobody can look it up. After five wrong tries the lists are removed.</p>
        <Field label="New PIN" required hint="6 to 12 digits" error={tried ? wrong : null}><input className={inputCls} type="password" inputMode="numeric" autoComplete="off" autoFocus value={a} onChange={(e) => setA(digits(e.target.value))} /></Field>
        <Field label="The same PIN again" required error={tried && !wrong ? differ : null}><input className={inputCls} type="password" inputMode="numeric" autoComplete="off" value={b} onChange={(e) => setB(digits(e.target.value))} /></Field>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={busy}>{busy ? 'Storing…' : 'Set PIN'}</Button></div>
      </form>
    </Modal>
  )
}
