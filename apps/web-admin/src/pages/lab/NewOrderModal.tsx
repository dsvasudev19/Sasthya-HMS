import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'
import { Hold, MoneyNotice } from '../../components/Money'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import { Button, Field, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { useMoney } from '../../lib/money'
import { refreshLab } from '../../lib/lab'
import type { LabTest, PatientRow } from '../../lib/types'

/** A walk-in or desk order. A doctor's own order is placed inside the visit. */
export default function NewOrderModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const [patient, setPatient] = useState<PatientRow | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [method, setMethod] = useState<'CASH' | 'UPI' | 'CARD' | 'NONE'>('CASH')
  const tests = useQuery({ queryKey: ['lab-tests'], queryFn: () => api<LabTest[]>('/lab/tests') })
  const total = picked.reduce((s, id) => s + (tests.data?.find((t) => t.id === id)?.pricePaise ?? 0), 0)

  const create = useMoney({
    scope: 'lab-order-new', label: `Lab order for ${patient?.fullName ?? 'a patient'}`, path: '/lab/orders',
    body: () => ({ patientId: patient!.id, testIds: picked, payment: method !== 'NONE' ? { method } : undefined }),
    onSuccess: () => {
      refreshLab(qc)
      onClose()
    },
  })

  return (
    <Modal title="New lab order" onClose={onClose}>
      <Hold m={create} className="space-y-4">
        <Field label="Patient"><PatientSearch value={patient} onChange={setPatient} autoFocus /></Field>
        <Field label="Tests">
          <div className="flex flex-wrap gap-2">
            {tests.data?.map((t) => {
              const on = picked.includes(t.id)
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setPicked((x) => (on ? x.filter((y) => y !== t.id) : [...x, t.id]))}
                  className={clsx('rounded-full border px-3 py-1.5 text-xs font-semibold', on ? 'border-brand-800 bg-brand-800 text-white' : 'border-line bg-white hover:border-brand-300')}
                >
                  {t.name} · {rupees(t.pricePaise)}
                </button>
              )
            })}
          </div>
        </Field>
        <Field label="Payment">
          <Select
            value={method}
            onChange={setMethod}
            options={[
              { value: 'CASH', label: 'Cash' },
              { value: 'UPI', label: 'UPI' },
              { value: 'CARD', label: 'Card' },
              { value: 'NONE', label: 'Bill only, pay later' },
            ]}
          />
        </Field>
        <Button className="w-full" disabled={!patient || picked.length === 0 } onClick={() => create.send()}>
          {create.isPending ? 'Saving…' : method === 'NONE' ? `Create order ${rupees(total)}` : `Collect ${rupees(total)} and order`}
        </Button>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={create} /></div>
    </Modal>
  )
}
