import clsx from 'clsx'
import { Check, Clock, Copy, Eye, EyeOff, HeartPulse, KeyRound, Lock, Mail, Monitor, Phone, ShieldCheck, Smartphone } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { LockReason } from './session'
import { Button, Field, inputCls, Modal } from './ui'

/** The app's own request function: JSON in, JSON out, throws an Error whose message can be shown. */
export type Api = <T>(path: string, init?: RequestInit) => Promise<T>
const send = (method: string, body: object = {}): RequestInit => ({ method, body: JSON.stringify(body) })
const codeOf = (e: unknown) => (e as { body?: { code?: string } } | null)?.body?.code
export const PASSWORD_HINT = 'At least 8 characters. A few unrelated words together are easy to remember and hard to guess.'

/** Loads something once, with what a screen needs to show for it: waiting, the problem and a way to try again. */
export function useLoad<T>(fn: () => Promise<T>) {
  const [s, set] = useState<{ data?: T; error?: Error; loading: boolean }>({ loading: true })
  const ref = useRef(fn)
  useEffect(() => { ref.current = fn })
  const reload = useCallback(() => { set((x) => ({ ...x, loading: true })); return ref.current().then((data) => set({ data, loading: false }), (error: Error) => set((x) => ({ ...x, error, loading: false }))) }, [])
  useEffect(() => { void reload() }, [reload])
  return { ...s, reload }
}
/** One action at a time, with its error kept for the screen. */
export function useAct() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const run = useCallback(async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); return true } catch (e) { setError(e as Error); return false } finally { setBusy(false) } }, [])
  return { busy, error, run, clear: () => setError(null) }
}

export function Problem({ error, retry }: { error?: Error | null; retry?: () => void }) {
  if (!error) return null
  return <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600">{error.message}{retry && <button type="button" onClick={retry} className="font-semibold underline underline-offset-2">Try again</button>}</p>
}
const Loading = () => <p role="status" className="text-sm text-muted">Loading…</p>

/** The page behind every sign-in form. */
export function AuthCard({ title, sub, children, wide }: { title: string; sub?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className="grid h-full min-h-screen place-items-center overflow-auto bg-gradient-to-br from-[#0b1a33] via-[#10294f] to-[#0d4a4b] p-4">
      <main className={clsx('w-full space-y-5 rounded-2xl bg-white p-6 shadow-2xl ring-1 ring-white/10 sm:p-8', wide ? 'max-w-md' : 'max-w-sm')}>
        <div className="flex items-center gap-2 text-2xl"><HeartPulse className="text-brand-800" size={28} strokeWidth={2.5} /><span className="font-bold tracking-tight text-ink">Swasthya</span></div>
        <div><h1 className="text-xl font-semibold">{title}</h1>{sub && <div className="mt-1 text-sm text-muted">{sub}</div>}</div>
        {children}
      </main>
    </div>
  )
}

export function PasswordInput({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false)
  return (
    <div className="relative">
      <input {...p} type={show ? 'text' : 'password'} className={clsx(inputCls, '!pr-11', className)} />
      <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-xl text-muted hover:text-ink focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-200">{show ? <EyeOff size={17} /> : <Eye size={17} />}</button>
    </div>
  )
}

/** A new password typed twice. `ready` is true when it can be sent; the server has the last word on whether it is easy to guess. */
export const passwordReady = (a: string, b: string) => a.length >= 8 && a === b
export function NewPassword({ value, again, onChange, autoFocus }: { value: string; again: string; onChange: (value: string, again: string) => void; autoFocus?: boolean }) {
  return (
    <>
      <Field label="New password"><PasswordInput value={value} onChange={(e) => onChange(e.target.value, again)} autoComplete="new-password" required minLength={8} maxLength={128} autoFocus={autoFocus} aria-describedby="new-password-hint" /></Field>
      <Field label="New password again"><PasswordInput value={again} onChange={(e) => onChange(value, e.target.value)} autoComplete="new-password" required maxLength={128} /></Field>
      <p id="new-password-hint" className={clsx('text-xs', again && value !== again ? 'text-red-600' : 'text-muted')}>{again && value !== again ? 'The two passwords are not the same yet.' : PASSWORD_HINT}</p>
    </>
  )
}

