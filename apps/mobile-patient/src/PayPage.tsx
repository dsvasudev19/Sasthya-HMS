/** The gateway's checkout as a page of the hospital's server, inside the app. Banks and UPI apps it sends the person on to are let through. */
import { useState } from 'react'
import { Linking, View } from 'react-native'
import { WebView } from 'react-native-webview'
import { useMe } from './session'
import { Busy, Button } from './ui'

export default function PayPage({ url, done }: { url: string; done: (said: 'paid' | 'closed') => void }) {
  const { t } = useMe(), [shown, setShown] = useState(false)
  return (
    <View className="flex-1">
      <WebView source={{ uri: url }} originWhitelist={['*']} setSupportMultipleWindows={false} incognito
        onShouldStartLoadWithRequest={(r) => { if (/^(https?|about):/.test(r.url)) return true; void Linking.openURL(r.url).catch(() => {}); return false }}
        onMessage={(e) => done(e.nativeEvent.data === 'paid' ? 'paid' : 'closed')} onLoadEnd={() => setShown(true)} style={{ flex: 1, backgroundColor: 'transparent' }} />
      {shown ? null : <View pointerEvents="none" className="absolute inset-0 justify-center"><Busy label={t('loading')} /></View>}
      <View className="p-4"><Button kind="ghost" title={t('cancel')} onPress={() => done('closed')} /></View>
    </View>
  )
}
