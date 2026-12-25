import { AuthCard, ForgotForm } from '@hms/ui-web'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'

export default function ForgotPassword() {
  return (
    <AuthCard title="Forgot your password?" sub="Show that the account is yours with a code, then choose a new password.">
      <ForgotForm api={api} onDone={null} />
      <p className="border-t border-line pt-4 text-center text-sm"><Link to="/login" className="rounded font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">Back to sign in</Link></p>
    </AuthCard>
  )
}
