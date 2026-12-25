import { Ambulance, BarChart3, BedDouble, Biohazard, Building, Building2, CalendarCheck, CheckSquare, ClipboardCheck, ClipboardList, Download, Droplet, FileText, FlaskConical, FolderArchive, Gauge, HeartPulse, Inbox, Landmark, LayoutGrid, Lock, MessageCircle, Package, Pill, Radiation, Receipt, ReceiptIndianRupee, ScanLine, Scissors, Settings as SettingsIcon, Shield, ShieldCheck, Siren, Star, Tv, UserCog, Users, UtensilsCrossed, Video, WalletCards, WifiOff, Wrench } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { useAuth } from '../auth'
import { listedAs } from './access'
import { viewsFor } from './workspace'

export interface Page { to: string; label: string; icon: ReactNode; feature?: string; /** Other words people look for it by. */ words?: string; /** Reached from the person's own menu and by searching, not from the side. */ aside?: boolean; /** Only for a hospital with more than one branch. */ group?: boolean; /** In no plan (OPTIONAL_FEATURES): never offered where it is off. */ optional?: boolean }
/** What a pharmacy on its own uses outside its own workspace. */
export const PHARMACY_PAGES = ['/staff', '/settings', '/security', '/offline-records']
/** Every page of the app, once. The menu and the search box are both made from this list, so a page cannot be in one and missing from the other. */
const GROUPS: { title: string; items: Page[] }[] = [
  { title: 'Front office', items: [
    { to: '/', label: 'Today', icon: <LayoutGrid size={18} />, words: 'workspace dashboard home' },
    { to: '/checkin', label: 'Front desk', icon: <ScanLine size={18} />, words: 'check in walk-in arrival reception token register' },
    { to: '/appointments', label: 'Appointments', icon: <CalendarCheck size={18} />, words: 'calendar booking visits queue' },
    { to: '/patients', label: 'Patients', icon: <Users size={18} />, words: 'register records' },
    { to: '/consultations', label: 'Video visits', icon: <Video size={18} />, feature: 'tele', words: 'tele consultation online call' },
    { to: '/patient-requests', label: 'Patient requests', icon: <Inbox size={18} />, words: 'app family correction' },
    { to: '/tasks', label: 'Tasks', icon: <CheckSquare size={18} />, feature: 'tasks', words: 'follow-up to do' },
  ] },
  { title: 'Care', items: [
    { to: '/emergency', label: 'Emergency', icon: <Siren size={18} />, feature: 'emergency', words: 'er casualty triage' },
    { to: '/ipd', label: 'Inpatients', icon: <BedDouble size={18} />, feature: 'ipd', words: 'ipd wards beds admission discharge' },
    { to: '/icu', label: 'Intensive care', icon: <HeartPulse size={18} />, feature: 'icu', optional: true, words: 'icu ccu critical ventilator monitor flowsheet sofa infusion' },
    { to: '/theatre', label: 'Operation theatre', icon: <Scissors size={18} />, feature: 'ot', words: 'ot surgery operation' },
    { to: '/lab', label: 'Laboratory', icon: <FlaskConical size={18} />, feature: 'lab', words: 'tests samples results reports' },
    { to: '/radiology', label: 'Radiology', icon: <Radiation size={18} />, feature: 'radiology', optional: true, words: 'scan x-ray ct mri ultrasound images report form f' },
    { to: '/blood', label: 'Blood bank', icon: <Droplet size={18} />, feature: 'blood_bank', optional: true, words: 'transfusion donors cross-match bags' },
    { to: '/pharmacy', label: 'Pharmacy', icon: <Pill size={18} />, feature: 'pharmacy', words: 'medicines stock counter' },
    { to: '/documents', label: 'Documents', icon: <FileText size={18} />, feature: 'documents', words: 'files scans papers' },
    { to: '/outside-records', label: 'Outside records', icon: <Building size={18} />, feature: 'abdm', optional: true, words: 'abdm abha other hospitals consent requests' },
    { to: '/records', label: 'Medical records', icon: <FolderArchive size={18} />, feature: 'records', optional: true, words: 'mrd case files coding icd births deaths medico-legal mlc copies statistics' },
  ] },
  { title: 'Hospital services', items: [
    { to: '/diet', label: 'Diet', icon: <UtensilsCrossed size={18} />, feature: 'diet', optional: true, words: 'kitchen meals food nil by mouth nbm' },
    { to: '/ambulance', label: 'Ambulance', icon: <Ambulance size={18} />, feature: 'ambulance', optional: true, words: 'vehicle driver trip call' },
    { to: '/equipment', label: 'Equipment', icon: <Wrench size={18} />, feature: 'equipment', optional: true, words: 'machines assets maintenance calibration breakdown repair biomedical' },
    { to: '/sterile-supply', label: 'Sterile supply', icon: <ShieldCheck size={18} />, feature: 'cssd', optional: true, words: 'cssd autoclave instrument sets recall implants' },
    { to: '/waste', label: 'Biomedical waste', icon: <Biohazard size={18} />, feature: 'waste', optional: true, words: 'bmw bags hand-over accidents needle form iv' },
  ] },
  { title: 'Money', items: [
    { to: '/billing', label: 'Billing', icon: <Receipt size={18} />, words: 'bills invoices payments collections refund day close' },
    { to: '/packages', label: 'Packages', icon: <Package size={18} />, words: 'health check procedure' },
    { to: '/cards', label: 'Health cards', icon: <ClipboardList size={18} />, feature: 'cards', words: 'membership family card' },
    { to: '/insurance', label: 'Insurance', icon: <Landmark size={18} />, feature: 'insurance', words: 'claims tpa company corporate' },
  ] },
  { title: 'Management', items: [
    { to: '/executive', label: 'Overview', icon: <Gauge size={18} />, feature: 'reports', words: 'chairman performance month' },
    { to: '/reports', label: 'Reports', icon: <BarChart3 size={18} />, feature: 'reports', words: 'analytics figures' },
    { to: '/exports', label: 'Exports', icon: <Download size={18} />, feature: 'reports', words: 'download spreadsheet excel gst' },
    { to: '/quality', label: 'Quality and incidents', icon: <ClipboardCheck size={18} />, feature: 'quality', optional: true, words: 'incident near miss fall error audit committee policy sop indicators safety report' },
    { to: '/staff', label: 'Staff', icon: <UserCog size={18} />, words: 'people team access roles sign-ins roster attendance leave shifts payouts' },
    { to: '/payroll', label: 'Payroll', icon: <WalletCards size={18} />, feature: 'payroll', optional: true, words: 'salary wages pf esi tds' },
    { to: '/messages', label: 'Messages', icon: <MessageCircle size={18} />, feature: 'messaging', words: 'sms texts reminders' },
    { to: '/feedback', label: 'Feedback', icon: <Star size={18} />, feature: 'feedback', words: 'ratings' },
    { to: '/queue-display', label: 'Waiting-room screens', icon: <Tv size={18} />, words: 'tv queue token display' },
    { to: '/organization', label: 'Branches', icon: <Building2 size={18} />, words: 'organization compare branches side by side', group: true },
    { to: '/audit', label: 'Audit trail', icon: <Shield size={18} />, words: 'log history who' },
    { to: '/settings', label: 'Settings', icon: <SettingsIcon size={18} />, words: 'hospital profile logo doctors hours price list gst branches licence safety plan subscription' },
    { to: '/payslips', label: 'My payslips', icon: <ReceiptIndianRupee size={18} />, feature: 'payroll', optional: true, words: 'salary slip', aside: true },
    { to: '/offline-records', label: 'Records from an internet cut', icon: <WifiOff size={18} />, words: 'offline provisional off- sync settle conflicts', aside: true },
    { to: '/security', label: 'My sign-in', icon: <Lock size={18} />, words: 'password security two-step devices sessions', aside: true },
  ] },
]
export const PAGES = GROUPS.flatMap((g) => g.items)
/** The module a page belongs to. */
export const featureOf = (pathname: string) => PAGES.find((i) => i.feature && (pathname === i.to || pathname.startsWith(`${i.to}/`)))?.feature

