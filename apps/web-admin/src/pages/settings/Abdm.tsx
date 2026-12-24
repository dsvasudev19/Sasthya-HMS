import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { Button, Field, inputCls } from '../../components/ui'
import { api } from '../../lib/api'

interface Config {
  hfrFacilityId: string | null
  facilityName: string | null
  hipId: string | null
  clientId: string | null
  clientSecretSet: boolean
  sandbox: boolean
  active: boolean
  gatewayAvailable: boolean
}
/** Only what was edited is sent. A secret left alone is not sent at all, so it stays as it is; null forgets it. */
type Changes = Partial<Pick<Config, 'hfrFacilityId' | 'facilityName' | 'hipId' | 'clientId' | 'sandbox' | 'active'>> & { clientSecret?: string | null }

const FIELDS = [
  { k: 'facilityName', label: 'Facility name in the Health Facility Registry', max: 100 },
  { k: 'hfrFacilityId', label: 'Health Facility Registry (HFR) ID', max: 50 },
  { k: 'hipId', label: 'Health Information Provider (HIP) ID', max: 50 },
  { k: 'clientId', label: 'Client ID', max: 100 },
] as const

export default function Abdm() {
  const { can } = useAuth()
  const qc = useQueryClient()
  const { data, isLoading, error } = useQuery({ queryKey: ['abdm-config'], queryFn: () => api<Config>('/abdm/facility-config') })
  const [f, setF] = useState<Changes>({})
  const save = useMutation({
    mutationFn: () => api<Config>('/abdm/facility-config', { method: 'PUT', body: JSON.stringify(f) }),
    onSuccess: (saved) => { qc.setQueryData(['abdm-config'], saved); setF({}) },
  })
  if (isLoading) return <p className="py-6 text-sm text-muted">Loading…</p>
  if (error || !data) return <p className="py-6 text-sm text-red-600">{(error as Error | null)?.message ?? 'The settings could not be loaded.'}</p>
  const v = { ...data, ...f }
  const edit = can('settings:write')
  const changed = Object.keys(f).length > 0
  const secret = f.clientSecret === undefined ? (data.clientSecretSet ? 'Set' : 'Not set') : f.clientSecret === null ? 'Will be removed when you save' : 'Will be replaced when you save'

  return (
    <div className="max-w-2xl space-y-6">
      <section className="rounded-2xl bg-amber-50 p-5 text-sm text-amber-900 ring-1 ring-amber-200">
        <h2 className="text-base font-semibold">{data.active ? 'Answering ABDM gateway requests' : 'Not connected to ABDM'}</h2>
        <p className="mt-1">
          The Ayushman Bharat Digital Mission (ABDM) links health records across hospitals. Connecting needs your hospital's own registration with the National Health Authority.
          {data.gatewayAvailable ? ' Switch it on below once the registration is complete.' : ' This system has no gateway connection, so nothing is sent or received. Saving the details below does not connect you.'}
        </p>
        <p className="mt-2">Today you can record a patient's ABHA number, which is not checked with the registry, and download a visit as a FHIR file. The file has not been validated against the ABDM profiles.</p>
      </section>

      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <h3 className="text-base font-semibold">Registration details</h3>
        <fieldset disabled={!edit || save.isPending} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {FIELDS.map(({ k, label, max }) => <Field key={k} label={label}><input className={inputCls} maxLength={max} value={v[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>)}
          </div>
          <Field label={`Client secret: ${secret}`}>
            <input className={inputCls} type="password" autoComplete="new-password" maxLength={500} placeholder={data.clientSecretSet ? 'Type a new one to replace it' : 'Type the client secret'} value={f.clientSecret ?? ''} onChange={(e) => { const { clientSecret: _, ...rest } = f; setF(e.target.value ? { ...rest, clientSecret: e.target.value } : rest) }} />
          </Field>
          <p className="text-xs text-muted">
            Stored encrypted and never shown again, not even here.
            {edit && data.clientSecretSet && f.clientSecret !== null && <> <button type="button" className="font-semibold text-red-600 hover:underline" onClick={() => setF({ ...f, clientSecret: null })}>Remove it</button></>}
          </p>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.sandbox} onChange={(e) => setF({ ...f, sandbox: e.target.checked })} /> These details are for the NHA test environment (sandbox)</label>
          {data.gatewayAvailable && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Answer requests from the ABDM gateway for this HIP ID</label>}
        </fieldset>
        {save.error && <p className="text-sm text-red-600">{(save.error as Error).message}</p>}
        {edit && (
          <div className="flex gap-3">
            <Button type="submit" disabled={!changed || save.isPending}>{save.isPending ? 'Saving…' : save.isSuccess && !changed ? 'Saved' : 'Save'}</Button>
            {changed && <Button type="button" variant="ghost" onClick={() => setF({})}>Discard</Button>}
          </div>
        )}
      </form>
    </div>
  )
}
