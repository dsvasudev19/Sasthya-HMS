import { useQuery, useQueryClient } from '@tanstack/react-query'
import { QRCodeSVG } from 'qrcode.react'
import { useState } from 'react'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { useMoney } from '../lib/money'
import type { CardDetail } from '../lib/types'
import Choice from './Choice'
import { Hold, MoneyNotice } from './Money'
import { Load } from './States'
import { Button, Modal } from './ui'

export default function CardDetailModal({ cardId, initial, onClose }: { cardId: string; initial?: CardDetail; onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const [method, setMethod] = useState<'CASH' | 'UPI' | 'CARD' | ''>('')
  const card = useQuery({ queryKey: ['card', cardId], queryFn: () => api<CardDetail>(`/cards/${cardId}`), initialData: initial }), data = card.data
  const renew = useMoney<CardDetail>({
    scope: `card-renew:${cardId}`, label: `Renewal of card ${data?.cardNo ?? ''}`, path: `/cards/${cardId}/renew`, body: () => ({ paymentMethod: method }),
    onSuccess: (d) => { qc.setQueryData(['card', cardId], d); qc.invalidateQueries({ queryKey: ['cards'] }) },
  })
  if (!data) return <Modal title="Health card" onClose={onClose}><Load q={card} what="This card" /></Modal>
  const active = data.activeSubscription
  return (
    <Modal title="Health card" onClose={onClose}>
      {data.amountDuePaise !== undefined && (
        <p role="status" className="mb-4 rounded-xl bg-brand-50 px-4 py-3 text-sm font-semibold text-brand-800 ring-1 ring-brand-200">{rupees(data.amountDuePaise)} to take from the patient</p>
      )}
      <div className="flex items-center gap-5 rounded-2xl bg-surface p-4">
        <div className="rounded-xl bg-white p-2"><QRCodeSVG value={data.cardNo} size={96} /></div>
        <div>
          <p className="text-xs text-muted">{data.plan.name}</p>
          <p className="text-lg font-bold tracking-wide">{data.cardNo}</p>
          <p className="mt-1 text-sm text-muted">Owner: {data.owner.fullName}</p>
          <p className={`mt-1 text-sm font-semibold ${active ? 'text-brand-700' : 'text-amber-700'}`}>{active ? `Valid until ${fmtDate(active.endsAt)}` : 'The plan has ended. Renew it to cover visits.'}</p>
        </div>
      </div>
      <h3 className="mb-2 mt-5 text-sm font-semibold">Covered members</h3>
      <ul className="space-y-2">
        {data.members.map((m) => (
          <li key={m.patient.id} className="flex items-center justify-between rounded-xl border border-line px-4 py-2.5 text-sm">
            <span className="font-medium">{m.patient.fullName}</span>
            <span className="text-xs text-muted">
              {m.coverage?.subscriptionId ? `${m.coverage.remaining.inPerson} of ${m.coverage.limits.inPerson} visits left, ${m.coverage.remaining.tele} of ${m.coverage.limits.tele} by video` : 'No plan running'}
            </span>
          </li>
        ))}
      </ul>
      {can('cards:write') && <><Hold m={renew} className="mt-5 flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <div className="min-w-56 flex-1"><Choice label="How they pay" value={method} onChange={setMethod} options={[{ value: 'CASH', label: 'Cash' }, { value: 'UPI', label: 'UPI' }, { value: 'CARD', label: 'Card' }]} /></div>
        <Button disabled={!method || renew.isPending} onClick={() => renew.send()}>{renew.isPending ? 'Saving…' : `Take ${rupees(data.plan.planPricePaise)} and renew`}</Button>
      </Hold>
      <p className="mt-2 text-xs text-muted">Choose how they pay to renew. Only the plan is charged; the card itself is paid for once.</p>
      <div className="mt-2"><MoneyNotice m={renew} /></div></>}
    </Modal>
  )
}
