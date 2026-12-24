import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import { Button, Field, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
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

  const create = useMutation({
    mutationFn: () =>
      api('/lab/orders', {
        method: 'POST',
        body: JSON.stringify({ patientId: patient!.id, testIds: picked, payment: method !== 'NONE' ? { method } : undefined }),
      }),
    onSuccess: () => {
      refreshLab(qc)
      onClose()
    },
  })

  return (
    <Modal title="New lab order" onClose={onClose}>
      <div className="space-y-4">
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
        {create.error && <p className="text-sm text-red-600">{(create.error as Error).message}</p>}
        <Button className="w-full" disabled={!patient || picked.length === 0 || create.isPending} onClick={() => create.mutate()}>
          {method === 'NONE' ? `Create order ${rupees(total)}` : `Collect ${rupees(total)} and order`}
        </Button>
      </div>
    </Modal>
  )
}
