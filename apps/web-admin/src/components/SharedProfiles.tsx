import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { QrCode, UserCheck, UserPlus } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { birthText, isoBirth, lower, type Profile } from '../lib/abdm'
import { api, ApiError } from '../lib/api'
import { fmtTime } from '../lib/format'
import type { PatientRow } from '../lib/types'
import { Differs, differencesOf, ShareChoice } from './AbhaSteps'
import { useAsk } from './Ask'
import NewPatientModal, { describe } from './NewPatientModal'
import { emptyPatient } from './PatientFields'
import { Problem } from './States'
import { Avatar, Button, Modal } from './ui'

interface Share { id: string; tokenNo: number; counter: string | null; at: string; profile: Profile & { phone: string | null; addressLine: string | null }; matches: (PatientRow & { differences: string[] })[] }

/** People waiting who scanned the hospital's ABDM code and sent their details. Hidden when there are none, which is always so while ABDM is off. */
export default function SharedProfiles() {
  const { can } = useAuth()
  const qc = useQueryClient()
  const ask = useAsk()
  const may = can('abdm:abha')
  const { data = [] } = useQuery({ queryKey: ['abdm-shares'], enabled: may, retry: false, queryFn: () => api<Share[]>('/abdm/shares').catch((e) => { if (e instanceof ApiError && e.status === 409) return [] as Share[]; throw e }), refetchInterval: (q) => (q.state.status === 'error' ? false : 15_000) })
  const [open, setOpen] = useState<Share | null>(null)
  const dismiss = useMutation({ mutationFn: (id: string) => api(`/abdm/shares/${id}/dismiss`, { method: 'POST' }), onSettled: () => qc.invalidateQueries({ queryKey: ['abdm-shares'] }) })
  if (!may || data.length === 0) return null
  return (
    <section aria-label="Details shared from a phone" className="mb-6 rounded-2xl bg-brand-50 p-4 ring-1 ring-inset ring-brand-200">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-brand-800"><QrCode size={16} />{data.length === 1 ? 'One person has' : `${data.length} people have`} shared their details from their phone</h2>
      <ul className="mt-3 space-y-2">
        {data.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-white p-3 text-sm ring-1 ring-line">
            <span className="grid size-10 place-items-center rounded-full bg-brand-700 text-sm font-bold text-white" title="Token number">{s.tokenNo}</span>
            <span className="min-w-0 flex-1"><b className="block truncate">{s.profile.name}</b><span className="text-xs text-muted">{[s.profile.gender && lower(s.profile.gender), s.profile.birth.year && `born ${birthText(s.profile.birth)}`, s.counter && `counter ${s.counter}`, fmtTime(s.at)].filter(Boolean).join(' · ')}</span></span>
            <Button variant="ghost" className="!px-3 !py-2 text-xs" disabled={dismiss.isPending} onClick={() => void ask({ title: `Remove ${s.profile.name} from the list?`, body: 'What they shared is erased. They can scan the code again.', yes: 'Remove', danger: true }).then((v) => { if (v !== null) dismiss.mutate(s.id) })}>Remove</Button>
            <Button className="!px-3 !py-2 text-xs" onClick={() => setOpen(s)}>Open</Button>
          </li>
        ))}
      </ul>
      <Problem error={dismiss.error} />
      {open && <Take share={open} onClose={() => setOpen(null)} />}
    </section>
  )
}

function Take({ share: s, onClose }: { share: Share; onClose: () => void }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const p = s.profile
  const [agreed, setAgreed] = useState(false)
  const [adding, setAdding] = useState(false)
  const [reason, setReason] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const link = useMutation({
    mutationFn: (patientId: string) => { setPicked(patientId); return api(`/abdm/shares/${s.id}/link`, { method: 'POST', body: JSON.stringify({ patientId, agreedToShare: agreed, reason: reason.trim() || undefined }) }).then(() => patientId) },
    onSuccess: (id) => { void qc.invalidateQueries({ queryKey: ['abdm-shares'] }); void qc.invalidateQueries({ queryKey: ['patient', id] }); nav(`/patients/${id}`); onClose() },
  })
  const differ = differencesOf(link.error)
  if (adding) return <NewPatientModal onClose={() => setAdding(false)} onCreated={(x) => link.mutate(x.id)} initial={{ ...emptyPatient, fullName: p.name, phone: p.phone ?? '', gender: p.gender ?? '', ...(isoBirth(p.birth) ? { dateOfBirth: isoBirth(p.birth) } : p.birth.year ? { know: 'year' as const, birthYear: String(p.birth.year) } : {}) }} />
  return (
    <Modal title={`Token ${s.tokenNo}: ${p.name}`} onClose={onClose} size="lg">
      <div className="space-y-4 text-sm">
        <p className="text-muted">{[p.gender && lower(p.gender), `born ${birthText(p.birth)}`, p.phone, p.address, [p.addressLine, p.district, p.state, p.pincode].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</p>
        <ShareChoice on={agreed} set={setAgreed} live />
        {s.matches.length > 0 && <h3 className="font-semibold">Already registered here?</h3>}
        <ul className="space-y-2">
          {s.matches.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-3 rounded-xl p-3 ring-1 ring-line"><Avatar name={m.fullName} className="size-9 text-xs" />
              <span className="min-w-0 flex-1"><b className="block truncate">{m.fullName}</b><span className="text-xs text-muted">{describe(m)}</span>{m.differences.length > 0 && <span className="block text-xs text-amber-800">Differs: {m.differences.map((d) => d.split(':')[0]!.toLowerCase()).join(', ')}</span>}</span>
              <Button variant={m.differences.length ? 'ghost' : 'primary'} className="!px-3 !py-2 text-xs" disabled={link.isPending || (!!differ && picked === m.id && reason.trim().length < 5)} onClick={() => link.mutate(m.id)}><UserCheck size={14} /> This is them</Button>
            </li>
          ))}
        </ul>
        {differ ? <Differs list={differ} reason={reason} setReason={setReason} /> : <Problem error={link.error} />}
        <div className="flex justify-end border-t border-line pt-4"><Button variant={s.matches.length ? 'ghost' : 'primary'} disabled={link.isPending} onClick={() => setAdding(true)}><UserPlus size={16} /> Register as a new patient</Button></div>
      </div>
    </Modal>
  )
}
