import { useLocation } from 'react-router-dom'

export default function Soon() {
  const { pathname } = useLocation()
  return (
    <div className="grid place-items-center py-24 text-center">
      <h1 className="text-2xl font-semibold">There is no page here</h1>
      <p className="mt-2 max-w-sm text-sm text-muted">Nothing opens at {pathname}. Choose a page from the menu, or press Ctrl K to search.</p>
    </div>
  )
}
