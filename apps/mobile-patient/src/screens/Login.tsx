import Ionicons from '@expo/vector-icons/Ionicons'
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { useAction } from '@hms/mobile-core'
import { StatusBar } from 'expo-status-bar'
import { Care } from '../art'
import { Button, Card, CodeInput, Field, Hero, Muted, Note, Row, Screen, Segmented, T, usePalette } from '../ui'
import { LANGS } from '../strings'
import { core, post } from '../core'
import { googleIdToken, googleOn } from '../google'
import { useSession } from '../session'

const RESEND_S = 30
/** Signing in with a code sent to the mobile number. */
export default function Login() {
  const p = usePalette()
  const { t, err, lang, setLang, signIn, notice } = useSession(), act = useAction()
  const [phone, setPhone] = useState(''), [sentTo, setSentTo] = useState<string | null>(null), [code, setCode] = useState(''), [again, setAgain] = useState(0), [dev, setDev] = useState<string | null>(null)
  const number = phone.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''), ok = /^[6-9]\d{9}$/.test(number)
  useEffect(() => { if (again <= 0) return; const x = setTimeout(() => setAgain(again - 1), 1000); return () => clearTimeout(x) }, [again])
  const send = () => act.run(async () => { const r = await post<{ devCode?: string }>('/patient/otp/request', { phone: number }); setSentTo(number); setCode(''); setAgain(RESEND_S); setDev(r.devCode ?? null) }, 'send')
  const check = (c = code) => act.run(async () => { const r = await post<{ token: string }>('/patient/otp/verify', { phone: sentTo, code: c, device: core.deviceName() }); await signIn(r.token) }, 'check')
  const google = () => act.run(async () => { const idToken = await googleIdToken(); if (!idToken) return; await signIn((await post<{ token: string }>('/patient/google', { idToken, device: core.deviceName() })).token) }, 'google')
  const problem = act.error ? (act.error.code === 'NOT_LINKED' ? t('googleNotLinked') : sentTo && act.error.status === 401 ? t('codeWrong') : err(act.error)) : null
  const header = (
    <Hero>
      <View className="gap-3">
        <T size="head" bold color="white">Swasthya</T>
        <Segmented value={lang} onChange={setLang} options={LANGS} />
      </View>
      <View className="items-center py-3"><Care width={220} /></View>
      <T center color="faint">{t('tagline')}</T>
    </Hero>
  )
  return (
    <Screen header={header}>
      <StatusBar style="light" />
      <Card className="!gap-3.5 !p-5">
        <T size="big" bold role="header">{t(sentTo ? 'codeTitle' : 'signInTitle')}</T>
        <Muted>{sentTo ? t('codeSent', { phone: sentTo }) : t('signInSub')}</Muted>
        {notice && !sentTo ? <Note tone="info">{t(notice)}</Note> : null}
        {!sentTo ? (
          <>
            <Field label={t('mobile')} icon="call-outline" prefix="+91" keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" maxLength={14} value={phone} onChangeText={setPhone} error={phone.length >= 10 && !ok ? t('mobileBad') : null} onSubmitEditing={() => { if (ok) void send() }} />
            {problem ? <Note tone="bad">{problem}</Note> : null}
            <Button title={t('sendCode')} icon="arrow-forward" disabled={!ok} loading={act.busy === 'send'} onPress={() => void send()} />
            {googleOn ? <Button kind="ghost" icon="logo-google" title={t('googleSignIn')} loading={act.busy === 'google'} onPress={() => void google()} /> : null}
          </>
        ) : (
          <>
            <CodeInput label={t('code')} value={code} onChange={(x) => { const c = x.replace(/\D/g, ''); setCode(c); if (c.length === 6) void check(c) }} />
            {__DEV__ && dev ? <Muted>{dev}</Muted> : null}
            {problem ? <Note tone="bad">{problem}</Note> : null}
            <Button title={t('signIn')} icon="lock-open" disabled={code.length !== 6} loading={act.busy === 'check'} onPress={() => void check()} />
            <Button kind="ghost" title={again > 0 ? t('codeAgainIn', { s: again }) : t('codeAgain')} disabled={again > 0} loading={act.busy === 'send'} onPress={() => void send()} />
            <Button kind="quiet" title={t('otherNumber')} onPress={() => { act.clear(); setSentTo(null); setCode('') }} />
          </>
        )}
      </Card>
      {sentTo ? <Row className="justify-center !flex-nowrap px-4"><Ionicons name="shield-checkmark" size={16} color={p.brandText} /><Muted className="shrink">{t('neverAsk')}</Muted></Row> : null}
    </Screen>
  )
}
