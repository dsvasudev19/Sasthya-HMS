import { View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import { longDate, useData } from '@hms/mobile-core'
import { Card, Figure, Muted, Note, Row, Screen, T } from '@hms/ui-native'
import { Show } from '../bits'
import { core } from '../core'
import { useMe } from '../session'
import type { PatientCard } from '../types'

/** Works without a connection: the desk needs the number in the code, and checks the plan itself. */
export default function Cards() {
  const { t, lang } = useMe(), d = useData<PatientCard[]>(core, '/patient/cards')
  return (
    <Screen onRefresh={d.reload}>
      <Show d={d} isEmpty={(l) => !l.length} empty={{ icon: 'card-outline', title: t('noCards'), text: t('noCardsSub') }}>{(l) => (
        <>{l.map((c) => { const v = c.coverage, on = !!v?.subscriptionId; return (
          <Card key={c.cardNo} tone="brand" style={{ gap: 12 }}>
            <View><Muted>{c.hospital.name}</Muted><T size="sub" bold>{c.planName}</T></View>
            {/* Dark squares on white whatever the phone's theme: some readers cannot see the reverse. */}
            <View accessible accessibilityRole="image" accessibilityLabel={t('qrLabel', { no: c.cardNo })} style={{ alignSelf: 'center', backgroundColor: '#ffffff', padding: 28, borderRadius: 16 }}><QRCode value={c.cardNo} size={190} color="#000000" backgroundColor="#ffffff" /></View>
            <T center bold size="sub">{c.cardNo}</T>
            {c.status !== 'ACTIVE' ? <Note tone="bad">{t('cardBlocked')}</Note> : <T center>{on && v?.endsAt ? t('validTill', { date: longDate(v.endsAt, lang) }) : t('expired')}</T>}
            {on && v ? <Row style={{ justifyContent: 'space-around' }}><Figure value={`${v.remaining.inPerson}/${v.limits.inPerson}`} label={t('leftInPerson')} /><Figure value={`${v.remaining.tele}/${v.limits.tele}`} label={t('leftVideo')} /></Row> : null}
            {c.type === 'FAMILY' ? <Muted>{t('members', { names: c.members.join(', ') })}</Muted> : null}
            <Muted>{t('showQr')}</Muted>
          </Card>
        ) })}</>
      )}</Show>
    </Screen>
  )
}
