import { useQuery } from '@tanstack/react-query'
import { Droplet, UtensilsCrossed } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { Button, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import Requests from './blood/Requests'
import { AskForBlood } from './blood/shared'
import { DietPanel, Nbm } from './Diet'

// What the optional modules add to the inpatient pages. Without them nothing is asked for and nothing is drawn.

interface NbmRow { admissionId: string; expectedEnd: string | null }
/** Stays with nothing by mouth right now, for the bed board and the page of a stay. */
export function useNbm() {
  const { hasFeature, isReadOnly, branchId } = useAuth()
  const q = useQuery({ queryKey: ['diet', 'nbm', branchId], queryFn: () => api<NbmRow[]>('/diet/nbm'), enabled: hasFeature('diet') || isReadOnly('diet'), // an order in force still counts after the module was switched off
    refetchInterval: 30_000 })
  return (admissionId: string | undefined) => q.data?.find((x) => x.admissionId === admissionId)
}
export const NbmOnBed = ({ row }: { row?: NbmRow }) => (row ? <span className="mt-1 block"><Nbm /></span> : null)

export default function OnStay({ admissionId, patient, open }: { admissionId: string; patient: { id: string; fullName: string }; open: boolean }) {
  const { can, hasFeature, isReadOnly, canStart } = useAuth(), [show, setShow] = useState<'diet' | 'blood' | 'ask' | null>(null), nbm = useNbm()(admissionId)
  const on = (f: string) => hasFeature(f) || isReadOnly(f), diet = on('diet') && can('diet:read'), blood = on('blood_bank') && can('blood:read')
  if (!diet && !blood) return null
  return (
    <div className="flex flex-wrap items-center gap-2">
      {open && nbm && <Nbm until={nbm.expectedEnd} />}
      {diet && <Button size="sm" variant="ghost" onClick={() => setShow('diet')}><UtensilsCrossed size={14} /> Diet</Button>}
      {blood && <Button size="sm" variant="ghost" onClick={() => setShow('blood')}><Droplet size={14} /> Blood</Button>}
      {show === 'diet' && <Modal title={`Diet of ${patient.fullName}`} size="lg" onClose={() => setShow(null)}><DietPanel admissionId={admissionId} /></Modal>}
      {show === 'blood' && <Modal title={`Blood for ${patient.fullName}`} size="xl" onClose={() => setShow(null)}><Requests patientId={patient.id} />{open && can('blood:request') && canStart('blood_bank') && <div className="mt-4 flex justify-end"><Button onClick={() => setShow('ask')}>Ask for blood</Button></div>}</Modal>}
      {show === 'ask' && <AskForBlood patient={patient} onClose={() => setShow('blood')} />}
    </div>
  )
}
