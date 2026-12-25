import { useState } from 'react'
import { longDate, useAction, useData } from '@hms/mobile-core'
import { View } from 'react-native'
import { Button, Card, Divider, Gradient, IconBadge, Muted, Note, Row, Screen, T, Tag } from '../ui'
import { Medallion } from '../art'
import PayPage from '../PayPage'
import { More, PersonPick, rupees, Show, useGo, useOpenFile, usePages } from '../bits'
import { core, post } from '../core'
import { nativeCheckout, openCheckout, type Checkout } from '../checkout'
import { useMe } from '../session'
import type { Bill } from '../types'
import { CallButton } from './Book'

const tone = (b: Bill) => (b.status === 'PAID' ? 'good' : b.duePaise > 0 ? 'warn' : 'plain')
export default function Bills() {
  const { me, t, lang } = useMe(), nav = useGo(), [who, setWho] = useState<string | null>(null)
  const p = usePages<Bill>(`/patient/invoices${who ? `?patientId=${who}` : ''}`, (a) => a as Bill[], (b) => b.createdAt)
  // A sum only when every bill is here; part of them would add up to too little.
  const due = !p.more && !p.d.stale ? p.all.reduce((a, b) => a + b.duePaise, 0) : 0
  return (
    <Screen onRefresh={p.d.reload}>
      <PersonPick all value={who} onChange={setWho} hospitals={me.hospitals} />
      {due > 0 ? <Gradient className="rounded-3xl"><View className="p-5"><T size="small" color="faint">{t('due')}</T><T size="huge" bold color="white">{rupees(due)}</T></View></Gradient> : null}
      <Show d={p.d} isEmpty={() => !p.all.length} empty={{ icon: 'receipt-outline', title: t('noBills') }}>{() => (
        <>{p.all.map((b) => (
          <Card key={b.id} onPress={() => nav.open({ at: 'bill', bill: b })} label={`${b.invoiceNo}, ${rupees(b.totalPaise)}, ${t(`bs${b.status}`)}`}>
            <View className="flex-row items-center gap-3">
              <IconBadge icon={b.status === 'PAID' ? 'checkmark-done' : b.duePaise > 0 ? 'time' : 'receipt'} tone={tone(b)} />
              <View className="flex-1"><T size="head" bold>{rupees(b.totalPaise)}</T><Muted>{[longDate(b.createdAt, lang), b.patient && b.patient.relation !== 'SELF' ? b.patient.name : null].filter(Boolean).join(' · ')}</Muted></View>
              <Tag tone={tone(b)} label={b.duePaise > 0 && b.status === 'PARTIAL' ? `${t('due')} ${rupees(b.duePaise)}` : t(`bs${b.status}`)} />
            </View>
            <Muted>{b.hospital.name}</Muted>
          </Card>
        ))}<More p={p} /></>
      )}</Show>
    </Screen>
  )
}

