import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../lib/api'
import { fmtDate, fmtTime } from '../lib/format'
import Select from './Select'
import { Load, Problem } from './States'
import { Button, Field, inputCls, Modal, toast } from './ui'

interface State { connected: boolean; agreed: boolean; otherNumber: boolean; history: { id: string; given: boolean; how: string; note: string | null; at: string; by: string | null; number: string }[] }
const HOW = [{ value: 'COUNTER', label: 'Told us at the counter' }, { value: 'PHONE', label: 'Told us on the phone' }, { value: 'FORM', label: 'Signed a form' }]
const HOW_TEXT: Record<string, string> = { ...Object.fromEntries(HOW.map((h) => [h.value, h.label.toLowerCase()])), REPLY: 'answered STOP on WhatsApp' }

/** WhatsApp messages need the patient's agreement. Who wrote it down, when and how stays on record. */
export default function WhatsappAgreement({ patientId }: { patientId: string }) {
  const qc = useQueryClient(), key = ['patient-whatsapp', patientId], [open, setOpen] = useState(false), [how, setHow] = useState('COUNTER'), [note, setNote] = useState('')
  const q = useQuery({ queryKey: key, queryFn: () => api<State>(`/patients/${patientId}/whatsapp`) }), agreed = !!q.data?.agreed
  const save = useMutation({ mutationFn: () => api(`/patients/${patientId}/whatsapp`, { method: 'PUT', body: JSON.stringify({ agreed: !agreed, how, note: note.trim() || undefined }) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: key }); toast(agreed ? 'No more WhatsApp messages' : 'Agreement saved'); setOpen(false); setNote('') } })
  // Where WhatsApp is not connected and nothing was ever said, there is nothing to show.
  if (!q.data || (!q.data.connected && q.data.history.length === 0)) return null
  return (
    <div className="flex items-center gap-2">
      <span>WhatsApp: {agreed ? 'agreed' : q.data.otherNumber ? 'agreed with an old number' : 'not agreed'}</span>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{agreed ? 'See or stop' : 'Record agreement'}</Button>
      {open && (
        <Modal title="WhatsApp messages" onClose={() => setOpen(false)} dirty={!!note.trim()}>
          <div className="space-y-4 text-sm">
            <p>{agreed ? 'This patient agreed to get messages from the hospital on WhatsApp.' : 'Ask the patient first: may the hospital send appointment reminders, bills and reports to this number on WhatsApp? Without a yes, they get an SMS.'}</p>
            {!q.data.connected && <p className="text-muted">WhatsApp is not connected here yet, so everything goes by SMS for now.</p>}
            <Field label={agreed ? 'How they said stop' : 'How they agreed'} required><Select value={how} onChange={setHow} ariaLabel="How the patient said it" options={HOW} /></Field>
            <Field label="Note (optional)"><input className={inputCls} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <Problem error={save.error} />
            <Button className="w-full" variant={agreed ? 'danger' : 'primary'} disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : agreed ? 'Stop WhatsApp messages' : 'The patient agreed'}</Button>
            <Load q={q} what="The history">{(d) => d.history.length ? <ul className="divide-y divide-line border-t border-line pt-2">{d.history.map((h) => <li key={h.id} className="py-2"><b className="font-semibold">{h.given ? 'Agreed' : 'Stopped'}</b> {fmtDate(h.at)}, {fmtTime(h.at)} for {h.number}<span className="block text-xs text-muted">{HOW_TEXT[h.how]}{h.by ? `, written down by ${h.by}` : ''}{h.note ? `. ${h.note}` : ''}</span></li>)}</ul> : null}</Load>
          </div>
        </Modal>
      )}
    </div>
  )
}