export function CodeInput({ value, onChange, autoFocus, recovery }: { value: string; onChange: (v: string) => void; autoFocus?: boolean; /** Recovery codes have letters and a dash. */ recovery?: boolean }) {
  return <input className={clsx(inputCls, 'text-center text-xl tracking-widest')} autoFocus={autoFocus} autoComplete="one-time-code" inputMode={recovery ? 'text' : 'numeric'} maxLength={recovery ? 13 : 6} value={value} onChange={(e) => onChange(recovery ? e.target.value.trim() : e.target.value.replace(/\D/g, ''))} />
}

export function CopyBox({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => { try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2500) } catch { /* the text can still be selected by hand */ } }
  return (
    <div className="rounded-xl bg-surface p-3 ring-1 ring-line">
      <p className="text-xs text-muted">{label}</p>
      <div className="mt-1 flex items-center gap-2"><p className={clsx('min-w-0 flex-1 select-all break-all text-sm font-semibold', mono && 'font-mono')}>{value}</p>
        <Button type="button" variant="ghost" className="!px-3 !py-1.5" onClick={() => void copy()}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? 'Copied' : 'Copy'}</Button></div>
    </div>
  )
}

/** Asks before something that cannot be taken back, or that affects someone else. With `reason`, the person also says why. */
export function ConfirmModal({ title, children, action, danger, reason, onConfirm, onClose }: { title: string; children: ReactNode; action: string; danger?: boolean; reason?: string; onConfirm: (reason: string) => Promise<unknown>; onClose: () => void }) {
  const act = useAct()
  const [why, setWhy] = useState('')
  const submit = async (e: FormEvent) => { e.preventDefault(); if (await act.run(() => onConfirm(why.trim()))) onClose() }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4 text-sm">
        <div>{children}</div>
        {reason && <Field label={reason}><input className={inputCls} value={why} onChange={(e) => setWhy(e.target.value)} required minLength={3} maxLength={200} autoFocus /></Field>}
        <Problem error={act.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Go back</Button><Button type="submit" disabled={act.busy || (!!reason && why.trim().length < 3)} className={danger ? '!bg-red-600 hover:!bg-red-700' : undefined}>{act.busy ? 'Please wait…' : action}</Button></div>
      </form>
    </Modal>
  )
}

const Card = ({ icon, title, aside, children }: { icon: ReactNode; title: string; aside?: ReactNode; children: ReactNode }) => (
  <section className="space-y-4 rounded-2xl p-5 ring-1 ring-line"><div className="flex items-center gap-2"><span className="text-brand-700">{icon}</span><h2 className="text-lg font-semibold">{title}</h2>{aside && <span className="ml-auto">{aside}</span>}</div>{children}</section>
)

// ───────────── the second step ─────────────

