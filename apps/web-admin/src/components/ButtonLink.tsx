import { buttonCls } from '@hms/ui-web'
import { Link, type LinkProps } from 'react-router-dom'

/** A link that looks like a button: it goes to another page, so it can be opened in a new tab and is read out as a link. */
export default function ButtonLink({ variant, size, className, ...p }: LinkProps & Parameters<typeof buttonCls>[0]) {
  return <Link {...p} className={buttonCls({ variant, size }, className)} />
}
