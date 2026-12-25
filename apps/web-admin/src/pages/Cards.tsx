import { Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAuth } from '../auth'
import CardDetailModal from '../components/CardDetailModal'
import IssueCardModal from '../components/IssueCardModal'
import { Empty, LoadError, Loading, Pill } from '../components/States'
import { Button, PageHeader, rowCls, SearchBox, Table, Toolbar } from '../components/ui'
import { fmtDate } from '../lib/format'
import { useOlder } from '../lib/older'
import type { CardDetail, CardListRow } from '../lib/types'

const DAY = 86_400_000
/** Where a card stands: a plan that ends within 30 days is worth a word at the desk. */
const standing = (ends: string | null, now = Date.now()) => { const left = ends ? new Date(ends).getTime() - now : -1; return !ends ? { label: 'Not paid yet', cls: 'bg-amber-100 text-amber-800' } : left < 0 ? { label: 'Plan ended', cls: 'bg-red-100 text-red-700' } : left < 30 * DAY ? { label: 'Ends soon', cls: 'bg-amber-100 text-amber-800' } : { label: 'Active', cls: 'bg-brand-100 text-brand-800' } }

export default function Cards() {
  const { can, canStart } = useAuth()
  const [text, setText] = useState(''), [q, setQ] = useState(''), [issuing, setIssuing] = useState(false), [open, setOpen] = useState<{ id: string; initial?: CardDetail } | null>(null)
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 250); return () => clearTimeout(t) }, [text])
  const { data = [], isLoading, error, refetch, older } = useOlder<CardListRow & { createdAt: string }>(['cards', q], `/cards${q ? `?q=${encodeURIComponent(q)}` : ''}`, 50)
  return (
    <div className="pb-6">
      <PageHeader title="Health cards" sub="Yearly plans that cover a number of visits for a patient or a family.">
        {can('cards:write') && <Button disabled={!canStart()} onClick={() => setIssuing(true)}><Plus size={16} /> Issue a card</Button>}
      </PageHeader>
      <Toolbar><SearchBox value={text} onChange={setText} label="Search by card number, owner or phone" placeholder="Card number, owner or phone" className="w-full sm:w-96" /></Toolbar>
      {error ? <LoadError error={error} retry={() => void refetch()} what="The cards" /> : (
        <Table label="Health cards" minWidth={680} head={['Card', 'Owner', 'Plan', { label: 'Members', right: true }, 'Valid until', 'Status']} empty={isLoading ? <Loading /> : data.length === 0 && <Empty>{q ? `No card matches “${q}”.` : 'No card has been issued yet.'}</Empty>}>
          {data.map((c) => { const s = standing(c.planEndsAt); return (
            <tr key={c.id} className={rowCls} onClick={() => setOpen({ id: c.id })}>
              <td><button type="button" onClick={(e) => { e.stopPropagation(); setOpen({ id: c.id }) }} className="rounded font-semibold outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{c.cardNo}</button></td>
              <td>{c.owner.fullName}</td><td className="text-muted">{c.plan.type === 'FAMILY' ? 'Family' : 'One person'}</td>
              <td className="text-right tabular-nums text-muted">{c.members.length} of {c.plan.maxMembers}</td><td className="text-muted">{c.planEndsAt ? fmtDate(c.planEndsAt) : '-'}</td>
              <td><Pill className={s.cls}>{s.label}</Pill></td>
            </tr>
          ) })}
        </Table>
      )}
      {older}
      {issuing && <IssueCardModal onClose={() => setIssuing(false)} onIssued={(c) => { setIssuing(false); setOpen({ id: c.id, initial: c }) }} />}
      {open && <CardDetailModal cardId={open.id} initial={open.initial} onClose={() => setOpen(null)} />}
    </div>
  )
}
