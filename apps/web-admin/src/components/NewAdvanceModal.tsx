import { useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { openFile } from '../lib/api'
import { rupees } from '../lib/format'
import { onlyAmount, paiseOf, useMoney, type Tender } from '../lib/money'
import type { PatientAdvance, PatientRow } from '../lib/types'
import { Hold, MoneyNotice } from './Money'
import PatientSearch from './PatientSearch'
import { REFERENCE, TenderPick } from './TakePayment'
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
  const [method, setMethod] = useState<Tender | null>(null)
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
    if (patient && amountPaise > 0 && method) create.send()
  }

  return (
    <Modal title="Take a deposit" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4 text-sm">
        <Hold m={create} className="space-y-4">
        <p className="text-xs text-muted">Money taken before there is a bill, for a stay or an operation. It is used on this patient's bills later, and what is left can be given back.</p>

        <Field label="Patient">
          <PatientSearch value={patient} onChange={setPatient} autoFocus={!initialPatient} />
        </Field>

        <Field label="Deposit amount (₹)" required>
          <input className={inputCls} inputMode="decimal" placeholder="5000" value={amount} onChange={(e) => setAmount(onlyAmount(e.target.value))} required autoFocus={!!initialPatient} />
        </Field>
        <TenderPick value={method} onChange={setMethod} wide />
        {method && REFERENCE[method] && <Field label={REFERENCE[method]!}><input className={inputCls} maxLength={60} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}

        <Field label="What it is for (optional)">
          <input
            className={inputCls}
            placeholder="Operation next week"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>

        <Button type="submit" className="w-full" disabled={!patient || amountPaise < 100 || !method}>{create.isPending ? 'Saving…' : !patient ? 'Choose the patient' : amountPaise < 100 ? 'Enter the amount' : !method ? 'Choose how they pay' : `Take ${rupees(amountPaise)} and open the receipt`}</Button>
        </Hold>
        <MoneyNotice m={create} />
      </form>
    </Modal>
  )
}
