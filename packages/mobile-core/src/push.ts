import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import type { Client } from './client'

/** What a notification may point at: a place in the app, never an address or a command. */
export type Tap = (where: string) => void
const place = (data: unknown): string => { const w = (data as { open?: unknown } | null)?.open; return typeof w === 'string' && /^[a-z-]{2,30}$/.test(w) ? w : 'notifications' }

/**
 * Notifications are an extra. Every step here may fail (no permission, no Google services, a server without the route) and the app works all the same;
 * nothing that matters is told only this way.
 */
export function createPush(o: { client: Client; app: 'staff' | 'patient'; deviceId: () => Promise<string>; projectId: string | undefined; channel: { id: string; name: string; urgent: boolean } }) {
  let token: string | null = null
  const on = Platform.OS !== 'web'
  if (on) Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: o.channel.urgent, shouldSetBadge: false }) })
  return {
    /** Whether the phone has been asked, and what the person said. */
    status: async (): Promise<'on' | 'off' | 'not-asked' | 'unavailable'> => {
      if (!on || !o.projectId) return 'unavailable'
      try { const p = await Notifications.getPermissionsAsync(); return p.granted ? 'on' : p.canAskAgain ? 'not-asked' : 'off' } catch { return 'unavailable' }
    },
    /** `ask` only when the person has just pressed something about notifications; a surprise question gets a no that cannot be taken back in the app. */
    register: async (ask: boolean): Promise<boolean> => {
      if (!on || !o.projectId) return false
      try {
        if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync(o.channel.id, { name: o.channel.name, importance: o.channel.urgent ? Notifications.AndroidImportance.HIGH : Notifications.AndroidImportance.DEFAULT, lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE })
        let p = await Notifications.getPermissionsAsync()
        if (!p.granted && ask) p = await Notifications.requestPermissionsAsync()
        if (!p.granted) return false
        const t = (await Notifications.getExpoPushTokenAsync({ projectId: o.projectId })).data
        await o.client.api('/push-tokens', { method: 'POST', body: JSON.stringify({ token: t, app: o.app, deviceId: await o.deviceId() }) })
        token = t
        return true
      } catch { return false }
    },
    /** Before signing out: this phone stops getting this person's messages. */
    unregister: async () => {
      if (!on) return
      try { await o.client.api('/push-tokens', { method: 'DELETE', body: JSON.stringify({ app: o.app, deviceId: await o.deviceId(), ...(token ? { token } : {}) }), timeoutMs: 5000 }) } catch { /* the server also drops it when the sign-in ends */ }
      token = null
      await Notifications.dismissAllNotificationsAsync().catch(() => undefined)
    },
    onTap: (tap: Tap) => {
      if (!on) return () => undefined
      try { const first = Notifications.getLastNotificationResponse(); if (first) { Notifications.clearLastNotificationResponse(); tap(place(first.notification.request.content.data)) } } catch { /* none */ }
      const s = Notifications.addNotificationResponseReceivedListener((r) => tap(place(r.notification.request.content.data)))
      return () => s.remove()
    },
  }
}
export type Push = ReturnType<typeof createPush>