interface TwoStepStatus { mfaEnabled: boolean; mfaRequired: boolean; recoveryCodesLeft: number }
/** Setting up, and turning off, codes from an authenticator app. `onReady` runs once the recovery codes have been put away. */
export function TwoStep({ api, who, onReady }: { api: Api; who: 'staff' | 'operator'; onReady?: () => void }) {
  const st = useLoad(() => api<TwoStepStatus>('/auth/mfa/status'))
  const act = useAct()
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)
  const [code, setCode] = useState('')
  const [pw, setPw] = useState('')
  const [turningOff, setOff] = useState(false)
  if (!st.data) return st.error ? <Problem error={st.error} retry={() => void st.reload()} /> : <Loading />
  const s = st.data
  const enable = (e: FormEvent) => { e.preventDefault(); void act.run(async () => { const r = await api<{ recoveryCodes: string[] }>('/auth/mfa/enable', send('POST', { code })); setCodes(r.recoveryCodes); setSetup(null); setCode(''); await st.reload() }) }
  const disable = (e: FormEvent) => { e.preventDefault(); void act.run(async () => { await api('/auth/mfa/disable', send('POST', { password: pw, code })); setPw(''); setCode(''); setOff(false); await st.reload(); onReady?.() }) }
  return (
    <Card icon={<ShieldCheck size={20} />} title="Two-step sign-in" aside={<span className={clsx('rounded-full px-3 py-1 text-xs font-bold', s.mfaEnabled ? 'bg-brand-100 text-brand-700' : 'bg-slate-200 text-slate-600')}>{s.mfaEnabled ? 'On' : 'Off'}</span>}>
      <p className="text-sm text-muted">After your password you type a 6-digit code from an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, Authy). A stolen password alone is then useless.</p>
      {codes && (
        <div className="space-y-3 rounded-xl bg-amber-50 p-4 ring-1 ring-amber-200">
          <div><p className="text-sm font-semibold">Save these recovery codes now. They are shown once.</p><p className="text-xs text-muted">Each works one time if you lose your phone. Print them, or keep them somewhere other than your phone.</p></div>
          <ul className="grid grid-cols-2 gap-1 font-mono text-sm">{codes.map((c) => <li key={c} className="select-all">{c}</li>)}</ul>
          <div className="flex flex-wrap gap-2"><Button type="button" variant="ghost" onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}><Copy size={15} />Copy all</Button><Button type="button" onClick={() => { setCodes(null); onReady?.() }}>I have saved them</Button></div>
        </div>
      )}
      {!s.mfaEnabled && !setup && <Button type="button" disabled={act.busy} onClick={() => void act.run(async () => setSetup(await api('/auth/mfa/setup', send('POST'))))}>Set up</Button>}
      {setup && (
        <form onSubmit={enable} className="space-y-3">
          <p className="text-sm">1. Scan this with your authenticator app.</p>
          <img src={setup.qr} alt="Code to scan with your authenticator app" width={176} height={176} className="rounded-xl bg-white p-2 ring-1 ring-line" />
          <p className="text-xs text-muted">Cannot scan? Enter this key instead: <span className="select-all break-all font-mono">{setup.secret}</span></p>
          <Field label="2. Type the 6-digit code it shows"><div className="w-44"><CodeInput value={code} onChange={setCode} /></div></Field>
          <Button type="submit" disabled={code.length !== 6 || act.busy}>{act.busy ? 'Checking…' : 'Turn on'}</Button>
        </form>
      )}
      {s.mfaEnabled && !codes && <p className="text-sm text-muted">{s.recoveryCodesLeft} recovery code{s.recoveryCodesLeft === 1 ? '' : 's'} left.{s.mfaRequired && (who === 'operator' ? ' Operators always use two-step sign-in.' : ' Your organization requires two-step sign-in, so it cannot be turned off.')}</p>}
      {s.mfaEnabled && !s.mfaRequired && !turningOff && !codes && <Button type="button" variant="ghost" onClick={() => { act.clear(); setOff(true) }}>Turn off</Button>}
      {turningOff && (
        <form onSubmit={disable} className="space-y-3 border-t border-line pt-4">
          <p className="text-sm">Your password alone will be enough to sign in as you.</p>
          <Field label="Your password"><PasswordInput value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" required /></Field>
          <Field label="Current code, or a recovery code"><CodeInput recovery value={code} onChange={setCode} /></Field>
          <div className="flex gap-2"><Button type="button" variant="ghost" onClick={() => setOff(false)}>Keep it on</Button><Button type="submit" className="!bg-red-600 hover:!bg-red-700" disabled={!pw || code.length < 6 || act.busy}>Turn off</Button></div>
        </form>
      )}
      <Problem error={act.error} />
    </Card>
  )
}

