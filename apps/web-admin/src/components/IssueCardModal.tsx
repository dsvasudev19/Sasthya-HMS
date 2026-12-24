import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api } from '../lib/api'
import { rupees } from '../lib/format'
import { useMoney } from '../lib/money'
import type { CardDetail, CardPlan, PatientRow } from '../lib/types'
import Choice from './Choice'
import { Hold, MoneyNotice } from './Money'
import { Empty, Load } from './States'
import PatientSearch from './PatientSearch'
import { Button, Field, Modal } from './ui'

type Way = 'CASH' | 'UPI' | 'CARD'
export default function IssueCardModal({ onClose, onIssued }: { onClose: () => void; onIssued: (c: CardDetail) => void }) {
  const qc = useQueryClient()
  const [planId, setPlanId] = useState('')
  const [owner, setOwner] = useState<PatientRow | null>(null)
  const [others, setOthers] = useState<PatientRow[]>([])
  const [method, setMethod] = useState<Way | ''>('')

  const plans = useQuery({ queryKey: ['card-plans'], queryFn: () => api<CardPlan[]>('/card-plans') })
  const plan = plans.data?.find((p) => p.id === planId)

  const issue = useMoney<CardDetail>({
    scope: 'card-new', label: `Health card for ${owner?.fullName ?? 'a patient'}`, path: '/cards', body: () => ({ planId, ownerPatientId: owner!.id, memberPatientIds: others.map((o) => o.id), paymentMethod: method }),
    onSuccess: (c) => { qc.invalidateQueries({ queryKey: ['cards'] }); qc.invalidateQueries({ queryKey: ['invoices'] }); onIssued(c) },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); issue.send() }
  const taken = [owner?.id, ...others.map((o) => o.id)].filter(Boolean) as string[]
  const room = plan ? plan.maxMembers - 1 - others.length : 0

  return (
    <Modal title="Issue a health card" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Hold m={issue} className="space-y-4">
        <Load q={plans} what="The card plans">{(list) => list.length === 0 ? <Empty>No card plan is set up. An administrator adds them under Settings.</Empty> : <div role="radiogroup" aria-label="Plan" className="space-y-2">
          {list.map((p) => (
            <button type="button" role="radio" aria-checked={planId === p.id} key={p.id} onClick={() => { setPlanId(p.id); setOthers([]) }}
              className={clsx('w-full rounded-2xl border-2 p-4 text-left outline-none transition focus-visible:ring-4 focus-visible:ring-brand-200', planId === p.id ? 'border-brand-500 bg-brand-50' : 'border-line hover:border-brand-200')}>
              <div className="flex items-center justify-between"><span className="font-semibold">{p.name}</span><span className="font-bold text-brand-700">{rupees(p.issueFeePaise + p.planPricePaise)}</span></div>
              <p className="mt-1 text-xs text-muted">{rupees(p.issueFeePaise)} for the card, once, and {rupees(p.planPricePaise)} for {p.durationMonths} months. {p.inPersonVisits} visits and {p.teleVisits} video visits for each person.</p>
            </button>
          ))}
        </div>}</Load>
        {plan && (
          <>
            <Field label={plan.maxMembers > 1 ? 'Card owner' : 'Patient'}>
              <PatientSearch value={owner} onChange={setOwner} exclude={others.map((o) => o.id)} />
            </Field>
            {plan.maxMembers > 1 && (
              <Field label={`Other members (${others.length}/${plan.maxMembers - 1})`}>
                <div className="space-y-2">
                  {others.map((o) => (
                    <div key={o.id} className="flex items-center justify-between rounded-xl bg-surface px-3 py-2 text-sm"><span className="font-medium">{o.fullName} <span className="text-xs text-muted">{o.patientNo}</span></span>
                      <button type="button" onClick={() => setOthers((x) => x.filter((y) => y.id !== o.id))} className="rounded-full p-1 text-muted hover:text-red-600" aria-label={`Remove ${o.fullName}`}><X size={14} /></button></div>
                  ))}
                  {room > 0 && <PatientSearch value={null} onChange={(p) => p && setOthers((x) => [...x, p])} exclude={taken} placeholder="Add a family member" />}
                </div>
              </Field>
            )}
            <Field label="How they pay" group required><Choice label="How they pay" value={method} onChange={setMethod} options={[{ value: 'CASH', label: 'Cash' }, { value: 'UPI', label: 'UPI' }, { value: 'CARD', label: 'Card' }]} /></Field>
          </>
        )}
        <Button type="submit" className="w-full" disabled={!plan || !owner || !method}>{issue.isPending ? 'Saving…' : plan ? `Take ${rupees(plan.issueFeePaise + plan.planPricePaise)} and issue the card` : 'Choose a plan'}</Button>
        </Hold>
        <MoneyNotice m={issue} />
      </form>
    </Modal>
  )
}
