import { AuthCard, Problem } from '@hms/ui-web'
import { useMutation, useQuery } from '@tanstack/react-query'
import { FileText } from 'lucide-react'
import { useParams } from 'react-router-dom'
import { LoadError, Loading } from '../components/States'
import { Button } from '../components/ui'
import { api, ApiError, downloadFile } from '../lib/api'
import { fmtDate } from '../lib/format'

/** The page a patient reaches from the link to a bill, a prescription or a report. No sign-in, and nothing of the paper is shown before they ask for it. */
export default function OpenPaper() {
  const { tenantId, token } = useParams(), path = `/public/papers/${tenantId}/${token}`
  const q = useQuery({ queryKey: ['public-paper', tenantId, token], queryFn: () => api<{ hospital: string; paper: string; expiresAt: string }>(path), retry: false })
  const open = useMutation({ mutationFn: () => downloadFile(path, `${q.data!.paper}.pdf`, false, { method: 'POST' }) })
  const gone = [q.error, open.error].find((e) => e instanceof ApiError && [400, 404, 410].includes(e.status)) as ApiError | undefined
  if (gone) return <AuthCard title={gone.status === 410 ? 'This link has expired' : 'This link does not work'} sub={gone.status === 410 ? 'Ask the hospital to send it again.' : 'It may have been cut short when it was copied, or the paper was withdrawn. Open it again from the message, or ask the hospital.'}><span /></AuthCard>
  if (!q.data) return <AuthCard title="Your paper">{q.error ? <LoadError error={q.error} what="This page" retry={() => void q.refetch()} /> : <Loading />}</AuthCard>
  const d = q.data
  return (
    <AuthCard title={`Your ${d.paper}`} sub={`From ${d.hospital}`}>
      <Button className="w-full" disabled={open.isPending} onClick={() => open.mutate()}><FileText size={16} /> {open.isPending ? 'Preparing…' : `Open the ${d.paper}`}</Button>
      {open.isSuccess && <p role="status" className="text-sm text-brand-800">The PDF is in your downloads.</p>}
      <Problem error={open.error} />
      <p className="text-sm text-muted">It is private to you, so do not pass this link on. It works until {fmtDate(d.expiresAt)}. If this is not for you, close the page and tell the hospital.</p>
    </AuthCard>
  )
}