// ───────────── my details, my password, my sign-ins ─────────────

interface Profile { name: string | null; email: string | null; phone: string | null; canChange: { phone: boolean; email: boolean } }
export function SignInDetails({ api }: { api: Api }) {
  const p = useLoad(() => api<Profile>('/auth/profile'))
  const [editing, setEditing] = useState<'phone' | 'email' | null>(null)
  if (!p.data) return p.error ? <Problem error={p.error} retry={() => void p.reload()} /> : <Loading />
  const row = (kind: 'phone' | 'email', icon: ReactNode, label: string) => (
    <div className="flex flex-wrap items-center gap-3 py-2.5"><span className="text-muted">{icon}</span><div className="min-w-0 flex-1"><p className="text-xs text-muted">{label}</p><p className="break-all text-sm font-semibold">{p.data![kind] ?? 'Not added'}</p></div>
      <Button type="button" variant="ghost" className="!py-1.5" disabled={!p.data!.canChange[kind]} onClick={() => setEditing(kind)}>{p.data![kind] ? 'Change' : 'Add'}</Button></div>
  )
  return (
    <Card icon={<KeyRound size={20} />} title="How you sign in">
      <p className="text-sm text-muted">Only you can change these. They are yours at every hospital you work at, and in the patient app.</p>
      <div className="divide-y divide-line">{row('phone', <Phone size={17} />, 'Mobile number')}{row('email', <Mail size={17} />, 'Email address')}</div>
      {!p.data.canChange.phone && <p className="text-xs text-muted">Changing them needs a code by SMS or email, and messages are not connected here yet.</p>}
      {editing && <ChangeContact api={api} kind={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void p.reload() }} />}
    </Card>
  )
}
function ChangeContact({ api, kind, onClose, onDone }: { api: Api; kind: 'phone' | 'email'; onClose: () => void; onDone: () => void }) {
  const act = useAct()
  const [value, setValue] = useState(''), [pw, setPw] = useState(''), [code, setCode] = useState(''), [sent, setSent] = useState(false)
  const ok = kind === 'phone' ? /^[6-9]\d{9}$/.test(value) : /^\S+@\S+\.\S+$/.test(value)
  const start = (e: FormEvent) => { e.preventDefault(); void act.run(async () => { await api('/auth/contact/start', send('POST', { [kind]: value, password: pw })); setSent(true) }) }
  const confirm = (e: FormEvent) => { e.preventDefault(); void act.run(async () => { await api('/auth/contact/confirm', send('POST', { [kind]: value, code })); onDone() }) }
  const what = kind === 'phone' ? 'mobile number' : 'email address'
  return (
    <Modal title={`Change your ${what}`} onClose={onClose}>
      {!sent ? (
        <form onSubmit={start} className="space-y-4">
          <Field label={`New ${what}`}>{kind === 'phone' ? <input className={inputCls} inputMode="numeric" autoComplete="tel-national" maxLength={10} value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))} /> : <input className={inputCls} type="email" autoComplete="email" value={value} onChange={(e) => setValue(e.target.value.trim())} />}</Field>
          <Field label="Your password"><PasswordInput autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required /></Field>
          <Problem error={act.error} />
          <Button type="submit" className="w-full" disabled={!ok || !pw || act.busy}>{act.busy ? 'Sending…' : 'Send a code to it'}</Button>
        </form>
      ) : (
        <form onSubmit={confirm} className="space-y-4">
          <p className="text-sm">Type the code sent to <b>{value}</b>. No code after a minute? Check it for mistakes. It may also already be in use on another account.</p>
          <Field label="6-digit code"><CodeInput value={code} onChange={setCode} autoFocus /></Field>
          <Problem error={act.error} />
          <div className="flex gap-2"><Button type="button" variant="ghost" onClick={() => { setSent(false); setCode(''); act.clear() }}>Back</Button><Button type="submit" className="flex-1" disabled={code.length !== 6 || act.busy}>Confirm</Button></div>
          <p className="text-xs text-muted">Your other devices will be signed out, and the old {what} gets a message about the change.</p>
        </form>
      )}
    </Modal>
  )
}

