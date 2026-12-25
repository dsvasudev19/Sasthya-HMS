import { Toaster } from '@hms/ui-web'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom'
import { OfflineLink } from './components/OfflineBar'
import { useOffline } from './offline/engine'
import { AuthProvider, useAuth } from './auth'
import { page, Waiting } from './lib/page'
import { ScanProvider } from './lib/scan'
import { viewsFor } from './lib/workspace'
import { AskProvider } from './components/Ask'
import Layout from './components/Layout'
import CheckIn from './pages/CheckIn'
import Login from './pages/Login'
import Workspace from './pages/Workspace'

// The shell and the first page come with the app; every other page is fetched when it is first opened.
const Appointments = page(() => import('./pages/Appointments'))
const Billing = page(() => import('./pages/Billing'))
const ChangePassword = page(() => import('./pages/ChangePassword'))
const Settings = page(() => import('./pages/Settings'))
const Signup = page(() => import('./pages/Signup'))
const Cards = page(() => import('./pages/Cards'))
const Consultation = page(() => import('./pages/Consultation'))
const Lab = page(() => import('./pages/Lab'))
const PharmacyApp = page(() => import('./pages/pharmacy/PharmacyApp'))
const ForgotPassword = page(() => import('./pages/ForgotPassword'))
const Join = page(() => import('./pages/Join'))
const ResetPassword = page(() => import('./pages/ResetPassword'))
const Messages = page(() => import('./pages/Messages'))
const PatientDetail = page(() => import('./pages/PatientDetail'))
const OutsideRequests = page(() => import('./pages/OutsideRequests'))
const PatientRequests = page(() => import('./pages/PatientRequests'))
const Patients = page(() => import('./pages/Patients'))
const Documents = page(() => import('./pages/Documents'))
const AdmissionDetail = page(() => import('./pages/ipd/AdmissionDetail'))
const Icu = page(() => import('./pages/icu/Icu'))
const IcuChart = page(() => import('./pages/icu/IcuChart'))
const Ipd = page(() => import('./pages/ipd/Ipd'))
const Emergency = page(() => import('./pages/emergency/Emergency'))
const Accounting = page(() => import('./pages/Accounting'))
const OpenPaper = page(() => import('./pages/OpenPaper'))
const Exports = page(() => import('./pages/Exports'))
const Feedback = page(() => import('./pages/Feedback'))
const GiveFeedback = page(() => import('./pages/GiveFeedback'))
const ClaimPage = page(() => import('./pages/insurance/ClaimPage'))
const CompanyPage = page(() => import('./pages/insurance/CompanyPage'))
const Insurance = page(() => import('./pages/insurance/Insurance'))
const Packages = page(() => import('./pages/Packages'))
const Security = page(() => import('./pages/Security'))
const Theatre = page(() => import('./pages/theatre/Theatre'))
const Workforce = page(() => import('./pages/Workforce'))
const Executive = page(() => import('./pages/Executive'))
const Organization = page(() => import('./pages/Organization'))
const Reports = page(() => import('./pages/Reports'))
const Audit = page(() => import('./pages/Audit'))
const NotFound = page(() => import('./pages/NotFound'))
const Tasks = page(() => import('./pages/Tasks'))
const VerifyRx = page(() => import('./pages/VerifyRx'))
const Tele = page(() => import('./pages/Tele'))
const Display = page(() => import('./pages/Display'))
const Ambulance = page(() => import('./pages/modules/Ambulance'))
const BloodBank = page(() => import('./pages/modules/blood/BloodBank'))
const BloodRequest = page(() => import('./pages/modules/blood/Requests').then((m) => ({ default: m.RequestPage })))
const Diet = page(() => import('./pages/modules/Diet'))
const MyPayslips = page(() => import('./pages/modules/payroll/MyPayslips'))
const Payroll = page(() => import('./pages/modules/payroll/Payroll'))
const PayrollRun = page(() => import('./pages/modules/payroll/Run'))
const AssetPage = page(() => import('./pages/plant/AssetPage'))
const Equipment = page(() => import('./pages/plant/Equipment'))
const SterileSupply = page(() => import('./pages/plant/Cssd'))
const Waste = page(() => import('./pages/plant/Waste'))
const Quality = page(() => import('./pages/quality/Quality'))
const OfflineDesk = page(() => import('./pages/OfflineDesk'))
const OfflineRecords = page(() => import('./pages/OfflineRecords'))
const Radiology = page(() => import('./pages/Radiology'))
const Records = page(() => import('./pages/Records'))
const WaitingScreens = page(() => import('./pages/WaitingScreens'))

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })

