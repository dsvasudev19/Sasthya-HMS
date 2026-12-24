/** Which permissions open each page. Any one is enough, and an empty list means everyone who is signed in. The menu, the command box and the page itself all read this. */
export const PAGE_NEEDS: Record<string, string[]> = {
  '/': [], '/patients': ['patients:read'], '/patient-requests': ['patients:write'], '/checkin': ['appointments:write'], '/appointments': ['appointments:read'], '/billing': ['billing:read'], '/packages': ['billing:read'], '/insurance': ['insurance:read'],
  '/executive': ['executive:read'], '/reports': ['reports:read'], '/organization': ['team:manage'], '/tasks': [],
  '/emergency': ['er:read'], '/ipd': ['ipd:read'], '/theatre': ['ot:read'], '/lab': ['lab:read'], '/pharmacy': ['pharmacy:read'], '/documents': ['documents:read'],
  '/blood': ['blood:read'], '/diet': ['diet:read', 'diet:serve'], '/ambulance': ['ambulance:read'], '/payroll': ['payroll:read'], '/payslips': [],
  '/staff': [], '/feedback': ['feedback:read'], '/exports': ['exports:read'], '/security': [], '/audit': ['audit:read'],
  '/settings': ['team:manage', 'policies:manage', 'branches:manage', 'doctors:manage', 'settings:write', 'clinical:safety', 'billing:close', 'abdm:read', 'patients:export'],
  '/messages': ['messages:read'], '/consultations': ['appointments:read'], '/cards': ['cards:read'], '/consult': ['clinical:read', 'vitals:write'],
}

/** The page a path belongs to. */
export const pageOf = (pathname: string) => (pathname === '/' ? '/' : `/${pathname.split('/')[1]}`)
export const canOpen = (pathname: string, can: (...p: string[]) => boolean) => { const needs = PAGE_NEEDS[pageOf(pathname)]; return !needs || needs.length === 0 || can(...needs) }
