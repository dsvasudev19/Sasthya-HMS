/** Which permissions open each page. Any one is enough, and an empty list means everyone who is signed in. The menu, the command box and the page itself all read this. */
export const PAGE_NEEDS: Record<string, string[]> = {
  '/': [], '/patients': ['patients:read'], '/patient-requests': ['patients:write'], '/outside-records': ['abdm:external'], '/checkin': ['appointments:write'], '/appointments': ['appointments:read'], '/billing': ['billing:read'], '/packages': ['billing:read'], '/insurance': ['insurance:read'],
  '/executive': ['executive:read'], '/reports': ['reports:read'], '/organization': ['team:manage'], '/tasks': [], '/queue-display': ['settings:write'],
  '/emergency': ['er:read'], '/ipd': ['ipd:read'], '/icu': ['icu:read'], '/theatre': ['ot:read'], '/lab': ['lab:read'], '/radiology': ['radiology:read'], '/records': ['records:read', 'records:mlc'], '/pharmacy': ['pharmacy:read'], '/documents': ['documents:read'],
  '/blood': ['blood:read'], '/diet': ['diet:read', 'diet:serve'], '/ambulance': ['ambulance:read'], '/payroll': ['payroll:read'], '/payslips': [],
  '/equipment': [], '/sterile-supply': ['cssd:read', 'cssd:use'], '/waste': ['waste:read'], '/quality': [],
  '/staff': [], '/feedback': ['feedback:read'], '/exports': ['exports:read'], '/security': [], '/audit': ['audit:read'],
  '/settings': ['team:manage', 'security:manage', 'branches:manage', 'doctors:manage', 'settings:write', 'clinical:safety', 'billing:close', 'abdm:read', 'patients:export', 'offline:manage'],
  '/offline-records': ['offline:use', 'offline:settle'], '/messages': ['messages:read'], '/consultations': ['appointments:read'], '/cards': ['cards:read'], '/consult': ['clinical:read', 'vitals:write'],
}

/** The page a path belongs to. */
export const pageOf = (pathname: string) => (pathname === '/' ? '/' : `/${pathname.split('/')[1]}`)
export const canOpen = (pathname: string, can: (...p: string[]) => boolean) => { const needs = PAGE_NEEDS[pageOf(pathname)]; return !needs || needs.length === 0 || can(...needs) }

export interface Who { can: (...p: string[]) => boolean; hasFeature: (f: string) => boolean; isReadOnly: (f: string) => boolean }
/**
 * Whether a page belongs in somebody's menu, and how. A module the plan leaves out is an offer to the person who can change the plan and does not exist for anyone else;
 * one that still holds records stays open to everyone who worked in it.
 */
export function listedAs(page: { to: string; feature?: string; optional?: boolean }, who: Who): 'open' | 'read-only' | 'upgrade' | null {
  if (!canOpen(page.to, who.can)) return null
  if (!page.feature || who.hasFeature(page.feature)) return 'open'
  if (who.isReadOnly(page.feature)) return 'read-only'
  // An optional module is in no plan, so there is nothing to upgrade to.
  return !page.optional && who.can('subscription:manage') ? 'upgrade' : null
}