function Protected() {
  const { me, loading } = useAuth()
  const off = useOffline()
  if (loading || (!me && off.ready !== false && off.reach === 'looking')) return <div className="grid min-h-screen place-items-center text-sm text-muted">Loading…</div>
  // A computer that is kept ready opens what it holds instead of a sign-in that cannot work.
  if (!me) return <Navigate to={off.ready && off.reach === 'offline' ? '/offline' : '/login'} replace />
  return me.mustChangePassword ? <Waiting><ChangePassword /></Waiting> : <AskProvider><ScanProvider><Waiting><Outlet /></Waiting></ScanProvider></AskProvider>
}

/** For the people of the front desk this is their first page already, so an old link or a bookmark goes there and the menu shows where they are. */
function DeskPage() {
  const { me, can, hasFeature } = useAuth()
  return viewsFor({ roles: me?.user.roles ?? [], can, has: hasFeature })[0] === 'desk' ? <Navigate to="/" replace /> : <CheckIn />
}

export default function App() {
  // The TV in the waiting room is not part of the staff app: no sign-in is looked for, and nothing here leads to one.
  if (window.location.pathname.replace(/\/$/, '') === '/display') return <Waiting quiet><Display /></Waiting>
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <Toaster />
        <OfflineLink />
        <BrowserRouter>
          <Waiting>
          <Routes>
            <Route path="/offline" element={<OfflineDesk />} />
            <Route path="/login" element={<Login />} />
            <Route path="/signup" element={<Signup />} />
            <Route path="/forgot" element={<ForgotPassword />} />
            <Route path="/join" element={<Join />} />
            <Route path="/reset" element={<ResetPassword />} />
            <Route path="/verify/:tenantId/:code" element={<VerifyRx />} />
            <Route path="/f/:tenantId/:token" element={<GiveFeedback />} />
            <Route path="/d/:tenantId/:token" element={<OpenPaper />} />
            <Route element={<Protected />}>
              <Route path="pharmacy/*" element={<PharmacyApp />} />
              <Route element={<Layout />}>
              <Route index element={<Workspace />} />
              <Route path="patients" element={<Patients />} />
              <Route path="patients/:id" element={<PatientDetail />} />
              <Route path="patient-requests" element={<PatientRequests />} />
              <Route path="outside-records" element={<OutsideRequests />} />
              <Route path="appointments" element={<Appointments />} />
              <Route path="cards" element={<Cards />} />
              <Route path="billing" element={<Billing />} />
              <Route path="consult/:appointmentId" element={<Consultation />} />
              <Route path="lab" element={<Lab />} />
              <Route path="radiology" element={<Radiology />} />
              <Route path="records" element={<Records />} />
              <Route path="documents" element={<Documents />} />
              <Route path="queue-display" element={<WaitingScreens />} />
              <Route path="checkin" element={<DeskPage />} />
              <Route path="reports" element={<Reports />} />
              <Route path="insurance" element={<Insurance />} />
              <Route path="insurance/claims/:id" element={<ClaimPage />} />
              <Route path="insurance/companies/:id" element={<CompanyPage />} />
              <Route path="packages" element={<Packages />} />
              <Route path="theatre" element={<Theatre />} />
              <Route path="equipment" element={<Equipment />} />
              <Route path="equipment/:id" element={<AssetPage />} />
              <Route path="waste" element={<Waste />} />
              <Route path="quality" element={<Quality />} />
              <Route path="emergency" element={<Emergency />} />
              <Route path="staff" element={<Workforce />} />
              <Route path="feedback" element={<Feedback />} />
              <Route path="exports" element={<Exports />} />
              <Route path="exports/accounting" element={<Accounting />} />
              <Route path="security" element={<Security />} />
              <Route path="executive" element={<Executive />} />
              <Route path="icu" element={<Icu />} />
              <Route path="icu/:id" element={<IcuChart />} />
              <Route path="ipd" element={<Ipd />} />
              <Route path="ipd/:id" element={<AdmissionDetail />} />
              <Route path="blood" element={<BloodBank />} />
              <Route path="blood/requests/:id" element={<BloodRequest />} />
              <Route path="diet" element={<Diet />} />
              <Route path="ambulance" element={<Ambulance />} />
              <Route path="sterile-supply" element={<SterileSupply />} />
              <Route path="payroll" element={<Payroll />} />
              <Route path="payroll/runs/:id" element={<PayrollRun />} />
              <Route path="payslips" element={<MyPayslips />} />
              <Route path="organization" element={<Organization />} />
              <Route path="tasks" element={<Tasks />} />
              <Route path="audit" element={<Audit />} />
              <Route path="consultations" element={<Tele />} />
              <Route path="messages" element={<Messages />} />
              <Route path="offline-records" element={<OfflineRecords />} />
              <Route path="settings" element={<Settings />} />
              <Route path="*" element={<NotFound />} />
              </Route>
            </Route>
          </Routes>
          </Waiting>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  )
}
