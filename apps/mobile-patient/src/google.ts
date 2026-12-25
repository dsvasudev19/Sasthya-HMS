import { Platform } from 'react-native'

const web = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID, ios = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID
/** Off without client ids, in a browser, and on iOS without its own id. */
export const googleOn = !!web && Platform.OS !== 'web' && (Platform.OS !== 'ios' || !!ios)

/** The proof Google gives of who is holding the phone, or null where the person backed out. */
export async function googleIdToken(): Promise<string | null> {
  // Loaded only here: the native part is not in Expo Go, and the rest of the app must still open there.
  const { GoogleSignin } = require('@react-native-google-signin/google-signin') as typeof import('@react-native-google-signin/google-signin')
  GoogleSignin.configure({ webClientId: web, iosClientId: ios })
  await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true })
  await GoogleSignin.signOut().catch(() => undefined) // so that the person can choose which account, every time
  const r = await GoogleSignin.signIn()
  return r.type === 'success' ? r.data.idToken : null
}
