import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import { Button, Field, inputCls } from '../../components/ui'
import { api } from '../../lib/api'
import type { LabSettings } from '../../lib/types'

/** Who may put their name to a report, and how long a critical result may wait. */
export default function Rules() {
  const qc = useQueryClient()
  const { can } = useAuth()
  const ask = useAsk()
  const { data, isLoading, error } = useQuery({ queryKey: ['lab-settings'], queryFn: () => api<LabSettings>('/lab/settings') })
  const [minutes, setMinutes] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: (body: Partial<Pick<LabSettings, 'allowSameVerifier' | 'criticalEscalateMinutes'>>) => api<LabSettings>('/lab/settings', { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: (s) => { qc.setQueryData(['lab-settings'], s); setMinutes(null); void qc.invalidateQueries({ queryKey: ['lab-alerts'] }) },
  })
  if (isLoading) return <p className="py-10 text-center text-sm text-muted">Loading…</p>
  if (error || !data) return <p role="alert" className="text-sm text-red-600">{error?.message ?? 'The laboratory rules could not be loaded.'}</p>
  const n = Number(minutes ?? data.criticalEscalateMinutes)
  const toggle = async () => {
    if (!data.allowSameVerifier && (await ask({ title: 'Let one person enter and verify the same results?', body: 'Nobody else will have looked at them. Every such report will say so.', yes: 'Allow it' })) === null) return
    save.mutate({ allowSameVerifier: !data.allowSameVerifier })
  }
  return (
    <div className="max-w-2xl space-y-5">
      <section className="space-y-2 rounded-2xl p-5 ring-1 ring-line">
        <h2 className="text-sm font-semibold">Who can verify and release reports here</h2>
        {data.verifiers.length ? <ul className="flex flex-wrap gap-2">{data.verifiers.map((v) => <li key={v.id} className="rounded-full bg-surface px-3 py-1 text-sm ring-1 ring-line">{v.name ?? 'Staff'}</li>)}</ul> : <p className="text-sm text-red-700">Nobody. Give someone the Pathologist role in Settings, Team.</p>}
        <p className="text-xs text-muted">These people also hear about critical results that no doctor has acknowledged in time.</p>
      </section>
      <section className="space-y-3 rounded-2xl p-5 ring-1 ring-line">
        <h2 className="text-sm font-semibold">Second person</h2>
        <p className="text-sm">{data.allowSameVerifier ? 'One person may enter and verify the same order. Those reports say so.' : 'Someone other than the person who entered the results must verify the report.'}</p>
        {can('lab:policy')
          ? <Button variant="ghost" disabled={save.isPending} onClick={() => void toggle()}>{data.allowSameVerifier ? 'Require a second person again' : 'Allow one person to do both'}</Button>
          : <p className="text-xs text-muted">Only the owner can change this.</p>}
      </section>
      <section className="space-y-3 rounded-2xl p-5 ring-1 ring-line">
        <h2 className="text-sm font-semibold">Critical results</h2>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56"><Field label="Tell supervisors after (minutes)"><input className={inputCls} inputMode="numeric" disabled={!can('settings:write')} value={minutes ?? String(data.criticalEscalateMinutes)} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ''))} /></Field></div>
          {can('settings:write') && <Button disabled={minutes === null || n < 5 || n > 1440 || save.isPending} onClick={() => save.mutate({ criticalEscalateMinutes: n })}>Save</Button>}
        </div>
        <p className="text-xs text-muted">30 minutes is only where this starts. Set what your hospital has decided (5 to 1440).</p>
      </section>
      {save.error && <p role="alert" className="text-sm text-red-600">{save.error.message}</p>}
    </div>
  )
}
