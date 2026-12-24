import { AuthCard, ForgotForm } from '@hms/ui-web'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'

export default function ForgotPassword() {
  return (
    <AuthCard title="Choose a new password" sub="We send a code to the number or email you sign in with.">
      <ForgotForm api={api} onDone={null} />
      <p className="text-center text-sm"><Link to="/login" className="font-semibold text-brand-700 hover:underline">Go to sign in</Link></p>
    </AuthCard>
  )
}
