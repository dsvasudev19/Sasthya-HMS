import { Compass } from 'lucide-react'
import ButtonLink from '../components/ButtonLink'

/** An address that leads nowhere: an old bookmark, or a link that was cut short. */
export default function NotFound() {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <Compass className="mx-auto mb-3 text-muted" size={28} aria-hidden />
      <h1 className="text-lg font-semibold">There is no page at this address</h1>
      <p className="mt-2 text-sm text-muted">The link may be old, or part of it may be missing. Press Ctrl K to search for a patient, a bill or a page.</p>
      <ButtonLink to="/" className="mt-5">Go to your first page</ButtonLink>
    </div>
  )
}
