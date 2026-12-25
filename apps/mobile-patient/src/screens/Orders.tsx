import { useState } from 'react'
import { ApiError, longDate, useAction, useData } from '@hms/mobile-core'
import Ionicons from '@expo/vector-icons/Ionicons'
import { View } from 'react-native'
import { Button, Card, Confirm, Field, IconBadge, Muted, Note, Result, Row, Screen, T, Tag, Toggle, usePalette, type Icon } from '../ui'
import { Show, useGo } from '../bits'
import { core, post } from '../core'
import { useMe } from '../session'
import type { MedicineOrder, Rx } from '../types'

const TONE = { REQUESTED: 'info', READY: 'good', DECLINED: 'bad', COLLECTED: 'plain', CANCELLED: 'plain' } as const
const STEPS = [['REQUESTED', 'paper-plane'], ['READY', 'bag-check'], ['COLLECTED', 'checkmark-done']] as const satisfies readonly (readonly [string, Icon])[]
/** How far an order has come: sent, ready, taken home. */
function Progress({ status }: { status: MedicineOrder['status'] }) {
  const p = usePalette(), at = STEPS.findIndex(([s]) => s === status)
  if (at < 0) return null
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="flex-row items-center px-1 py-1">
      {STEPS.map(([s, icon], i) => (
        <View key={s} className={`flex-row items-center ${i ? 'flex-1' : ''}`}>
          {i ? <View className={`mx-1 h-1 flex-1 rounded-full ${i <= at ? 'bg-brand' : 'bg-line'}`} /> : null}
          <View className={`h-9 w-9 items-center justify-center rounded-full ${i <= at ? 'bg-brand' : 'bg-raised'}`}><Ionicons name={icon} size={17} color={i <= at ? p.onBrand : p.muted} /></View>
        </View>
      ))}
    </View>
  )
}
export default function Orders() {
  const { t, err, lang } = useMe(), d = useData<MedicineOrder[]>(core, '/patient/pharmacy-orders', { every: 30_000 }), act = useAction(), nav = useGo(), [drop, setDrop] = useState<MedicineOrder | null>(null)
  const cancel = () => act.run(async () => { await post(`/patient/pharmacy-orders/${drop!.hospital.id}/${drop!.id}/cancel`); setDrop(null); await d.reload() })
  return (
    <Screen onRefresh={d.reload} foot={<Button icon="add" title={t('orderFromRx')} onPress={() => nav.go('records')} />}>
      <Muted>{t('ordersSub')}</Muted>
      <Show d={d} isEmpty={(l) => !l.length} empty={{ icon: 'medkit-outline', title: t('noOrders') }}>{(l) => (
        <>{l.map((o) => (
          <Card key={o.id} className="!gap-3">
            <Row className="!flex-nowrap"><IconBadge icon="medkit" tone={TONE[o.status] === 'plain' ? 'plain' : 'brand'} /><View className="flex-1"><T bold>{longDate(o.createdAt, lang)}</T><Muted>{[o.patient && o.patient.relation !== 'SELF' ? o.patient.name : null, o.hospital.name].filter(Boolean).join(' · ')}</Muted></View></Row>
            <Tag tone={TONE[o.status]} label={t(`m${o.status}`)} />
            <Progress status={o.status} />
            <View className="gap-1.5 rounded-2xl bg-raised p-3">{o.items.map((i, n) => <T key={n} size="small" bold>{[i.name, i.dose].filter(Boolean).join(', ')}</T>)}</View>
            {o.answer ? <Note tone={o.status === 'DECLINED' ? 'warn' : 'info'}>{t('answer', { text: o.answer })}</Note> : null}
            {o.status === 'REQUESTED' || o.status === 'READY' ? <Button small kind="quiet" title={t('cancelOrder')} onPress={() => { act.clear(); setDrop(o) }} /> : null}
          </Card>
        ))}</>
      )}</Show>
      {drop ? <Confirm icon="bag-remove" title={t('cancelOrderAsk')} yes={t('cancelOrder')} no={t('keepIt')} danger busy={!!act.busy} error={act.error ? err(act.error) : null} onYes={() => void cancel()} onNo={() => setDrop(null)} /> : null}
    </Screen>
  )
}

/** Which of the prescribed medicines the pharmacy should keep ready. It is paid for at the counter. */
export function NewOrder({ rx }: { rx: Rx }) {
  const { t, err, lang } = useMe(), nav = useGo(), act = useAction(), [off, setOff] = useState<string[]>([]), [note, setNote] = useState(''), [done, setDone] = useState(false)
  const picked = rx.items.filter((i) => !off.includes(i.id))
  const send = () => act.run(async () => { await post(`/patient/pharmacy-orders/${rx.hospital.id}`, { consultationId: rx.id, itemIds: picked.map((i) => i.id), note: note.trim() || undefined }); setDone(true) })
  if (done) return <Screen><Result icon="bag-check" title={t('orderSent')} text={t('orderSentSub')}><Button title={t('done')} onPress={() => { nav.back(true); nav.go('home', { at: 'orders' }) }} /></Result></Screen>
  const already = act.error instanceof ApiError && act.error.code === 'ALREADY_ORDERED'
  return (
    <Screen foot={<>{act.error ? <Note tone="bad">{already ? t('alreadyOrdered') : err(act.error)}</Note> : null}<Button title={t('askPharmacy')} disabled={!picked.length} loading={!!act.busy} onPress={() => void send()} /></>}>
      <Muted>{`${longDate(rx.date, lang)} · ${rx.hospital.name}`}</Muted>
      <Card>{rx.items.map((i) => <Toggle key={i.id} label={[i.name, i.dose].filter(Boolean).join(', ')} sub={[i.frequency, i.durationDays ? t('days', { n: i.durationDays }) : null].filter(Boolean).join(' · ')} value={!off.includes(i.id)} onChange={(on) => setOff(on ? off.filter((x) => x !== i.id) : [...off, i.id])} />)}</Card>
      <Field label={t('noteToPharmacy')} multiline maxLength={300} value={note} onChangeText={setNote} />
      <Note tone="info" icon="wallet">{t('payAtCounter')}</Note>
    </Screen>
  )
}
