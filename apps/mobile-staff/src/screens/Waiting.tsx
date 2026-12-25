import { useState } from 'react'
import { stamp, useAction, useOnline, useWaiting, VISIT_VITALS, WARD_VITALS, type Entry } from '@hms/mobile-core'
import { Button, Card, Confirm, Empty, Muted, Note, Row, Screen, T, Tag } from '@hms/ui-native'
import { plural, readingsText } from '../bits'
import { core } from '../core'
import type { Readings } from '../types'

const what = (e: Entry) => (e.kind === 'visit-vitals' ? readingsText(VISIT_VITALS, e.body as Readings) : e.body['vitals'] ? readingsText(WARD_VITALS, e.body['vitals'] as Readings) : e.kind === 'ward-note' ? String(e.body['text'] ?? '') : null)

/** Everything this person saved that the hospital does not have yet. Nothing leaves this list by itself except by arriving. */
export default function Waiting() {
  const { entries, others } = useWaiting(core), online = useOnline(core), act = useAction(), [drop, setDrop] = useState<Entry | null>(null)
  const again = (e: Entry, more?: Record<string, unknown>) => act.run(async () => { await core.outbox.retry(e.id, more); await core.flush() }, e.id)
  return (
    <Screen onRefresh={async () => { await core.ping(); await core.flush() }}>
      <Muted>These are safe on this phone, locked with its own key. They go by themselves when there is a connection, with the time you made them. Entries older than 24 hours are no longer accepted.</Muted>
      {entries.some((e) => e.state === 'waiting') ? <Button title={online ? 'Send now' : 'No connection. Try now'} icon="cloud-upload" loading={act.busy === 'all'} onPress={() => void act.run(async () => { await core.ping(); await core.flush() }, 'all')} /> : null}
      {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
      {entries.map((e) => {
        const newer = e.error?.code === 'NEWER_READINGS' ? (e.error.body as { saved?: Readings; savedAt?: string }) : null, text = what(e)
        return (
          <Card key={e.id} tone={e.state === 'refused' ? 'bad' : undefined}>
            <Row between><T bold>{e.title}</T><Tag tone={e.state === 'refused' ? 'bad' : 'warn'} label={e.state === 'refused' ? 'Not accepted' : 'Waiting'} /></Row>
            <Muted>{`${e.who} · ${stamp(e.at, core.client.now())}`}</Muted>
            {text ? <T size="small">{newer ? `Yours: ${text}` : text}</T> : null}
            {newer?.saved ? <T size="small" bold>{`Saved since${newer.savedAt ? `, at ${stamp(newer.savedAt, core.client.now())}` : ''}: ${readingsText(VISIT_VITALS, newer.saved)}`}</T> : null}
            {e.state === 'refused' && e.error ? <T size="small" color="red">{newer ? 'Someone took newer vitals while your phone was offline. Which should stand?' : e.error.message}</T> : null}
            {e.state === 'refused' ? (newer ? <Row><Button small kind="ghost" title="Keep the newer ones" onPress={() => void core.outbox.discard(e.id)} /><Button small title="Use mine" loading={act.busy === e.id} onPress={() => void again(e, { replaceNewer: true })} /></Row> : <Row>{e.error?.code === 'TOO_LATE' || e.error?.code === 'TOO_OLD' ? null : <Button small kind="ghost" title="Try again" loading={act.busy === e.id} onPress={() => void again(e)} />}<Button small kind="quiet" title="Remove" onPress={() => setDrop(e)} /></Row>) : null}
          </Card>
        )
      })}
      {!entries.length ? <Empty icon="cloud-done-outline" title="Everything has been sent" /> : null}
      {others ? <Note tone="info">{`${plural(others, 'entry', 'entries')} on this phone ${others === 1 ? 'belongs' : 'belong'} to someone else. ${others === 1 ? 'It goes' : 'They go'} when that person signs in here again.`}</Note> : null}
      {drop ? <Confirm title="Remove this entry?" yes="Remove it" no="Keep it" danger onYes={() => { void core.outbox.discard(drop.id); setDrop(null) }} onNo={() => setDrop(null)}>{`${drop.title} for ${drop.who} is only on this phone. Once removed it cannot be brought back. Write it in the record another way if it matters.`}</Confirm> : null}
    </Screen>
  )
}
