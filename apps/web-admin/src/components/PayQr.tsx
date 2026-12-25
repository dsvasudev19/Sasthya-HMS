import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { QrCode } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { rupees } from '../lib/format'
import { paiseOf } from '../lib/money'
import { VISIT_KEYS } from '../lib/today'
import { Button, Field, inputCls } from './ui'

interface Checked { online: boolean; takenPaise: number; duePaise: number }

/**
 * A code for this patient and this bill, to scan with their phone and pay online. The amount can be changed, and each amount gets a new code. While a
 * code is shown the server is asked whether the money has arrived; it is also asked once when the bill is opened, for a code closed too soon.
 */
export default function PayQr({ invoiceId, duePaise, auto, onPaid }: { invoiceId: string; duePaise: number; /** Make the code at once, for all that is due. */ auto?: boolean; onPaid?: (takenPaise: number) => void }) {
  const qc = useQueryClient()
  const [amount, setAmount] = useState(String(duePaise / 100))
  const [shown, setShown] = useState<{ url: string; amountPaise: number } | null>(null)
  const [received, setReceived] = useState(0)
  const paise = paiseOf(amount), fits = paise >= 100 && paise <= duePaise
  const make = useMutation({
    mutationFn: (amountPaise: number) => api<{ url: string; amountPaise: number }>(`/invoices/${invoiceId}/pay-qr`, { method: 'POST', body: JSON.stringify({ amountPaise }) }),
    onSuccess: (r) => { setShown(r); setReceived(0) },
  })
  const check = useQuery({
    queryKey: ['pay-qr', invoiceId], queryFn: () => api<Checked>(`/invoices/${invoiceId}/pay-qr/check`, { method: 'POST' }),
    refetchInterval: shown ? 3000 : false, gcTime: 0,
  })
  const taken = check.data?.takenPaise ?? 0
  useEffect(() => {
    if (!taken) return
    setShown(null); setReceived(taken); onPaid?.(taken)
    for (const k of ['invoice', 'invoices', 'dues', 'collections', ...VISIT_KEYS]) void qc.invalidateQueries({ queryKey: [k] })
  }, [check.dataUpdatedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  const made = useRef(false)
  const online = check.data?.online
  useEffect(() => { if (auto && online && !made.current && duePaise >= 100) { made.current = true; make.mutate(duePaise) } }, [auto, online, duePaise]) // eslint-disable-line react-hooks/exhaustive-deps

  if (received && !onPaid) return <p role="status" className="rounded-xl bg-brand-50 px-3.5 py-3 text-sm font-semibold text-brand-800">{rupees(received)} received online.</p>
  if (check.isPending || (check.data && !online)) return null
  const onThisMachine = shown && /\/\/(localhost|127\.0\.0\.1)/.test(shown.url)
  return (
    <section aria-label="Payment QR code" className="space-y-3 rounded-xl p-3 ring-1 ring-line">
      <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (fits) make.mutate(paise) }}>
        <Field label="QR amount (₹)" className="min-w-0 flex-1" error={amount && !fits ? `Between ₹1 and ${rupees(duePaise)}.` : null}>
          <input className={inputCls} inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setShown(null) }} />
        </Field>
        <Button type="submit" variant={shown ? 'ghost' : 'primary'} disabled={!fits || make.isPending} className="mb-0.5"><QrCode size={16} /> {shown ? 'New code' : 'Show QR'}</Button>
      </form>
      {make.error && <p role="alert" className="text-sm text-red-600">{make.error.message}</p>}
      {shown && (
        <div className="flex flex-col items-center gap-2 text-center">
          <span className="rounded-xl bg-[#fff] p-3 ring-1 ring-line"><QRCodeSVG value={shown.url} size={192} title={`Pay ${rupees(shown.amountPaise)}`} /></span>
          <p className="text-lg font-bold tabular-nums">{rupees(shown.amountPaise)}</p>
          <p role="status" className="text-xs text-muted">The patient scans this with their phone camera and pays. This screen updates by itself.</p>
          {onThisMachine && <p className="text-xs font-semibold text-amber-700">This code points at this computer, so a phone cannot open it. Set PUBLIC_API_URL on the server.</p>}
        </div>
      )}
      {check.error && <p role="alert" className="text-xs text-red-600">{check.error.message}</p>}
    </section>
  )
}