/** `onChanged` receives the new session that comes back; every other one has ended. */
export function PasswordForm<T>({ api, onChanged }: { api: Api; onChanged: (r: T) => void }) {
  const act = useAct()
  const [f, setF] = useState({ current: '', next: '', again: '' })
  const [done, setDone] = useState(false)
  const submit = (e: FormEvent) => { e.preventDefault(); setDone(false); void act.run(async () => { onChanged(await api<T>('/auth/change-password', send('POST', { currentPassword: f.current, newPassword: f.next }))); setF({ current: '', next: '', again: '' }); setDone(true) }) }
  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Current password"><PasswordInput autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required /></Field>
      <NewPassword value={f.next} again={f.again} onChange={(next, again) => setF({ ...f, next, again })} />
      <Problem error={act.error} />
      {done && <p role="status" className="text-sm font-medium text-brand-700">Password changed. Your other devices were signed out.</p>}
      <Button type="submit" disabled={act.busy || !f.current || !passwordReady(f.next, f.again)}>{act.busy ? 'Saving…' : 'Save password'}</Button>
    </form>
  )
}
export const PasswordCard = <T,>(p: { api: Api; onChanged: (r: T) => void }) => <Card icon={<Lock size={20} />} title="Change your password"><PasswordForm {...p} /></Card>

interface SessionRow { id: string; current: boolean; device: string; where: string | null; ip: string | null; signedInAt: string; lastUsedAt: string }
const when = (d: string) => { const m = Math.round((Date.now() - new Date(d).getTime()) / 60_000); return m < 2 ? 'just now' : m < 60 ? `${m} minutes ago` : new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) }
export function SessionList({ api }: { api: Api }) {
  const l = useLoad(() => api<SessionRow[]>('/auth/sessions'))
  const act = useAct()
  const [ending, setEnding] = useState(false)
  const others = l.data?.filter((s) => !s.current).length ?? 0
  return (
    <Card icon={<Monitor size={20} />} title="Where you are signed in" aside={others > 0 && <Button type="button" variant="ghost" className="!py-1.5" onClick={() => setEnding(true)}>Sign out everywhere else</Button>}>
      <p className="text-sm text-muted">If you do not recognise one, sign it out and change your password.</p>
      {!l.data ? (l.error ? <Problem error={l.error} retry={() => void l.reload()} /> : <Loading />) : (
        <ul className="divide-y divide-line">{l.data.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-3 py-3">
            <span className="text-muted">{/app/.test(s.device) ? <Smartphone size={18} /> : <Monitor size={18} />}</span>
            <div className="min-w-0 flex-1"><p className="text-sm font-semibold">{s.device}{s.current && <span className="ml-2 rounded-full bg-brand-100 px-2 py-0.5 text-xs font-semibold text-brand-700">This device</span>}</p>
              <p className="text-xs text-muted">{[s.where, `used ${when(s.lastUsedAt)}`, `signed in ${when(s.signedInAt)}`, s.ip].filter(Boolean).join(' · ')}</p></div>
            {!s.current && <Button type="button" variant="ghost" className="!py-1.5" disabled={act.busy} onClick={() => void act.run(async () => { await api(`/auth/sessions/${s.id}`, { method: 'DELETE' }); await l.reload() })}>Sign out</Button>}
          </li>))}</ul>
      )}
      <Problem error={act.error} />
      {ending && <ConfirmModal title="Sign out everywhere else" action={`Sign out ${others} other device${others === 1 ? '' : 's'}`} onClose={() => setEnding(false)} onConfirm={async () => { await api('/auth/sessions/end', send('POST', { others: true })); await l.reload() }}><p>You stay signed in here. Anything not yet saved on the other devices is lost.</p></ConfirmModal>}
    </Card>
  )
}

