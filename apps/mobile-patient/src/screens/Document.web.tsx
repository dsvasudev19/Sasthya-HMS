/** The app's browser build is for development: it shows the server's viewing page in a tab of its own. */
import { post } from '../core'
import { useMe } from '../session'
import { Button, Screen } from '../ui'

export default function Document({ path }: { path: string }) {
  const { t } = useMe()
  return <Screen><Button icon="document-text" title={t('open')} onPress={() => void post<{ url: string }>(`${path}/link`).then((r) => window.open(`${r.url}/view`, '_blank', 'noopener'))} /></Screen>
}
