import { ConfirmModal, Empty, Load, Pill, Problem, Table, toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Button, Field, inputCls } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, fmtTime } from '../../lib/format'
import { usePaged } from '../../lib/paged'
import { check, look, prepare, supported, useOffline } from '../../offline/engine'
import { printHtml, testPaper } from '../../offline/papers'

interface Row { id: string; code: string; label: string; branch: { name: string }; by: string | null; createdAt: string; lastContactAt: string | null; waiting: number; endedAt: string | null; people: { name: string | null; lastFilledAt: string | null }[] }
const at = (iso: string | null) => (iso ? `${fmtDate(iso)}, ${fmtTime(iso)}` : 'Never')

/** Whether the hospital uses it at all, this computer, and every computer that is kept ready. */
export default function InternetCuts() {
  const qc = useQueryClient(), { branch } = useAuth(), o = useOffline()
  const settings = useQuery({ queryKey: ['offline-settings'], queryFn: () => api<{ on: boolean; hours: number }>('/offline/settings') }), list = usePaged<Row>(['offline-computers', branch?.id], '/offline/computers')
  const save = useMutation({ mutationFn: (s: { on: boolean; hours: number }) => api('/offline/settings', { method: 'PUT', body: JSON.stringify(s) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['offline-settings'] }); toast('Saved') } })
  const [label, setLabel] = useState(''), [ending, setEnding] = useState<Row | null>(null), [off, setOff] = useState(false)
  const add = useMutation({ mutationFn: () => prepare(label.trim()), onSuccess: () => { setLabel(''); void qc.invalidateQueries({ queryKey: ['offline-computers'] }); toast('This computer is kept ready') } })
  const s = settings.data
  if (!s) return <Load q={settings} what="The settings for internet cuts" />
  return (
    <div className="max-w-5xl space-y-6">
      <section className="space-y-4 rounded-2xl p-5 ring-1 ring-line">
        <div className="flex flex-wrap items-start justify-between gap-4"><div className="max-w-2xl"><h2 className="font-semibold">Work through an internet cut <Pill className={s.on ? 'ml-1 bg-brand-100 text-brand-700' : 'ml-1 bg-slate-100 text-slate-700'}>{s.on ? 'On' : 'Off'}</Pill></h2><p className="mt-1 text-sm text-muted">On the computers you choose, new patients, arrivals with the fee, vitals and medicine sales go on without a connection, on provisional papers. Today's list and the stock of the branch are then stored on that computer, sealed, and open only with a person's PIN. Choose computers that stay in the hospital.</p></div>
          <Button variant={s.on ? 'ghost' : 'primary'} disabled={save.isPending} onClick={() => (s.on ? setOff(true) : save.mutate({ ...s, on: true }))}>{s.on ? 'Switch off' : 'Switch on'}</Button></div>
        {s.on && <Field label="Remove the stored lists after this long without contact" className="max-w-sm"><Select ariaLabel="Remove the stored lists after this long without contact" value={String(s.hours)} disabled={save.isPending} onChange={(v) => save.mutate({ ...s, hours: Number(v) })} options={[...new Set([8, 12, 24, 48, 72, s.hours])].sort((a, b) => a - b).map((h) => ({ value: String(h), label: `${h} hours` }))} /></Field>}
        <Problem error={save.error as Error | null} />
        <p className="text-sm"><Link to="/offline-records" className="font-semibold text-brand-700 underline underline-offset-2">Records from internet cuts</Link> shows what came in, and what needs a decision.</p>
      </section>

      {s.on && <section className="space-y-3 rounded-2xl p-5 ring-1 ring-line"><h2 className="font-semibold">This computer</h2>
        {!supported() ? <p className="text-sm">This browser cannot do it here. Use an up-to-date Chrome or Edge, on the hospital's https address, and not in a private window.</p>
          : o.ready ? <><p className="text-sm">Kept ready as <b>{o.computer?.label}</b>. Its provisional numbers begin with <b>OFF-{o.computer?.code}</b>. Everyone who should be able to work here in a cut sets their own PIN, at the top of the page.</p></>
            : !branch ? <p className="text-sm">Choose the branch this computer stands in first.</p>
              : <form className="flex flex-wrap items-end gap-3" onSubmit={(e: FormEvent) => { e.preventDefault(); if (label.trim().length > 1) add.mutate() }}><Field label={`Name of this computer in ${branch.name}`} className="min-w-64 flex-1"><input className={inputCls} value={label} maxLength={60} placeholder="Front desk 1" onChange={(e) => setLabel(e.target.value)} /></Field><Button disabled={add.isPending || label.trim().length < 2}>{add.isPending ? 'Getting ready…' : 'Keep this computer ready for an internet cut'}</Button></form>}
        <Problem error={add.error as Error | null} />
        <Button variant="ghost" size="sm" onClick={() => printHtml(testPaper(o.computer?.label ?? 'This computer'))}>Test print of a provisional paper</Button>
      </section>}

      <section className="space-y-3"><h2 className="font-semibold">Computers kept ready</h2>
        {!list.data ? <Load q={list} what="The list of computers" /> : (
          <Table label="Computers kept ready" minWidth={820} head={['Computer', 'Branch', 'People with lists', 'Last contact', { label: 'Waiting there', right: true }, { label: '', sr: 'Take off the list' }]} empty={list.data.total ? undefined : <Empty>No computer is kept ready yet. Open this page on the computer itself to add it.</Empty>}>
            {list.data.rows.map((c) => <tr key={c.id} className={c.endedAt ? 'text-muted' : ''}><td><b>{c.label}</b><span className="block text-xs text-muted">OFF-{c.code} · added by {c.by ?? 'somebody'} on {fmtDate(c.createdAt)}</span></td><td>{c.branch.name}</td><td>{c.people.map((p) => p.name).filter(Boolean).join(', ') || 'Nobody yet'}</td><td>{at(c.lastContactAt)}</td><td className="text-right tabular-nums">{c.waiting}</td>
              <td className="text-right">{c.endedAt ? `Off the list since ${fmtDate(c.endedAt)}` : <Button size="sm" variant="ghost" className="!text-red-600" onClick={() => setEnding(c)}>Take off the list<span className="sr-only">: {c.label}</span></Button>}</td></tr>)}
          </Table>)}
        {list.pager}
      </section>
      {ending && <ConfirmModal title={`Take ${ending.label} off the list?`} action="Take off the list" danger onClose={() => setEnding(null)} onConfirm={async () => { await api(`/offline/computers/${ending.id}`, { method: 'DELETE' }); await qc.invalidateQueries({ queryKey: ['offline-computers'] }); await check(); await look() }}><p>It gets nothing more, and removes what it holds the next time it has a connection. A computer that was stolen removes the lists by itself after {s.hours} hours, and they open only with a PIN.</p><p>Records that were entered there and not sent yet still arrive, for somebody to decide.</p></ConfirmModal>}
      {off && <ConfirmModal title="Switch it off for the whole hospital?" action="Switch off" danger onClose={() => setOff(false)} onConfirm={async () => { await save.mutateAsync({ ...s, on: false }) }}><p>Every computer removes its stored lists at its next contact. Records that still wait there are sent when the person who entered them is signed in.</p></ConfirmModal>}
    </div>
  )
}
