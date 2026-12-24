import { BarChart3, BedDouble, Building2, CalendarCheck, CheckSquare, ClipboardList, Download, FileText, FlaskConical, Gauge, Inbox, Landmark, LayoutGrid, Lock, MessageCircle, Package, Pill, Receipt, ScanLine, Scissors, Settings as SettingsIcon, Shield, Siren, Star, Tv, UserCog, Users, Video } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { useAuth } from '../auth'
import { listedAs } from './access'
import { viewsFor } from './workspace'

export interface Page { to: string; label: string; icon: ReactNode; feature?: string; /** Other words people look for it by. */ words?: string; /** Reached from the person's own menu and by searching, not from the side. */ aside?: boolean }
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
    { to: '/theatre', label: 'Operation theatre', icon: <Scissors size={18} />, feature: 'ot', words: 'ot surgery operation' },
    { to: '/lab', label: 'Laboratory', icon: <FlaskConical size={18} />, feature: 'lab', words: 'tests samples results reports' },
    { to: '/pharmacy', label: 'Pharmacy', icon: <Pill size={18} />, feature: 'pharmacy', words: 'medicines stock counter' },
    { to: '/documents', label: 'Documents', icon: <FileText size={18} />, feature: 'documents', words: 'files scans papers' },
  ] },
  { title: 'Money', items: [
    { to: '/billing', label: 'Billing', icon: <Receipt size={18} />, words: 'bills invoices payments collections refund day close' },
    { to: '/packages', label: 'Packages', icon: <Package size={18} />, words: 'health check procedure' },
    { to: '/cards', label: 'Health cards', icon: <ClipboardList size={18} />, words: 'membership family card' },
    { to: '/insurance', label: 'Insurance', icon: <Landmark size={18} />, feature: 'insurance', words: 'claims tpa company corporate' },
  ] },
  { title: 'Management', items: [
    { to: '/executive', label: 'Overview', icon: <Gauge size={18} />, feature: 'reports', words: 'chairman performance month' },
    { to: '/reports', label: 'Reports', icon: <BarChart3 size={18} />, feature: 'reports', words: 'analytics figures' },
    { to: '/exports', label: 'Exports', icon: <Download size={18} />, feature: 'reports', words: 'download spreadsheet excel gst' },
    { to: '/staff', label: 'Staff', icon: <UserCog size={18} />, feature: 'workforce', words: 'roster attendance leave shifts payouts' },
    { to: '/messages', label: 'Messages', icon: <MessageCircle size={18} />, feature: 'messaging', words: 'sms whatsapp reminders' },
    { to: '/feedback', label: 'Feedback', icon: <Star size={18} />, feature: 'feedback', words: 'ratings' },
    { to: '/queue-display', label: 'Waiting-room screens', icon: <Tv size={18} />, words: 'tv queue token display' },
    { to: '/organization', label: 'Organization', icon: <Building2 size={18} />, words: 'people access seats' },
    { to: '/audit', label: 'Audit trail', icon: <Shield size={18} />, words: 'log history who' },
    { to: '/settings', label: 'Settings', icon: <SettingsIcon size={18} />, words: 'profile doctors price list branches roles plan subscription' },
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
        if (pharmacyOnly && i.to !== '/settings' && i.to !== '/security') return []
        if (i.to === '/checkin' && deskIsHome) return [] // it is their first page already
        const as = listedAs(i, { can, hasFeature, isReadOnly })
        if (!as) return []
        // Without the right to plan rosters, the staff page holds a person's own shifts and leave.
        return [{ ...i, as, ...(i.to === '/staff' && !can('roster:read') ? { label: 'My shifts and leave' } : i.to === '/' && deskIsHome ? { label: 'Front desk', icon: <ScanLine size={18} /> } : {}) }]
      }),
    })).filter((g) => g.items.length > 0)
  }, [me, can, hasFeature, isReadOnly])
}
