/** One document, shown inside the app. iPhones draw a PDF themselves; Android is given the server's own page that draws it. */
import { useState } from 'react'
import { Platform, View } from 'react-native'
import { WebView } from 'react-native-webview'
import type { ApiError } from '@hms/mobile-core'
import { post } from '../core'
import { useMe } from '../session'
import { Busy, Empty } from '../ui'

export default function Document({ path }: { path: string }) {
  const [tries, setTries] = useState(0)
  return <View className="flex-1"><One key={tries} path={path} again={() => setTries((n) => n + 1)} /></View>
}

function One({ path, again }: { path: string; again: () => void }) {
  const { t, err } = useMe()
  // Asked for once per opening: the address works for two minutes, and asking again would reload the page under the reader.
  const [link, setLink] = useState<{ url?: string; error?: ApiError } | null>(null)
  const [failed, setFailed] = useState(false), [shown, setShown] = useState(false)
  useState(() => { post<{ url: string }>(`${path}/link`).then(setLink, (error: ApiError) => setLink({ error })) })
  if (failed || link?.error) return <Empty icon="alert-circle-outline" title={t('cannotShow')} action={{ label: t('tryAgain'), onPress: again }}>{link?.error ? err(link.error) : undefined}</Empty>
  if (!link?.url) return <Busy label={t('loading')} />
  const url = Platform.OS === 'android' ? `${link.url}/view` : link.url, origin = link.url.slice(0, link.url.indexOf('/dl/'))
  if (!/^https:\/\//.test(url) && !__DEV__) return <Empty icon="alert-circle-outline" title={t('cannotShow')} />
  return (
    <View className="flex-1">
      <WebView source={{ uri: url }} originWhitelist={['*']} onShouldStartLoadWithRequest={(r) => r.url.startsWith(origin)} setSupportMultipleWindows={false}
        onMessage={(e) => (e.nativeEvent.data === 'failed' ? setFailed(true) : setShown(true))} onLoadEnd={() => { if (Platform.OS !== 'android') setShown(true) }}
        onError={() => setFailed(true)} onHttpError={() => setFailed(true)} incognito cacheEnabled={false} allowFileAccess={false} style={{ flex: 1, backgroundColor: 'transparent' }} />
      {shown ? null : <View pointerEvents="none" className="absolute inset-0 justify-center"><Busy label={t('loading')} /></View>}
    </View>
  )
}
