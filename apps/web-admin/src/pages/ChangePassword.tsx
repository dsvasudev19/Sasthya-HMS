import { AuthCard, PasswordForm } from '@hms/ui-web'
import { useAuth, type Me } from '../auth'
import { Button } from '../components/ui'
import { api } from '../lib/api'

/** Shown instead of the app when the password was made by someone else, such as a one-time password for a new person. */
export default function ChangePassword() {
  const { apply, logout } = useAuth()
  return (
    <AuthCard title="Set your own password" sub="You signed in with a password that someone else has seen. Choose one only you know.">
      <PasswordForm<Me & { token: string }> api={api} onChanged={apply} />
      <Button type="button" variant="ghost" className="w-full" onClick={() => void logout()}>Sign out</Button>
    </AuthCard>
  )
}
