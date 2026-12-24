import { Ionicons } from '@expo/vector-icons'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { Button, Card, colors, ErrorText, Muted, Screen, TextField } from '@hms/ui-native'
import { useSession } from '../session'
import type { HospitalChoice } from '../types'

export default function Login() {
  const { signIn, completeMfa } = useSession()
  const [who, setWho] = useState('')
  const [challenge, setChallenge] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [choices, setChoices] = useState<HospitalChoice[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async (tenantId?: string) => {
    setBusy(true); setError(null)
    try { const r = await signIn(who, password, tenantId); if (r && 'challenge' in r) setChallenge(r.challenge); else setChoices(r) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const verify = async () => { setBusy(true); setError(null); try { await completeMfa(challenge!, code.trim()) } catch (e) { setError((e as Error).message); setBusy(false) } }
  const ready = (who.includes('@') || /^\d{10}$/.test(who.trim())) && password.length >= 8
  return (
    <Screen bg={colors.lime}>
      <View style={{ alignItems: 'center', marginTop: 56, marginBottom: 12, gap: 8 }}>
        <Ionicons name="medkit" size={56} color={colors.brand800} />
        <Text style={{ fontSize: 30, fontWeight: '800', fontStyle: 'italic', color: colors.brand900 }}>Swasthya Staff</Text>
        <Muted>Queue and health cards for your hospital</Muted>
      </View>
      <Card highlight style={{ gap: 14 }}>
        {challenge ? (
          <>
            <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>Enter your code</Text>
            <Muted>Type the 6-digit code from your authenticator app, or one of your recovery codes.</Muted>
            <TextField label="Code" autoCapitalize="none" autoCorrect={false} maxLength={13} value={code} onChangeText={setCode} />
            <ErrorText>{error}</ErrorText>
            <Button title="Verify" onPress={verify} loading={busy} disabled={code.trim().length < 6} />
            <Button variant="ghost" title="Back" onPress={() => { setChallenge(null); setCode(''); setError(null) }} />
          </>
        ) : choices ? (
          <>
            <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>Choose a hospital</Text>
            {choices.map((c) => <Button key={c.tenantId} variant="ghost" title={c.name} onPress={() => go(c.tenantId)} loading={busy} />)}
            <ErrorText>{error}</ErrorText>
            <Button variant="ghost" title="Back" onPress={() => setChoices(null)} />
          </>
        ) : (
          <>
            <TextField label="Mobile number or email" autoCapitalize="none" autoCorrect={false} value={who} onChangeText={setWho} />
            <TextField label="Password" secureTextEntry value={password} onChangeText={setPassword} />
            <ErrorText>{error}</ErrorText>
            <Button title="Sign in" onPress={() => go()} loading={busy} disabled={!ready} />
            <Muted>Invited to a hospital, or forgot your password? Open the link you were sent, or use Forgot password on the hospital website.</Muted>
          </>
        )}
      </Card>
    </Screen>
  )
}
