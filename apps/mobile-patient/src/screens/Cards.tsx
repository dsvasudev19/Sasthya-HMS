import { useState } from 'react'
import { View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import { longDate, useAction, useData } from '@hms/mobile-core'
import Ionicons from '@expo/vector-icons/Ionicons'
import { Button, Card, Chip, Figure, Gradient, Heading, IconBadge, Muted, Note, Row, Screen, T } from '../ui'
import { rupees, Show, useGo } from '../bits'
import { api, core, post } from '../core'
import { useMe } from '../session'
import type { Bill, CardPlan, CardShop, PatientCard } from '../types'

/** Works without a connection: the desk needs the number in the code, and checks the plan itself. */
export default function Cards() {
  const { t, err, lang } = useMe(), d = useData<PatientCard[]>(core, '/patient/cards'), shops = useData<CardShop[]>(core, '/patient/card-plans', { save: false }), nav = useGo(), act = useAction()
  const bill = (hospital: string, id: string) => void act.run(async () => nav.open({ at: 'bill', bill: await api<Bill>(`/patient/invoices/${hospital}/${id}`) }))
  return (
    <Screen onRefresh={async () => { await Promise.all([d.reload(), shops.reload()]) }}>
      {act.error ? <Note tone="bad">{err(act.error)}</Note> : null}
      <Show d={d} isEmpty={(l) => !l.length} empty={{ icon: 'card-outline', title: t('noCards'), text: t(shops.data?.some((s) => s.plans.length) ? 'noCardsBuy' : 'noCardsSub') }}>{(l) => (
        <>{l.map((c) => { const v = c.coverage, on = !!v?.subscriptionId; return (
          <Card key={c.cardNo} className="!gap-0 overflow-hidden !p-0">
            <Gradient>
              <View className="gap-4 p-5">
                <View className="flex-row items-start justify-between gap-3"><View className="flex-1"><T size="small" color="faint">{c.hospital.name}</T><T size="head" bold color="white">{c.planName}</T></View><Ionicons name={c.type === 'FAMILY' ? 'people' : 'person'} size={28} color="#ffffff" /></View>
                {/* Dark squares on white whatever the phone's theme: some readers cannot see the reverse. */}
                <View accessible accessibilityRole="image" accessibilityLabel={t('qrLabel', { no: c.cardNo })} className="self-center rounded-3xl bg-white p-6"><QRCode value={c.cardNo} size={180} color="#000000" backgroundColor="#ffffff" /></View>
                <T center bold size="head" color="white" className="tracking-[3px]">{c.cardNo}</T>
              </View>
            </Gradient>
            <View className="gap-3 p-4">
              {c.status !== 'ACTIVE' ? <Note tone="bad">{t('cardBlocked')}</Note> : c.payBillId ? <><Note tone="warn">{t('cardUnpaid')}</Note><Button icon="lock-closed" title={t('payToStart')} loading={!!act.busy} onPress={() => bill(c.hospital.id, c.payBillId!)} /></> : <Note tone={on && v?.endsAt ? 'good' : 'warn'}>{on && v?.endsAt ? t('validTill', { date: longDate(v.endsAt, lang) }) : t('expired')}</Note>}
              {on && v ? <View className="flex-row gap-2.5 rounded-2xl bg-raised p-1.5"><Figure value={`${v.remaining.inPerson}/${v.limits.inPerson}`} label={t('leftInPerson')} /><Figure value={`${v.remaining.tele}/${v.limits.tele}`} label={t('leftVideo')} /></View> : null}
              {c.type === 'FAMILY' ? <Muted>{t('members', { names: c.members.join(', ') })}</Muted> : null}
              <Muted>{t('showQr')}</Muted>
            </View>
          </Card>
        ) })}</>
      )}</Show>
      {shops.data?.map((s) => s.plans.length && !s.people[0]?.hasCard ? (
        <View key={s.hospital.id} className="gap-3">
          <Heading>{t('buyAt', { hospital: s.hospital.name })}</Heading>
          {s.plans.map((p) => (
            <Card key={p.id} onPress={() => nav.open({ at: 'cardPlan', shop: s, plan: p })} label={`${p.name}, ${rupees(p.planPricePaise + p.issueFeePaise)}`}>
              <View className="flex-row items-center gap-3">
                <IconBadge icon={p.type === 'FAMILY' ? 'people' : 'person'} />
                <View className="flex-1"><T bold>{p.name}</T><Muted>{t('forMonths', { n: p.durationMonths })}</Muted></View>
                <T size="head" bold color="brandText">{rupees(p.planPricePaise + p.issueFeePaise)}</T>
              </View>
              <Muted>{t('freeVisits', { inPerson: p.inPersonVisits, tele: p.teleVisits })}</Muted>
            </Card>
          ))}
        </View>
      ) : null)}
    </Screen>
  )
}

/** What a plan gives and costs, and who goes on the card. Paying its bill starts it. */
export function CardPlanPage({ shop, plan }: { shop: CardShop; plan: CardPlan }) {
  const { t, err } = useMe(), nav = useGo(), act = useAction()
  const [members, setMembers] = useState<string[]>([])
  const others = shop.people.slice(1).filter((p) => !p.hasCard), total = plan.issueFeePaise + plan.planPricePaise
  const buy = () => act.run(async () => {
    const r = await post<{ invoiceId: string }>('/patient/cards/buy', { tenantId: shop.hospital.id, planId: plan.id, memberPatientIds: members })
    const bill = await api<Bill>(`/patient/invoices/${shop.hospital.id}/${r.invoiceId}`)
    nav.go(nav.tab); nav.go('me', { at: 'cards' }); nav.open({ at: 'bill', bill })
  })
  const line = (label: string, value: string) => <Row between><Muted>{label}</Muted><T bold>{value}</T></Row>
  return (
    <Screen foot={<>{act.error ? <Note tone="bad">{err(act.error)}</Note> : null}<Button icon="lock-closed" title={t('buyNow', { amount: rupees(total) })} loading={!!act.busy} onPress={() => void buy()} /></>}>
      <Gradient className="rounded-3xl"><View className="gap-1 p-5"><T size="small" color="faint">{shop.hospital.name}</T><T size="head" bold color="white">{plan.name}</T><T color="faint">{t('forMonths', { n: plan.durationMonths })}</T></View></Gradient>
      <Card>
        <Muted>{t('freeVisits', { inPerson: plan.inPersonVisits, tele: plan.teleVisits })}</Muted>
        {line(t('planPrice'), rupees(plan.planPricePaise))}
        {plan.issueFeePaise > 0 ? line(t('cardFee'), rupees(plan.issueFeePaise)) : null}
        {line(t('total'), rupees(total))}
      </Card>
      {plan.maxMembers > 1 && others.length ? (
        <Card>
          <T bold>{t('whoOnCard', { n: plan.maxMembers })}</T>
          <Row>{others.map((p) => <Chip key={p.id} label={p.name} selected={members.includes(p.id)} onPress={() => setMembers((m) => (m.includes(p.id) ? m.filter((x) => x !== p.id) : m.length < plan.maxMembers - 1 ? [...m, p.id] : m))} />)}</Row>
        </Card>
      ) : null}
      <Muted>{t('cardRules')}</Muted>
    </Screen>
  )
}
