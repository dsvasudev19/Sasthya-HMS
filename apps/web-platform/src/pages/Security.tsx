import { PasswordCard, SessionList, SignInDetails, TwoStep } from '@hms/ui-web'
import { useAuth, type Operator } from '../auth'
import { api } from '../lib/api'

/** The operator's own sign-in. */
export default function Security() {
  const { apply } = useAuth()
  return (
    <div className="space-y-5 px-px pb-6">
      <div><h1 className="text-3xl font-semibold tracking-tight">Your sign-in</h1><p className="text-sm text-muted">Your account reaches every hospital, so look after it.</p></div>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <div className="space-y-5"><TwoStep api={api} who="operator" /><SignInDetails api={api} /></div>
        <div className="space-y-5"><SessionList api={api} /><PasswordCard<Operator & { token: string }> api={api} onChanged={apply} /></div>
      </div>
    </div>
  )
}
