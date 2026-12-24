import clsx from 'clsx'

export const formatAbha = (n: string) => n.replace(/[\s-]/g, '').replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, '$1-$2-$3-$4')

/** Shown beside every ABHA. Whatever staff type in is unverified until the national gateway confirms it, and the screen must say so. */
export default function AbhaStatus({ status, className }: { status?: string | null; className?: string }) {
  const verified = status === 'VERIFIED'
  return (
    <span className={clsx('inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-semibold', verified ? 'bg-brand-100 text-brand-700' : 'bg-amber-100 text-amber-800', className)}>
      {verified ? 'Verified with ABDM' : 'Not verified'}
    </span>
  )
}
