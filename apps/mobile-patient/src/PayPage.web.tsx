/** The app's browser build is for development: the payment page opens in a tab of its own. */
import { openPage } from './bits'
import { useMe } from './session'
import { Button, Screen } from './ui'

export default function PayPage({ url, done }: { url: string; done: (said: 'paid' | 'closed') => void }) {
  const { t } = useMe()
  return <Screen><Button icon="lock-closed" title={t('payOpen')} onPress={() => void openPage(url)} /><Button kind="ghost" title={t('checkNow')} onPress={() => done('paid')} /></Screen>
}
