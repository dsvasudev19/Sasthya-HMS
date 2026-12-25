import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Hold, MoneyNotice } from '../../components/Money'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import { Load } from '../../components/States'
import TestPicker from '../../components/TestPicker'
import { Button, Field, Modal, toast } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { refreshLab } from '../../lib/lab'
import { useMoney } from '../../lib/money'
import type { LabOrder, LabTest, PatientRow } from '../../lib/types'

/** A walk-in or desk order. A doctor's own order is placed inside the visit. */
export default function NewOrderModal({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const qc = useQueryClient()
  const [patient, setPatient] = useState<PatientRow | null>(null)
  const [picked, setPicked] = useState<LabTest[]>([])
  const [method, setMethod] = useState<'CASH' | 'UPI' | 'CARD' | 'NONE'>('CASH')
  const tests = useQuery({ queryKey: ['lab-tests'], queryFn: () => api<LabTest[]>('/lab/tests') })
  const total = picked.reduce((s, t) => s + t.pricePaise, 0)
  const create = useMoney<LabOrder>({
    scope: 'lab-order-new', label: `Lab order for ${patient?.fullName ?? 'a patient'}`, path: '/lab/orders',
    body: () => ({ patientId: patient!.id, testIds: picked.map((t) => t.id), payment: method !== 'NONE' ? { method } : undefined }),
    onSuccess: (o) => { refreshLab(qc); toast(`${o.orderNo} ordered for ${patient?.fullName ?? 'the patient'}`); onClose(); onMade(o.id) },
  })
  return (
    <Modal title="New lab order" onClose={onClose}>
      <Hold m={create} className="space-y-4">
        <Field label="Patient"><PatientSearch value={patient} onChange={setPatient} autoFocus /></Field>
        <div className="space-y-1.5"><p className="text-sm font-medium">Tests</p><Load q={tests} what="The test list">{(list) => list.length ? <TestPicker tests={list} picked={picked} onChange={setPicked} /> : <p className="text-sm text-muted">No tests are listed yet. Add them under Tests and prices.</p>}</Load></div>
        <Field label="Payment"><Select value={method} onChange={setMethod} options={[{ value: 'CASH', label: 'Cash' }, { value: 'UPI', label: 'UPI' }, { value: 'CARD', label: 'Card' }, { value: 'NONE', label: 'Bill only, pay later' }]} /></Field>
        <Button className="w-full" disabled={!patient || picked.length === 0 || create.isPending || create.unsure} onClick={() => create.send()}>{create.isPending ? 'Saving…' : method === 'NONE' ? `Create order, ${rupees(total)}` : `Take ${rupees(total)} and order`}</Button>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={create} /></div>
    </Modal>
  )
}