/** The three ways to choose a new password when the old one is gone. */
export function ForgotForm({ api, onDone }: { api: Api; onDone: ReactNode }) {
  const opt = useLoad(() => api<{ codes: boolean; emailCodes: boolean }>('/auth/options'))
  const act = useAct()
  const [who, setWho] = useState(''), [step, setStep] = useState<'who' | 'code' | 'done'>('who')
  const [f, setF] = useState({ code: '', next: '', again: '' })
  const contact = who.includes('@') ? { email: who.trim().toLowerCase() } : { phone: who.trim() }
  const valid = who.includes('@') ? /^\S+@\S+\.\S+$/.test(who.trim()) : /^[6-9]\d{9}$/.test(who.trim())
  if (!opt.data) return opt.error ? <Problem error={opt.error} retry={() => void opt.reload()} /> : <Loading />
  if (!opt.data.codes) return <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">Codes by SMS or email are not connected here yet. Ask your hospital's admin for a reset link: they can make one from the staff list.</p>
  if (step === 'done') return <div className="space-y-4"><p role="status" className="rounded-xl bg-brand-50 p-4 text-sm font-medium text-brand-800">Your password is changed and every device was signed out. If you use two-step sign-in, you still need your code.</p>{onDone}</div>
  const ask = (e?: FormEvent) => { e?.preventDefault(); void act.run(async () => { await api('/auth/password/forgot', send('POST', contact)); setStep('code') }) }
  return step === 'who' ? (
    <form onSubmit={ask} className="space-y-4">
      <Field label={opt.data.emailCodes ? 'Mobile number or email' : 'Mobile number'}><input className={inputCls} autoComplete="username" value={who} onChange={(e) => setWho(e.target.value)} autoFocus /></Field>
      <Problem error={act.error} />
      <Button type="submit" className="w-full" disabled={!valid || act.busy}>{act.busy ? 'Please wait…' : 'Send me a code'}</Button>
    </form>
  ) : (
    <form onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api('/auth/password/forgot/confirm', send('POST', { ...contact, code: f.code, newPassword: f.next })); setStep('done') }) }} className="space-y-4">
      <p className="text-sm">If <b>{who}</b> has an account, a 6-digit code is on its way. It works for 10 minutes.</p>
      <Field label="6-digit code"><CodeInput value={f.code} onChange={(code) => setF({ ...f, code })} autoFocus /></Field>
      <NewPassword value={f.next} again={f.again} onChange={(next, again) => setF({ ...f, next, again })} />
      <Problem error={act.error} />
      <Button type="submit" className="w-full" disabled={f.code.length !== 6 || !passwordReady(f.next, f.again) || act.busy}>{act.busy ? 'Saving…' : 'Change my password'}</Button>
      <Button type="button" variant="ghost" className="w-full" onClick={() => { setStep('who'); act.clear() }}>Use a different number, or send again</Button>
    </form>
  )
}

// ───────────── the lock over an unattended screen ─────────────

export function IdleWarning({ secondsLeft, onStay, onLock }: { secondsLeft: number; onStay: () => void; onLock: () => void }) {
  const stay = useRef<HTMLButtonElement>(null)
  useEffect(() => { stay.current?.focus() }, [])
  return createPortal(
    <div className="fixed inset-x-0 bottom-6 z-[90] mx-auto w-[min(38rem,calc(100vw-2rem))]" role="alertdialog" aria-label="You will be signed out soon">
      <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-white p-4 shadow-2xl ring-2 ring-amber-300">
        <Clock size={22} className="shrink-0 text-amber-600" /><p className="min-w-0 flex-1 text-sm"><b>Still there?</b> This screen locks in <b className="tabular-nums">{secondsLeft}</b> second{secondsLeft === 1 ? '' : 's'}. What you have typed stays.</p>
        <div className="flex gap-2"><Button type="button" variant="ghost" className="!py-2" onClick={onLock}>Lock now</Button><Button ref={stay} type="button" className="!py-2" onClick={onStay}>Stay signed in</Button></div>
      </div>
    </div>, document.body)
}

