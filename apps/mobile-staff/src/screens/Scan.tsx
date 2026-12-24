import { useState } from 'react'
import { Vibration, View } from 'react-native'
import { useAction, useData } from '@hms/mobile-core'
import { Button, Card, Chips, LinkRow, Muted, Note, Row, Screen, T } from '@hms/ui-native'
import { dr, seeing, useGo } from '../bits'
import { core, post } from '../core'
import { useMe } from '../session'
import type { Doctor, ScanResult } from '../types'
import Reader from './Reader'

const TONE = { success: 'good', info: 'info', warning: 'warn', error: 'bad' } as const
/**
 * Point at anything the hospital prints, a token slip, a wristband, a health card, and the obvious thing happens. The phone buzzes once when it
 * worked and twice when it needs a look.
 */
export default function Scan() {
  const nav = useGo(), { can } = useMe(), act = useAction(), [r, setR] = useState<(ScanResult & { code: string }) | null>(null), [on, setOn] = useState(true)
  const doctors = useData<Doctor[]>(core, r?.outcome === 'NEEDS_BOOKING' && can('appointments:write') ? '/doctors' : null), [doctor, setDoctor] = useState<string>('any')
  const run = (code: string, extra: object = {}) => act.run(async () => {
    setR(null)
    const x = await post<ScanResult>('/scan', { code, ...extra })
    setR({ ...x, code }); setDoctor('any')
    Vibration.vibrate(x.tone === 'success' ? 40 : [0, 60, 40, 60])
  })
  return (
    <Screen>
      {on ? <Reader keep hint="Token slip, wristband, health card, bill, prescription or sample label" onCode={(c) => void run(c)} onClose={() => setOn(false)} /> : <Button title="Start scanning" icon="qr-code" onPress={() => setOn(true)} />}
      {act.busy ? <Muted>Looking it up</Muted> : null}
      {act.error ? <Note tone="bad">{act.error.unreachable ? 'No answer from the server. Scan again: if it went through, you will be told so.' : act.error.message}</Note> : null}
      {r ? (
        <Card tone={TONE[r.tone]}>
          <T size="head" bold role="alert">{r.title}</T>
          <T>{r.message}</T>
          {r.facts?.length ? <Row style={{ gap: 18 }}>{r.facts.map((f) => <View key={f.label}><T size="tiny" color="muted">{f.label}</T><T bold>{f.value}</T></View>)}</Row> : null}
          {r.outcome === 'CHOOSE' ? r.choices?.map((c) => <LinkRow key={c.id} title={c.label} sub={c.sub} onPress={() => void run(r.code, { appointmentId: c.id })} />) : null}
          {r.outcome === 'NEEDS_BOOKING' && r.patient ? (
            <>
              {doctors.data?.length ? <Chips label="To see" value={doctor} onChange={setDoctor} options={[{ value: 'any', label: 'Any doctor' }, ...seeing(doctors.data).map((d) => ({ value: d.id, label: dr(d.name) ?? 'Doctor' }))]} /> : null}
              <Button title="Check in as a walk-in" loading={!!act.busy} onPress={() => void run(r.code, { patientId: r.patient!.id, action: 'walkin', ...(doctor !== 'any' ? { doctorId: doctor } : {}) })} />
            </>
          ) : null}
          {r.patient ? <Button small kind="ghost" title="Open the patient's record" onPress={() => nav.open({ at: 'patient', id: r.patient!.id })} /> : null}
        </Card>
      ) : null}
    </Screen>
  )
}
