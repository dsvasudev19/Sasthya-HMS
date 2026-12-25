import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import { Load, Problem } from '../../components/States'
import { Button, Field, inputCls, toast } from '../../components/ui'
import { api } from '../../lib/api'
import type { LabSettings } from '../../lib/types'

/** Who may put their name to a report, and how long a critical result may wait. */
export default function Rules() {
  const q = useQuery({ queryKey: ['lab-settings'], queryFn: () => api<LabSettings>('/lab/settings') })
  return <Load q={q} what="The laboratory rules">{(data) => <Form data={data} />}</Load>
}

function Form({ data }: { data: LabSettings }) {
  const qc = useQueryClient(), ask = useAsk()
  const { can } = useAuth()
  const [minutes, setMinutes] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: (body: Partial<Pick<LabSettings, 'allowSameVerifier' | 'criticalEscalateMinutes' | 'qcBlocksRelease' | 'qcValidHours' | 'qcRunMinutes'>>) => api<LabSettings>('/lab/settings', { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: (s) => { qc.setQueryData(['lab-settings'], s); setMinutes(null); toast('Rules saved'); void qc.invalidateQueries({ queryKey: ['lab-alerts'] }) },
  })
  const n = Number(minutes ?? data.criticalEscalateMinutes), bad = minutes !== null && (n < 5 || n > 1440)
  const toggle = async () => {
    if (!data.allowSameVerifier && (await ask({ title: 'Let one person enter and check the same results?', body: 'Nobody else will have looked at them. Every such report will say so.', yes: 'Allow it' })) === null) return
    save.mutate({ allowSameVerifier: !data.allowSameVerifier })
  }
  const part = 'grid gap-x-8 gap-y-2 py-5 md:grid-cols-[14rem_minmax(0,1fr)]'
  return (
    <div className="max-w-4xl divide-y divide-line">
      <section className={part}>
        <h2 className="text-sm font-semibold">Who can check and release reports here</h2>
        <div className="space-y-2">{data.verifiers.length ? <ul className="flex flex-wrap gap-2">{data.verifiers.map((v) => <li key={v.id} className="rounded-lg bg-surface px-3 py-1 text-sm ring-1 ring-line">{v.name ?? 'Staff'}</li>)}</ul> : <p className="text-sm font-medium text-red-700">Nobody. Give someone the Pathologist role in Settings, Team.</p>}<p className="text-sm text-muted">They also hear about critical results that no doctor has acknowledged in time.</p></div>
      </section>
      <section className={part}>
        <h2 className="text-sm font-semibold">Second person</h2>
        <div className="space-y-2.5"><p className="text-sm">{data.allowSameVerifier ? 'One person may enter and check the same order. Those reports say so.' : 'Someone other than the person who entered the results must check the report.'}</p>
          {can('lab:policy') ? <Button variant="ghost" size="sm" disabled={save.isPending} onClick={() => void toggle()}>{data.allowSameVerifier ? 'Ask for a second person again' : 'Allow one person to do both'}</Button> : <p className="text-sm text-muted">Only the owner can change this.</p>}</div>
      </section>
      <section className={part}>
        <h2 className="text-sm font-semibold">Critical results</h2>
        <form className="space-y-2.5" onSubmit={(e) => { e.preventDefault(); if (minutes !== null && !bad) save.mutate({ criticalEscalateMinutes: n }) }}>
          <div className="flex flex-wrap items-end gap-3"><div className="w-64"><Field label="Tell supervisors after (minutes)"><input className={inputCls} inputMode="numeric" disabled={!can('settings:write')} aria-invalid={bad} value={minutes ?? String(data.criticalEscalateMinutes)} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ''))} /></Field></div>{can('settings:write') && <Button type="submit" variant="ghost" disabled={minutes === null || bad || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}</div>
          <p className={bad ? 'text-sm text-red-600' : 'text-sm text-muted'}>{bad ? 'Between 5 and 1440 minutes.' : 'Set what your hospital has decided. 30 is only where this starts.'}</p>
        </form>
      </section>
      <Controls data={data} save={(b) => save.mutate(b)} busy={save.isPending} part={part} />
      {save.error && <div className="pt-4"><Problem error={save.error} /></div>}
    </div>
  )
}

/** When a report waits for its controls. */
function Controls({ data, save, busy, part }: { data: LabSettings; save: (b: Partial<Pick<LabSettings, 'qcBlocksRelease' | 'qcValidHours' | 'qcRunMinutes'>>) => void; busy: boolean; part: string }) {
  const { can } = useAuth(), ask = useAsk(), may = can('settings:write')
  const [hours, setHours] = useState<string | null>(null), [run, setRun] = useState<string | null>(null), h = Number(hours ?? data.qcValidHours), r = Number(run ?? data.qcRunMinutes), bad = h < 1 || h > 168 || r < 1 || r > 720
  const toggle = async () => {
    if (!data.qcBlocksRelease && (await ask({ title: 'Hold reports back without a passed control?', body: 'A report with a test whose control failed or was not measured cannot be released, in an emergency either, until a control passes or this is switched off. Tests without any control material are not affected.', yes: 'Hold them back' })) === null) return
    save({ qcBlocksRelease: !data.qcBlocksRelease })
  }
  return (
    <section className={part}>
      <h2 className="text-sm font-semibold">Quality control</h2>
      <div className="space-y-2.5">
        <p className="text-sm">{data.qcBlocksRelease ? 'A report cannot be released while the control of one of its tests has failed or is missing.' : 'A failed or missing control is shown beside the results. The report can still be released.'}</p>
        {may && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void toggle()}>{data.qcBlocksRelease ? 'Only warn' : 'Hold the report back instead'}</Button>}
        <form className="space-y-2.5" onSubmit={(e) => { e.preventDefault(); if (!bad) { save({ qcValidHours: h, qcRunMinutes: r }); setHours(null); setRun(null) } }}>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-56"><Field label="A passed control stands for (hours)"><input className={inputCls} inputMode="numeric" disabled={!may} aria-invalid={h < 1 || h > 168} value={hours ?? String(data.qcValidHours)} onChange={(e) => setHours(e.target.value.replace(/\D/g, ''))} /></Field></div>
            <div className="w-56"><Field label="Controls of one run are within (minutes)"><input className={inputCls} inputMode="numeric" disabled={!may} aria-invalid={r < 1 || r > 720} value={run ?? String(data.qcRunMinutes)} onChange={(e) => setRun(e.target.value.replace(/\D/g, ''))} /></Field></div>
            {may && <Button type="submit" variant="ghost" disabled={(hours === null && run === null) || bad || busy}>{busy ? 'Saving…' : 'Save'}</Button>}
          </div>
          <p className={bad ? 'text-sm text-red-600' : 'text-sm text-muted'}>{bad ? 'Up to 168 hours and up to 720 minutes.' : '24 hours and 60 minutes are only where this starts. Set what your laboratory has decided.'}</p>
        </form>
      </div>
    </section>
  )
}
