import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { fmtDate, RELATION } from '../lib/format'
import { useAsk } from './Ask'
import { Load } from './States'

interface Person { name: string | null; phone: string | null; since: string }
interface Access { own: Person[]; family: (Person & { id: string; relation: string; via: 'PHONE' | 'HOSPITAL' | 'REGISTERED'; confirmedByName: string | null })[] }

/** Who can open this patient's records in the patient app, and why. A family member's access can be ended here, for instance when a child has grown up. */
export default function AppAccess({ patientId, name }: { patientId: string; name: string }) {
  const qc = useQueryClient(), ask = useAsk()
  const q = useQuery({ queryKey: ['app-access', patientId], queryFn: () => api<Access>(`/patients/${patientId}/app-access`) })
  const end = (f: Access['family'][number]) => ask({
    title: `End ${f.name ?? 'this person'}'s access?`, body: `They will no longer see ${name}'s records in the app or book for them.`, yes: 'End access', danger: true, input: { label: 'Why?', placeholder: 'The patient asked for it' },
    run: async (reason) => { await api(`/patients/${patientId}/app-access/${f.id}`, { method: 'DELETE', body: JSON.stringify({ reason }) }); await qc.invalidateQueries({ queryKey: ['app-access', patientId] }) },
  })
  return (
    <section className="rounded-2xl p-4 text-sm ring-1 ring-line">
      <h2 className="mb-2 font-semibold">Patient app</h2>
      <Load q={q} what="App access">{(a) => a.own.length + a.family.length === 0 ? <p className="text-muted">Nobody opens this record in the app yet. The patient signs in there with the mobile number on the record.</p> : (
        <ul className="space-y-2">
          {a.own.map((o, i) => <li key={i}><b>{o.name ?? 'The patient'}</b>{o.phone ? `, ${o.phone}` : ''} <span className="text-muted">signs in as the patient since {fmtDate(o.since)}</span></li>)}
          {a.family.map((f) => <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1"><span><b>{f.name ?? 'Unknown'}</b>{f.phone ? `, ${f.phone}` : ''} <span className="text-muted">added this patient as their {RELATION[f.relation] ?? 'relative'} on {fmtDate(f.since)}, {f.via === 'HOSPITAL' ? `confirmed by ${f.confirmedByName ?? 'the hospital'}` : f.via === 'PHONE' ? 'same mobile number' : 'registered by them'}</span></span><button type="button" onClick={() => void end(f)} className="rounded text-sm font-semibold text-red-700 outline-none hover:underline focus-visible:ring-4 focus-visible:ring-red-100">End access</button></li>)}
        </ul>
      )}</Load>
    </section>
  )
}
