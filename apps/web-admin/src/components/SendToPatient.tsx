import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Send } from 'lucide-react'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { Problem } from './States'
import { Button, toast } from './ui'

/** Sends a paper to the patient's own number. It is not there at all while no message service is connected. */
export default function SendToPatient({ path, what, className }: { path: string; /** "bill", "prescription", "report" */ what: string; className?: string }) {
  const { me, hasFeature } = useAuth(), qc = useQueryClient()
  const send = useMutation({ mutationFn: () => api<{ channel: 'SMS' | 'WHATSAPP'; to: string }>(path, { method: 'POST' }), onSuccess: (r) => { toast(`The ${what} is on its way to ${r.to} by ${r.channel === 'WHATSAPP' ? 'WhatsApp' : 'SMS'}`); void qc.invalidateQueries({ queryKey: ['messages'] }) } })
  if (!me?.services?.messages || !hasFeature('messaging')) return null
  return <><Button variant="ghost" className={className} disabled={send.isPending} onClick={() => send.mutate()}><Send size={16} /> {send.isPending ? 'Sending…' : 'Send to patient'}</Button>{send.error && <div className="col-span-full w-full"><Problem error={send.error} /></div>}</>
}