export type UnlockResult = { challenge: string } | void
const WHY: Record<LockReason, string> = {
  idle: 'The screen was left unused, so it was locked to keep patient records private.',
  locked: 'The screen is locked.',
  ended: 'Your sign-in ended. This happens when your password or access changes, or when you sign out on another device.',
}
/**
 * Covers the whole screen without closing what is under it, so half-typed work is still there when the same person comes back. The server session is
 * already over: nothing behind this cover can load or save until a password is accepted.
 */
export function LockScreen({ name, account, reason, unlock, second, switchUser }: { name: string | null; account: string; reason: LockReason; unlock: (password: string) => Promise<UnlockResult>; second: (challenge: string, code: string) => Promise<void>; switchUser: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const act = useAct()
  const [pw, setPw] = useState(''), [challenge, setChallenge] = useState<string | null>(null), [code, setCode] = useState(''), [leaving, setLeaving] = useState(false)
  // Everything else on the page, open dialogs included, is out of reach of the mouse, the keyboard and screen readers.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const covered = [...document.body.children].filter((el) => !el.contains(box.current) && !el.hasAttribute('inert'))
    for (const el of covered) el.setAttribute('inert', '')
    const keys = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.ctrlKey || e.metaKey || !box.current?.contains(e.target as Node)) e.stopImmediatePropagation() }
    window.addEventListener('keydown', keys, true)
    box.current?.querySelector('input')?.focus()
    return () => { window.removeEventListener('keydown', keys, true); for (const el of covered) el.removeAttribute('inert'); before?.focus?.() }
  }, [])
  const submit = (e: FormEvent) => { e.preventDefault(); void act.run(async () => { if (challenge) return second(challenge, code); let r: UnlockResult
    try { r = await unlock(pw) } catch (err) { throw (err as { status?: number }).status === 401 ? new Error('That password is not right') : err }
    setPw(''); if (r) setChallenge(r.challenge)
  }) }
  return createPortal(
    <div ref={box} role="dialog" aria-modal="true" aria-label="Screen locked" className="fixed inset-0 z-[100] grid place-items-center overflow-auto bg-[#0b1a33] p-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 shadow-2xl sm:p-8">
        <Lock className="text-brand-800" size={28} />
        {leaving ? (
          <>
            <div><h1 className="text-xl font-semibold">Sign in as someone else?</h1><p className="mt-1 text-sm text-muted">Anything {name ?? 'the last person'} had typed and not saved on this screen will be lost.</p></div>
            <Button type="button" className="w-full" onClick={switchUser}>Continue to sign-in</Button>
            <Button type="button" variant="ghost" className="w-full" onClick={() => setLeaving(false)}>Go back</Button>
          </>
        ) : (
          <>
            <div><h1 className="text-xl font-semibold">{name ?? account}</h1><p className="mt-1 text-sm text-muted">{WHY[reason]} Your work is still here: sign in to carry on.</p></div>
            <input type="text" autoComplete="username" value={account} readOnly hidden />
            {challenge ? <Field label="Code from your authenticator app"><CodeInput recovery value={code} onChange={setCode} autoFocus /></Field> : <Field label="Password"><PasswordInput autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required /></Field>}
            <Problem error={act.error} />
            <Button type="submit" className="w-full" disabled={act.busy || (challenge ? code.length < 6 : !pw)}>{act.busy ? 'Checking…' : 'Unlock'}</Button>
            <Button type="button" variant="ghost" className="w-full" onClick={() => setLeaving(true)}>Not {name?.split(' ')[0] ?? 'you'}? Switch user</Button>
          </>
        )}
      </form>
    </div>, document.body)
}
export const isSignInFirst = (e: unknown) => codeOf(e) === 'SIGN_IN_TO_ACCEPT'
