import clsx from 'clsx'

export const formatAbha = (n: string) => n.replace(/[\s-]/g, '').replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, '$1-$2-$3-$4')

/** Only an answer of the national service itself makes an ABHA verified. Its test environment and the development stand-in are named for what they are. */
const SAYS: Record<string, [string, string]> = {
  VERIFIED: ['Verified with ABDM', 'bg-brand-100 text-brand-700'], SANDBOX: ['ABDM sandbox only', 'bg-sky-100 text-sky-800'], TEST: ['TEST, not real', 'bg-red-100 text-red-700'],
}
/** Shown beside every ABHA. Whatever staff type in is unverified until the national gateway confirms it, and the screen must say so. */
export default function AbhaStatus({ status, className }: { status?: string | null; className?: string }) {
  const [label, tone] = SAYS[status ?? ''] ?? ['Not verified', 'bg-amber-100 text-amber-800']
  return <span className={clsx('inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-semibold', tone, className)}>{label}</span>
}
