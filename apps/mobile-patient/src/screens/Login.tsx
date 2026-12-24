import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { useAction } from '@hms/mobile-core'
import { Button, Chips, Field, Muted, Note, Screen, T, Title } from '@hms/ui-native'
import { core, post } from '../core'
import { useSession } from '../session'

const RESEND_S = 30
/** Signing in with a code sent to the mobile number. */
export default function Login() {
  const { t, err, lang, setLang, signIn, notice } = useSession(), act = useAction()
  const [phone, setPhone] = useState(''), [sentTo, setSentTo] = useState<string | null>(null), [code, setCode] = useState(''), [again, setAgain] = useState(0), [dev, setDev] = useState<string | null>(null)
  const number = phone.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''), ok = /^[6-9]\d{9}$/.test(number)
  useEffect(() => { if (again <= 0) return; const x = setTimeout(() => setAgain(again - 1), 1000); return () => clearTimeout(x) }, [again])
  const send = () => act.run(async () => { const r = await post<{ devCode?: string }>('/patient/otp/request', { phone: number }); setSentTo(number); setCode(''); setAgain(RESEND_S); setDev(r.devCode ?? null) }, 'send')
  const check = (c = code) => act.run(async () => { const r = await post<{ token: string }>('/patient/otp/verify', { phone: sentTo, code: c, device: core.deviceName() }); await signIn(r.token) }, 'check')
  const problem = act.error ? (sentTo && act.error.status === 401 ? t('codeWrong') : err(act.error)) : null
  return (
    <Screen>
      <View style={{ marginTop: 16, alignItems: 'flex-end' }}><Chips value={lang} onChange={setLang} options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'हिन्दी' }]} /></View>
      <T bold color="brandText">Swasthya</T>
      <Title>{t(sentTo ? 'codeTitle' : 'signInTitle')}</Title>
      <Muted>{sentTo ? t('codeSent', { phone: sentTo }) : t('signInSub')}</Muted>
      {notice && !sentTo ? <Note tone="info">{t(notice)}</Note> : null}
      {!sentTo ? (
        <>
          <Field label={t('mobile')} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" maxLength={14} value={phone} onChangeText={setPhone} error={phone.length >= 10 && !ok ? t('mobileBad') : null} onSubmitEditing={() => { if (ok) void send() }} />
          {problem ? <Note tone="bad">{problem}</Note> : null}
          <Button title={t('sendCode')} disabled={!ok} loading={!!act.busy} onPress={() => void send()} />
        </>
      ) : (
        <>
          <Field label={t('code')} autoFocus keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} value={code} onChangeText={(x) => { const c = x.replace(/\D/g, ''); setCode(c); if (c.length === 6) void check(c) }} />
          {__DEV__ && dev ? <Muted>{dev}</Muted> : null}
          {problem ? <Note tone="bad">{problem}</Note> : null}
          <Button title={t('signIn')} disabled={code.length !== 6} loading={act.busy === 'check'} onPress={() => void check()} />
          <Button kind="ghost" title={again > 0 ? t('codeAgainIn', { s: again }) : t('codeAgain')} disabled={again > 0} loading={act.busy === 'send'} onPress={() => void send()} />
          <Button kind="quiet" title={t('otherNumber')} onPress={() => { act.clear(); setSentTo(null); setCode('') }} />
          <Muted>{t('neverAsk')}</Muted>
        </>
      )}
    </Screen>
  )
}
