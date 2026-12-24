import { useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { openFile } from '../lib/api'
import { rupees } from '../lib/format'
import { onlyAmount, paiseOf, TENDERS, useMoney, type Tender } from '../lib/money'
import type { PatientAdvance, PatientRow } from '../lib/types'
import { Hold, MoneyNotice } from './Money'
import PatientSearch from './PatientSearch'
import Select from './Select'
import { Button, Field, inputCls, Modal } from './ui'

export default function NewAdvanceModal({
  initialPatient = null,
  onClose,
  onCreated,
}: {
  initialPatient?: PatientRow | null
  onClose: () => void
  onCreated?: (adv: PatientAdvance) => void
}) {
  const qc = useQueryClient()
  const [patient, setPatient] = useState<PatientRow | null>(initialPatient)
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<Tender>('CASH')
  const [reference, setReference] = useState('')
  const [notes, setNotes] = useState('')

  const amountPaise = paiseOf(amount)

  const create = useMoney<PatientAdvance>({
    scope: 'deposit', label: `Deposit of ${rupees(amountPaise)} from ${patient?.fullName ?? 'a patient'}`, path: () => `/patients/${patient!.id}/advances`,
    body: () => ({ amountPaise, method, reference: reference.trim() || undefined, notes: notes.trim() || undefined }),
    onSuccess: (adv) => {
      for (const k of ['advances', 'patient-advances', 'collections', 'ipd']) void qc.invalidateQueries({ queryKey: [k] })
      onCreated?.(adv)
      void openFile(`/advances/${adv.id}/receipt.pdf`)
      onClose()
    },
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (patient && amountPaise > 0) create.send()
  }

  return (
    <Modal title="Take a deposit" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4 text-sm">
        <Hold m={create} className="space-y-4">
        <p className="text-xs text-muted">Money taken before there is a bill, for a stay or an operation. It is used on this patient's bills later, and what is left can be given back.</p>

        <Field label="Patient">
          <PatientSearch value={patient} onChange={setPatient} autoFocus={!initialPatient} />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Deposit amount (₹)">
            <input
              className={inputCls}
              inputMode="decimal"
              placeholder="5000"
              value={amount}
              onChange={(e) => setAmount(onlyAmount(e.target.value))}
              required
            />
          </Field>

          <Field label="Payment method">
            <Select
              value={method}
              onChange={setMethod}
              options={TENDERS}
              ariaLabel="Payment method"
            />
          </Field>
        </div>

        {method !== 'CASH' && (
          <Field label={method === 'CHEQUE' ? 'Cheque number and bank' : 'Payment reference'}>
            <input
              className={inputCls}
              placeholder={method === 'CHEQUE' ? '123456, State Bank' : 'UPI reference or slip number'}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </Field>
        )}

        <Field label="What it is for (optional)">
          <input
            className={inputCls}
            placeholder="Operation next week"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>

        <Button type="submit" className="w-full" disabled={!patient || amountPaise < 100}>{create.isPending ? 'Saving…' : amountPaise > 0 ? `Take ${rupees(amountPaise)} and open the receipt` : 'Take deposit'}</Button>
        </Hold>
        <MoneyNotice m={create} />
      </form>
    </Modal>
  )
}
