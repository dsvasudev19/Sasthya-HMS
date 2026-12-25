import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from '@hms/ui-web'
import { useState } from 'react'
import { Load } from '../../components/States'
import { Button, Field, inputCls } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { onlyAmount, paiseOf } from '../../lib/money'
import { useUnsaved } from '../../lib/unsaved'

interface Limits { cashLimitOn: boolean; cashLimitPaise: number; discountCeilings: Record<string, number>; collectionTargetPercent: number | null; canEdit: boolean; defaultCeiling: number; roles: { key: string; name: string; ceiling: number }[] }
const LAW = 20_000_000

/** How much one person may give away alone, and how much cash the hospital accepts. Everyone who bills can read it; only the owner changes it. */
export default function MoneyLimits() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['settings', 'money'], queryFn: () => api<Limits>('/settings/money') })
  const s = q.data
  const [on, setOn] = useState<boolean | null>(null)
  const [cash, setCash] = useState<string | null>(null)
  const [caps, setCaps] = useState<Record<string, string>>({})
  const [target, setTarget] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const nowOn = on ?? s?.cashLimitOn ?? true, nowCash = cash === null ? s?.cashLimitPaise ?? LAW : paiseOf(cash)
  const capOf = (r: Limits['roles'][number]) => (caps[r.key] === undefined ? r.ceiling : Math.min(100, Number(caps[r.key] || 0)))
  const nowTarget = target === null ? s?.collectionTargetPercent ?? null : target === '' ? null : Number(target)
  const looser = !!s && ((s.cashLimitOn && !nowOn) || nowCash > s.cashLimitPaise || s.roles.some((r) => capOf(r) > r.ceiling))
  const changed = !!s && (nowTarget !== s.collectionTargetPercent || nowOn !== s.cashLimitOn || nowCash !== s.cashLimitPaise || s.roles.some((r) => capOf(r) !== r.ceiling))
  const undo = () => { setOn(null); setCash(null); setCaps({}); setTarget(null); setReason('') }
  const save = useMutation({
    mutationFn: () => api('/settings/money', { method: 'PUT', body: JSON.stringify({ cashLimitOn: nowOn, cashLimitPaise: nowCash, collectionTargetPercent: nowTarget, discountCeilings: { ...s!.discountCeilings, ...Object.fromEntries(s!.roles.map((r) => [r.key, capOf(r)])) }, reason: reason.trim() || undefined }) }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['settings', 'money'] }); undo(); toast('Limits saved') },
  })
  useUnsaved(changed)
  if (!s) return <Load q={q} what="The money limits" />
  const cashOk = nowCash >= 100_000 && nowCash <= LAW
  return (
    <div className="max-w-2xl space-y-5 text-sm">
      <fieldset disabled={!s.canEdit || save.isPending} className="space-y-5">
        <section className="space-y-3 rounded-2xl p-5 ring-1 ring-line">
          <h2 className="font-semibold">Discounts</h2>
          <p className="text-muted">The largest discount each role may give alone. Above it, somebody who approves discounts has to agree from their own screen. Nobody can approve their own.</p>
          {s.roles.length === 0 && <p>No role can make bills yet.</p>}
          <div className="grid gap-3 sm:grid-cols-2">{s.roles.map((r) => <Field key={r.key} label={`${r.name} (%)`}><input className={`${inputCls} !w-28`} inputMode="decimal" value={caps[r.key] ?? String(r.ceiling)} onChange={(e) => setCaps({ ...caps, [r.key]: onlyAmount(e.target.value) })} /></Field>)}</div>
        </section>
        <section className="space-y-3 rounded-2xl p-5 ring-1 ring-line">
          <h2 className="font-semibold">Cash limit</h2>
          <p>Indian income-tax law does not allow anyone to receive ₹2,00,000 or more in cash from one person in a day, for one transaction, or for transactions about one event. The system adds up cash on bills and deposits for each patient by day, by bill and by hospital stay, and stops at the limit.</p>
          <p className="text-xs text-muted">Section 186(1), <a className="font-semibold text-brand-700 underline underline-offset-2" href="https://www.incometaxindia.gov.in/w/section-186-41" target="_blank" rel="noreferrer">Income-tax Act, 2025</a> (section 269ST of the 1961 Act before 1 April 2026). Ask your accountant how it applies to your hospital.</p>
          <label className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={nowOn} onChange={(e) => setOn(e.target.checked)} /> Stop cash at the limit</label>
          {nowOn && <Field label="Stop at (₹)"><input className={`${inputCls} !w-40`} inputMode="decimal" value={cash ?? String(s.cashLimitPaise / 100)} onChange={(e) => setCash(onlyAmount(e.target.value))} /></Field>}
          {nowOn && !cashOk && <p className="text-red-600">Between ₹1,000 and {rupees(LAW)}. A hospital may set a lower limit than the law, not a higher one.</p>}
          {!nowOn && <p className="rounded-xl bg-red-50 p-3 text-red-800 ring-1 ring-red-200">With this off, nothing stops the desk from taking more cash than the law allows. Billing shows a warning to everybody, and the audit trail keeps your name and reason.</p>}
        </section>
        <section className="space-y-3 rounded-2xl p-5 ring-1 ring-line">
          <h2 className="font-semibold">What you aim to collect</h2>
          <p className="text-muted">The share of the month’s billing you want received by the end of the month. The overview points it out only when a finished month was below this. Leave it empty to have nothing pointed out.</p>
          <Field label="Collect at least (%)"><input className={`${inputCls} !w-28`} inputMode="numeric" value={target ?? (s.collectionTargetPercent === null ? '' : String(s.collectionTargetPercent))} onChange={(e) => { const n = e.target.value.replace(/\D/g, ''); if (n === '' || (Number(n) >= 1 && Number(n) <= 100)) setTarget(n) }} /></Field>
        </section>
        {s.canEdit && changed && (
          <section className="space-y-3 rounded-2xl p-5 ring-1 ring-line">
            {looser && <Field label="Why this is being loosened (at least 10 letters)"><input className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
            <div className="flex gap-2"><Button disabled={(nowOn && !cashOk) || (looser && reason.trim().length < 10)} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save the limits'}</Button><Button variant="ghost" onClick={undo}>Undo the changes</Button></div>
          </section>
        )}
      </fieldset>
      {save.error && <p role="alert" className="text-red-600">{save.error.message}</p>}
      {!s.canEdit && <p className="text-xs text-muted">Only the organization admin can change these.</p>}
    </div>
  )
}