export type Listed = Page & { as: 'open' | 'read-only' | 'upgrade' }
/** The pages of one person: what their role opens, in the words that fit what they find there. */
export function useMenu(): { title: string; items: Listed[] }[] {
  const { me, can, hasFeature, isReadOnly } = useAuth()
  return useMemo(() => {
    const pharmacyOnly = me?.tenant.kind === 'PHARMACY', deskIsHome = viewsFor({ roles: me?.user.roles ?? [], can, has: hasFeature })[0] === 'desk'
    return GROUPS.map((g) => ({
      title: g.title,
      items: g.items.flatMap((i): Listed[] => {
        if (pharmacyOnly && !PHARMACY_PAGES.includes(i.to)) return []
        if (i.group && (me?.branches.length ?? 0) < 2) return []
        // People and their access are always there. Someone without them only comes here for duty and leave, which the plan may not include.
        if (i.to === '/staff' && !can('team:manage', 'policies:manage') && !hasFeature('workforce') && !isReadOnly('workforce')) return []
        if (i.to === '/checkin' && deskIsHome) return [] // it is their first page already
        const as = listedAs(i, { can, hasFeature, isReadOnly })
        if (!as) return []
        // Without the right to plan rosters, the staff page holds a person's own shifts and leave.
        return [{ ...i, as, ...(i.to === '/staff' && !can('roster:read', 'team:manage', 'policies:manage') ? { label: 'My shifts and leave' } : i.to === '/' && deskIsHome ? { label: 'Front desk', icon: <ScanLine size={18} /> } : {}) }]
      }),
    })).filter((g) => g.items.length > 0)
  }, [me, can, hasFeature, isReadOnly])
}
