import { Notice, PageHeader, PasswordCard, SessionList, SignInDetails, TwoStep } from '@hms/ui-web'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth, type Me } from '../auth'
import { api } from '../lib/api'

/** A person's own sign-in. The rules for everyone are under Settings. */
export default function Security() {
  const { can, apply } = useAuth()
  const [q] = useSearchParams()
  const refresh = () => window.dispatchEvent(new Event('hms:refresh-me'))
  return (
    <div className="space-y-5 px-px pb-6">
      <PageHeader title="Your sign-in" sub={<>Your password, two-step sign-in and the places you are signed in.{can('security:manage') && <> The rules for everyone are under <Link to="/settings?tab=signin" className="font-semibold text-brand-700 hover:underline">Settings</Link>.</>}</>} />
      {q.get('required') && <Notice title="Your hospital requires two-step sign-in">Set it up below to continue.</Notice>}
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <div className="space-y-5"><TwoStep api={api} who="staff" onReady={refresh} /><SignInDetails api={api} /></div>
        <div className="space-y-5"><SessionList api={api} /><PasswordCard<Me & { token: string }> api={api} onChanged={apply} /></div>
      </div>
    </div>
  )
}
