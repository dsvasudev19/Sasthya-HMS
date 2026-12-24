import { useState } from 'react'
import { longDate, useAction, useData } from '@hms/mobile-core'
import { Button, Card, Muted, Note, Row, Screen, T, Tag } from '@hms/ui-native'
import { More, openPage, PersonPick, rupees, Show, useGo, useOpenFile, usePages } from '../bits'
import { core, post } from '../core'
import { useMe } from '../session'
import type { Bill } from '../types'
import { CallButton } from './Book'

const tone = (b: Bill) => (b.status === 'PAID' ? 'good' : b.duePaise > 0 ? 'warn' : 'plain')
export default function Bills() {
  const { me, t, lang } = useMe(), nav = useGo(), [who, setWho] = useState<string | null>(null)
  const p = usePages<Bill>(`/patient/invoices${who ? `?patientId=${who}` : ''}`, (a) => a as Bill[], (b) => b.createdAt)
  return (
    <Screen onRefresh={p.d.reload}>
      <PersonPick all value={who} onChange={setWho} hospitals={me.hospitals} />
      <Show d={p.d} isEmpty={() => !p.all.length} empty={{ icon: 'receipt-outline', title: t('noBills') }}>{() => (
        <>{p.all.map((b) => (
          <Card key={b.id} onPress={() => nav.open({ at: 'bill', bill: b })} label={`${b.invoiceNo}, ${rupees(b.totalPaise)}, ${t(`bs${b.status}`)}`}>
            <Row between><T size="sub" bold>{rupees(b.totalPaise)}</T><Tag tone={tone(b)} label={b.duePaise > 0 && b.status === 'PARTIAL' ? `${t('due')} ${rupees(b.duePaise)}` : t(`bs${b.status}`)} /></Row>
            <Muted>{[longDate(b.createdAt, lang), b.patient && b.patient.relation !== 'SELF' ? b.patient.name : null, b.hospital.name].filter(Boolean).join(' · ')}</Muted>
          </Card>
        ))}<More p={p} /></>
      )}</Show>
    </Screen>
  )
}

const METHOD = { CASH: 'mCASH', UPI: 'mUPI', CARD: 'mCARD' } as const
/** Paying happens on the payment company's page. The bill turns to paid when the hospital's server says so, and never because the page was closed. */
export function BillPage({ bill }: { bill: Bill }) {
  const { me, t, err, lang } = useMe(), act = useAction(), file = useOpenFile()
  const [link, setLink] = useState<{ url: string; due: number; at: number } | null>(null)
  const d = useData<Bill>(core, `/patient/invoices/${bill.hospital.id}/${bill.id}`, { every: link ? 5000 : undefined }), b = d.data ?? bill
  // What the server leaves out of "to pay" although it is still open: the part a company account pays.
  const others = b.status === 'VOID' || b.status === 'REFUNDED' ? 0 : b.totalPaise - (b.creditedPaise ?? 0) - b.paidPaise - b.duePaise
  const h = me.hospitals.find((x) => x.tenantId === b.hospital.id), got = !!link && b.duePaise < link.due, long = !!link && core.client.now() - link.at > 3 * 60_000
  const pay = () => act.run(async () => { const l = link ?? { ...(await post<{ url: string }>(`/patient/invoices/${b.hospital.id}/${b.id}/payment-link`)), due: b.duePaise, at: core.client.now() }; setLink(l); await openPage(l.url) })
  return (
    <Screen onRefresh={d.reload}>
      <Row between><T size="big" bold role="header">{rupees(b.totalPaise)}</T><Tag tone={tone(b)} label={t(`bs${b.status}`)} /></Row>
      <Muted>{[b.invoiceNo, longDate(b.createdAt, lang), b.patient && b.patient.relation !== 'SELF' ? b.patient.name : null, b.hospital.name].filter(Boolean).join(' · ')}</Muted>
      {got ? <Note tone="good">{t('payGot')}</Note> : link ? <Note tone="info" icon="hourglass" action={{ label: t('checkNow'), onPress: () => void d.reload() }}>{t(long ? 'payNotYet' : 'payWaiting')}</Note> : null}
      <Card>
        {b.lines.map((l) => <Row key={l.id} between style={{ flexWrap: 'nowrap' }}><T style={{ flex: 1 }}>{l.description}</T><T>{rupees(l.amountPaise)}</T></Row>)}
        {b.discountPaise > 0 ? <Row between><T>{t('discount')}</T><T>{`- ${rupees(b.discountPaise)}`}</T></Row> : null}
        <Row between><T bold>{t('total')}</T><T bold>{rupees(b.totalPaise)}</T></Row>
        {b.creditedPaise > 0 ? <Row between><T>{t('returned')}</T><T>{`- ${rupees(b.creditedPaise)}`}</T></Row> : null}
        {b.payments.map((p) => <Row key={p.id} between><Muted>{`${t(METHOD[p.method as keyof typeof METHOD] ?? 'mOTHER')}, ${longDate(p.receivedAt, lang)}`}</Muted><Muted>{rupees(p.amountPaise)}</Muted></Row>)}
        {b.paidPaise > 0 && b.duePaise > 0 ? <Row between><T>{t('paidSoFar')}</T><T>{rupees(b.paidPaise)}</T></Row> : null}
        {others > 0 ? <Row between><T>{t('notYours')}</T><T>{rupees(others)}</T></Row> : null}
        {b.duePaise > 0 ? <Row between><T bold>{t('due')}</T><T bold>{rupees(b.duePaise)}</T></Row> : null}
      </Card>
      {b.note ? <Muted>{b.note}</Muted> : null}
      {act.error || file.error ? <Note tone="bad">{err((act.error ?? file.error)!)}</Note> : null}
      {b.duePaise > 0 && !got ? (h?.takes.payments ? <><Button title={link ? t('payOpen') : t('pay', { amount: rupees(b.duePaise) })} kind={link ? 'ghost' : 'primary'} icon="lock-closed" loading={!!act.busy} disabled={d.stale} onPress={() => void pay()} /><Muted>{t('payHint')}</Muted></> : <Note tone="info">{t('payAtDesk')}</Note>) : null}
      {b.status !== 'VOID' ? <><Button kind="ghost" icon="document-text" title={t('openPdf')} loading={!!file.busy} onPress={() => void file.open(`/patient/invoices/${b.hospital.id}/${b.id}`, 'pdf')} /><Muted>{t('linkHint')}</Muted></> : null}
      <CallButton phone={h?.phone} />
    </Screen>
  )
}
