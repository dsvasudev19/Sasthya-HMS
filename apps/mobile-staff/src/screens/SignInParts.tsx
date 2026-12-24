import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { useAction } from '@hms/mobile-core'
import { Button, Field, Muted, Note, Screen, T, Title } from '@hms/ui-native'
import { useSession } from '../session'

export const Brand = ({ children }: { children?: ReactNode }) => <View style={{ gap: 4, marginTop: 24, marginBottom: 4 }}><T bold color="brandText">Swasthya Staff</T>{children}</View>

/** A code from an authenticator app, or one of the recovery codes that were written down when it was set up. */
export function CodeStep({ challenge, onBack }: { challenge: string; onBack: () => void }) {
  const { secondStep } = useSession(), act = useAction()
  const [code, setCode] = useState(''), [recovery, setRecovery] = useState(false)
  const go = (c = code) => act.run(async () => { await secondStep(challenge, c) })
  return (
    <Screen>
      <Brand><Title>One more step</Title><Muted>{recovery ? 'Type one of the recovery codes you saved. Each works once.' : 'Open your authenticator app and type the 6 digits it shows for Swasthya.'}</Muted></Brand>
      <Field label={recovery ? 'Recovery code' : 'Code from the authenticator app'} autoFocus autoCapitalize={recovery ? 'characters' : 'none'} autoCorrect={false} autoComplete={recovery ? 'off' : 'one-time-code'} keyboardType={recovery ? 'default' : 'number-pad'} maxLength={recovery ? 14 : 6} value={code}
        onChangeText={(t) => { const c = recovery ? t : t.replace(/\D/g, ''); setCode(c); if (!recovery && c.length === 6) void go(c) }} />
      {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
      <Button title="Continue" loading={!!act.busy} disabled={code.trim().length < 6} onPress={() => void go()} />
      <Button title={recovery ? 'Use the authenticator app' : 'I do not have my phone app: use a recovery code'} kind="quiet" onPress={() => { act.clear(); setCode(''); setRecovery(!recovery) }} />
      <Button title="Start again" kind="quiet" onPress={onBack} />
      <Muted>No recovery codes left? Your hospital's administrator can reset the second step for you.</Muted>
    </Screen>
  )
}

export const passwordHint = 'At least 8 characters. Three or four plain words work well. Not your name or number.'
export function NewPassword({ value, again, onChange, onAgain }: { value: string; again: string; onChange: (v: string) => void; onAgain: (v: string) => void }) {
  return (
    <>
      <Field label="New password" secureTextEntry autoCapitalize="none" autoComplete="new-password" textContentType="newPassword" hint={passwordHint} error={value && value.length < 8 ? 'Use at least 8 characters' : null} value={value} onChangeText={onChange} />
      <Field label="New password again" secureTextEntry autoCapitalize="none" autoComplete="new-password" textContentType="newPassword" error={again.length >= value.length && again && again !== value ? 'The two are not the same' : null} value={again} onChangeText={onAgain} />
    </>
  )
}
export const passwordReady = (a: string, b: string) => a.length >= 8 && a === b