const METHOD = { CASH: 'mCASH', UPI: 'mUPI', CARD: 'mCARD' } as const
/** Paying happens on the payment company's page. The bill turns to paid when the hospital's server says so, and never because the page was closed. */
export function BillPage({ bill, part }: { bill: Bill; part?: number }) {
  const { me, t, err, lang } = useMe(), act = useAction(), file = useOpenFile()
  const [link, setLink] = useState<{ orderId: string; due: number; at: number } | null>(null), [page, setPage] = useState<Checkout | null>(null)
  const d = useData<Bill>(core, `/patient/invoices/${bill.hospital.id}/${bill.id}`, { every: link ? 5000 : undefined }), b = d.data ?? bill
  // What the server leaves out of "to pay" although it is still open: the part a company account pays.
  const others = b.status === 'VOID' || b.status === 'REFUNDED' ? 0 : b.totalPaise - (b.creditedPaise ?? 0) - b.paidPaise - b.duePaise
  const h = me.hospitals.find((x) => x.tenantId === b.hospital.id), got = !!link && b.duePaise < link.due, long = !!link && core.client.now() - link.at > 3 * 60_000
  const at = `/patient/invoices/${b.hospital.id}/${b.id}`
  // Asks the server to ask the gateway. Harmless to repeat.
  const confirm = async (orderId: string) => { const r = await post<{ paid: boolean }>(`${at}/checkout/${orderId}/confirm`); await d.reload(); return r.paid }
  // The booking charge is offered only until something has been paid on the bill.
  const first = part && b.paidPaise === 0 && part < b.duePaise ? part : null
  const pay = (booking: boolean) => act.run(async () => {
    const order = await post<Checkout>(`${at}/checkout`, { booking })
    // The test gateway has no screens of its own, and Expo Go has no native ones: both use the server's page.
    if (!nativeCheckout(order.provider)) { setPage(order); return }
    const ok = await openCheckout(order)
    setLink({ orderId: order.orderId, due: b.duePaise, at: core.client.now() })
    // A checkout that says it failed may still have taken money, by UPI for one: the server is asked either way, and only a clean "no" clears the wait.
    if (!(await confirm(order.orderId)) && !ok) setLink(null)
  })
  const paged = (order: Checkout, said: 'paid' | 'closed') => {
    setPage(null); setLink({ orderId: order.orderId, due: b.duePaise, at: core.client.now() })
    void act.run(async () => { if (!(await confirm(order.orderId)) && said === 'closed') setLink(null) })
  }
  const check = () => act.run(async () => { if (link) await confirm(link.orderId) })
  const line = (label: string, value: string, strong?: boolean) => <Row between className="!flex-nowrap !items-start"><T bold={strong} color={strong ? 'ink' : 'muted'} className="flex-1">{label}</T><T bold={strong}>{value}</T></Row>
  if (page) return <PayPage url={page.pageUrl} done={(said) => paged(page, said)} />
  return (
    <Screen onRefresh={d.reload}>
      <Card className="!gap-0 overflow-hidden !p-0">
        <Gradient>
          <View className="gap-2 p-5">
            <Tag tone={tone(b)} label={t(`bs${b.status}`)} />
            <T size="huge" bold color="white" role="header">{rupees(b.totalPaise)}</T>
            <T size="small" color="faint">{[b.invoiceNo, longDate(b.createdAt, lang), b.patient && b.patient.relation !== 'SELF' ? b.patient.name : null, b.hospital.name].filter(Boolean).join(' · ')}</T>
          </View>
        </Gradient>
        <View className="gap-2.5 p-5">
          {b.lines.map((l) => <Row key={l.id} between className="!flex-nowrap !items-start"><T className="flex-1">{l.description}</T><T bold>{rupees(l.amountPaise)}</T></Row>)}
          <Divider />
          {b.discountPaise > 0 ? line(t('discount'), `- ${rupees(b.discountPaise)}`) : null}
          {line(t('total'), rupees(b.totalPaise), true)}
          {b.creditedPaise > 0 ? line(t('returned'), `- ${rupees(b.creditedPaise)}`) : null}
          {b.payments.map((p) => (
            <View key={p.id} className="flex-row items-center gap-3 rounded-2xl bg-raised py-1.5 pl-3 pr-1">
              <View className="flex-1"><T size="small" bold>{rupees(p.amountPaise)}</T><Muted>{`${t(METHOD[p.method as keyof typeof METHOD] ?? 'mOTHER')}, ${longDate(p.receivedAt, lang)}`}</Muted></View>
              {p.amountPaise > 0 ? <Button small kind="quiet" icon="receipt-outline" title={t('receipt')} onPress={() => file.open(`/patient/payments/${b.hospital.id}/${p.id}`)} /> : null}
            </View>
          ))}
          {b.paidPaise > 0 && b.duePaise > 0 ? line(t('paidSoFar'), rupees(b.paidPaise)) : null}
          {others > 0 ? line(t('notYours'), rupees(others)) : null}
          {b.duePaise > 0 ? <View className="rounded-2xl bg-amberSoft p-3"><Row between><T bold color="amber">{t('due')}</T><T size="head" bold color="amber">{rupees(b.duePaise)}</T></Row></View> : null}
        </View>
      </Card>
      {got ? <View accessibilityLiveRegion="polite" className="items-center gap-2 rounded-3xl bg-greenSoft p-5"><Medallion size={110} mood="good" icon="checkmark" /><T bold center>{t('payGot')}</T></View> : link ? <Note tone="info" icon="hourglass" action={{ label: t('checkNow'), onPress: () => void check() }}>{t(long ? 'payNotYet' : 'payWaiting')}</Note> : null}
      {b.note ? <Muted>{b.note}</Muted> : null}
      {act.error ? <Note tone="bad">{err(act.error)}</Note> : null}
      {b.duePaise > 0 && !got ? (h?.takes.payments ? <><Button title={first ? t('payBooking', { amount: rupees(first) }) : t('pay', { amount: rupees(b.duePaise) })} kind={link ? 'ghost' : 'primary'} icon="lock-closed" loading={!!act.busy} disabled={d.stale} onPress={() => void pay(!!first)} />{first ? <Button kind="ghost" title={t('pay', { amount: rupees(b.duePaise) })} disabled={d.stale || !!act.busy} onPress={() => void pay(false)} /> : null}<Muted>{t('payHint')}</Muted></> : <Note tone="info" icon="business">{t('payAtDesk')}</Note>) : null}
      {b.status !== 'VOID' ? <><Button kind="ghost" icon="document-text" title={t('openPdf')} onPress={() => file.open(`/patient/invoices/${b.hospital.id}/${b.id}`)} /></> : null}
      <CallButton phone={h?.phone} />
    </Screen>
  )
}
