import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AskProvider, AuthCard, Button, PasswordForm, TwoStep, Toaster } from '@hms/ui-web'
import { AuthProvider, useAuth, type Operator } from './auth'
import { api } from './lib/api'
import Layout from './components/Layout'
import Analytics from './pages/Analytics'
import Announcements from './pages/Announcements'
import Audit from './pages/Audit'
import HospitalDetail from './pages/HospitalDetail'
import Logs from './pages/Logs'
import System from './pages/System'
import Hospitals from './pages/Hospitals'
import Invoices from './pages/Invoices'
import Login from './pages/Login'
import Offers from './pages/Offers'
import Onboard from './pages/Onboard'
import Overview from './pages/Overview'
import Security from './pages/Security'
import Tax from './pages/Tax'

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })

function Protected() {
  const { me, loading, apply, logout, secondStepReady } = useAuth()
  if (loading) return <div className="grid min-h-screen place-items-center text-sm text-muted">Loading…</div>
  if (!me) return <Navigate to="/login" replace />
  const out = <Button type="button" variant="ghost" className="w-full" onClick={() => void logout()}>Sign out</Button>
  // The server refuses everything else until both are done.
  if (me.mustChangePassword) return <AuthCard title="Set your own password" sub="You signed in with a password that someone else has seen. Choose one only you know."><PasswordForm<Operator & { token: string }> api={api} onChanged={apply} />{out}</AuthCard>
  if (me.security.mfaRequired && !me.security.mfaEnabled) return <AuthCard wide title="Set up two-step sign-in" sub="Every operator needs it: this console reaches every hospital."><TwoStep api={api} who="operator" onReady={secondStepReady} />{out}</AuthCard>
  return <Layout />
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AskProvider><BrowserRouter><Toaster />
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route element={<Protected />}>
              <Route index element={<Overview />} />
              <Route path="hospitals" element={<Hospitals />} />
              <Route path="hospitals/new" element={<Onboard />} />
              <Route path="hospitals/:id" element={<HospitalDetail />} />
              <Route path="analytics" element={<Analytics />} />
              <Route path="logs" element={<Logs />} />
              <Route path="audit" element={<Audit />} />
              <Route path="announcements" element={<Announcements />} />
              <Route path="system" element={<System />} />
              <Route path="security" element={<Security />} />
              <Route path="invoices" element={<Invoices />} />
              <Route path="offers" element={<Offers />} />
              <Route path="tax" element={<Tax />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter></AskProvider>
      </AuthProvider>
    </QueryClientProvider>
  )
}
