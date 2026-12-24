import * as LocalAuthentication from 'expo-local-authentication'
import { Platform } from 'react-native'

/** The phone's own fingerprint, face or passcode in front of the app. An extra door on a shared or lost phone, not a sign-in. */
export const lockAvailable = async () => Platform.OS !== 'web' && (await LocalAuthentication.getEnrolledLevelAsync().catch(() => LocalAuthentication.SecurityLevel.NONE)) !== LocalAuthentication.SecurityLevel.NONE
export async function unlock(prompt: string, cancel: string): Promise<boolean> {
  if (Platform.OS === 'web') return true
  const r = await LocalAuthentication.authenticateAsync({ promptMessage: prompt, cancelLabel: cancel, disableDeviceFallback: false }).catch(() => ({ success: false as const, error: 'unknown' as const }))
  // Someone who has since removed the screen lock from the phone has no way through it; the app then opens rather than keeping them out of their own records.
  return r.success || (!(await lockAvailable()))
}
