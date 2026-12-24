import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Eye, FileUp, Plus } from 'lucide-react'
import { useRef, useState } from 'react'
import { useAuth } from '../../auth'
import { Empty, Load, MoneyInput, Notice, Problem, toPaise } from '../../components/States'
import { Button, Field, inputCls, Modal, numCls, RowMenu, SearchBox, Table, toast } from '../../components/ui'
import { api, downloadFile } from '../../lib/api'
import { parseCsv } from '../../lib/csv'
import { fmtDate, fmtTime, rupees } from '../../lib/format'
import type { Payer } from '../../lib/payers'

interface Pack { id: string; code: string; name: string; specialty: string | null; ratePaise: number; active: boolean }
interface List { total: number; packages: Pack[] }
interface Row { code: string; name: string; specialty?: string; ratePaise: number }
const COLS: Record<keyof Row, RegExp> = { code: /code/i, name: /name|procedure|description/i, specialty: /special/i, ratePaise: /rate|amount|price/i }

/** Reads the hospital's own file: code, name, rate, and the speciality where there is one. Every row that does not fit is named. */
export function readPackages(table: string[][]): { rows: Row[]; bad: { row: number; why: string }[] } {
  const head = table[0] ?? [], at = Object.fromEntries(Object.entries(COLS).map(([k, re]) => [k, head.findIndex((h, i) => re.test(h) && !(k === 'name' && COLS.code.test(h) && !/name/i.test(h)) && i >= 0)])) as Record<keyof Row, number>
  for (const k of ['code', 'name', 'ratePaise'] as const) if (at[k] < 0) throw new Error(`There is no column for the ${k === 'ratePaise' ? 'rate' : k}. The first row must name the columns: code, name, rate, speciality.`)
  const rows: Row[] = [], bad: { row: number; why: string }[] = [], seen = new Map<string, number>()
  table.slice(1).forEach((r, n) => {
    const get = (k: keyof Row) => (at[k] < 0 ? '' : r[at[k]] ?? '').trim(), code = get('code').toUpperCase(), name = get('name'), money = get('ratePaise').replace(/[₹,\s]|^rs\.?/gi, ''), row = n + 2
    if (!code && !name && !money) return
    const ratePaise = /^\d+(\.\d{1,2})?$/.test(money) ? Math.round(Number(money) * 100) : 0
    const why = !code ? 'no code' : name.length < 2 ? 'no name' : ratePaise < 1 ? `“${get('ratePaise') || 'empty'}” is not a rate` : seen.has(code) ? `code ${code} is also in row ${seen.get(code)}` : null
    if (why) { bad.push({ row, why }); return }
    seen.set(code, row); rows.push({ code, name, ratePaise, ...(get('specialty') ? { specialty: get('specialty') } : {}) })
  })
  return { rows, bad }
}

function Import({ payer, onClose }: { payer: Payer; onClose: () => void }) {
  const qc = useQueryClient(), pick = useRef<HTMLInputElement>(null)
  const [read, setRead] = useState<ReturnType<typeof readPackages> | null>(null), [err, setErr] = useState<string | null>(null), [name, setName] = useState(''), [replace, setReplace] = useState(false)
  const load = async (f?: File) => { if (!f) return; setErr(null); setRead(null); setName(f.name); try { const t = parseCsv(await f.text()); if (t.length < 2) throw new Error('The file has no rows under the header.'); setRead(readPackages(t)) } catch (e) { setErr((e as Error).message) } }
  const save = useMutation({ mutationFn: () => api<{ added: number; changed: number; switchedOff: number }>(`/insurance/payers/${payer.id}/packages/import`, { method: 'POST', body: JSON.stringify({ rows: read!.rows, replace }) }), onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['scheme-packages'] }); toast(`${r.added} added, ${r.changed} changed${r.switchedOff ? `, ${r.switchedOff} switched off` : ''}`); onClose() } })
  return (
    <Modal title={`Bring in the packages of ${payer.name}`} onClose={onClose} size="lg" dirty={!!read}>
      <div className="space-y-4 text-sm">
        <p className="text-muted">Use the list your scheme gave your hospital, saved as a CSV file with the columns code, name, rate (in rupees) and, if you like, speciality. We deliver no list. A code that is here already gets the new name and rate; claims keep the rate they were made with.</p>
        <Button onClick={() => pick.current?.click()}><FileUp size={15} /> {name ? 'Choose another file' : 'Choose CSV file'}</Button><input ref={pick} type="file" accept=".csv,text/csv" className="hidden" aria-label="CSV file" onChange={(e) => { void load(e.target.files?.[0]); e.target.value = '' }} />
        {err && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-red-700">{err}</p>}
        {read && <>
          <p role="status"><b className="font-semibold">{read.rows.length}</b> package{read.rows.length === 1 ? '' : 's'} read from {name}.{read.rows[0] && <span className="text-muted"> The first: {read.rows[0].code}, {read.rows[0].name}, {rupees(read.rows[0].ratePaise)}.</span>}</p>
          {read.bad.length > 0 && <Notice title={`${read.bad.length} row${read.bad.length === 1 ? '' : 's'} left out`}><ul>{read.bad.slice(0, 8).map((b) => <li key={b.row}>Row {b.row}: {b.why}</li>)}{read.bad.length > 8 && <li>and {read.bad.length - 8} more</li>}</ul></Notice>}
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 size-4" checked={replace} onChange={(e) => setReplace(e.target.checked)} /><span>This is the whole list. Switch off packages that are not in it.</span></label>
          {replace && read.bad.length > 0 && <p className="text-amber-800">Rows left out count as not in the list. Correct the file first if those packages are still in use.</p>}
        </>}
        <Problem error={save.error} />
        <Button className="w-full" disabled={!read?.rows.length || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Bringing in…' : 'Bring them in'}</Button>
      </div>
    </Modal>
  )
}

const usePackages = (payerId: string, q: string, all = false) => useQuery({ queryKey: ['scheme-packages', payerId, q, all], queryFn: () => api<List>(`/insurance/payers/${payerId}/packages?${new URLSearchParams({ ...(q ? { q } : {}), ...(all ? { all: 'true' } : {}) })}`), placeholderData: (d) => d })

export function PackageList({ payer, onClose }: { payer: Payer; onClose: () => void }) {
  const { can } = useAuth(), [q, setQ] = useState(''), [bring, setBring] = useState(false), list = usePackages(payer.id, q.trim(), true)
  const add = can('insurance:manage') ? <Button size="sm" onClick={() => setBring(true)}><FileUp size={15} /> Bring in a list</Button> : undefined
  return (
    <Modal title={`Packages of ${payer.name}`} onClose={onClose} size="xl" dirty={false}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2"><SearchBox label="Find a package" placeholder="Code, name or speciality" value={q} onChange={setQ} className="mr-auto w-72 max-sm:w-full" /><Button size="sm" variant="ghost" onClick={() => void downloadFile(`/insurance/scheme-claims.csv?payerId=${payer.id}`, 'scheme-claims.csv').catch((e: Error) => toast(e.message, 'bad'))}>Claims as a spreadsheet</Button>{add}</div>
        <Load q={list} what="The packages">{(d) => <Table label="Packages" minWidth={560} head={['Code', 'Package', 'Speciality', { label: 'Rate', right: true }]} empty={d.packages.length === 0 && <Empty>{q ? 'No package matches.' : 'No packages yet. Bring in the list your scheme gave you.'}</Empty>}>{d.packages.map((p) => <tr key={p.id} className={p.active ? '' : 'text-muted'}><td className="font-semibold">{p.code}</td><td>{p.name}{!p.active && ' (switched off)'}</td><td>{p.specialty ?? '-'}</td><td className={numCls}>{rupees(p.ratePaise)}</td></tr>)}</Table>}</Load>
        {(list.data?.total ?? 0) > 200 && <p className="text-xs text-muted">The first 200 of {list.data!.total.toLocaleString('en-IN')}. Search to find the others.</p>}
      </div>
      {bring && <Import payer={payer} onClose={() => setBring(false)} />}
    </Modal>
  )
}

function AddPackage({ claimId, payerId, onClose }: { claimId: string; payerId: string; onClose: () => void }) {
  const done = useDone(claimId), [q, setQ] = useState(''), list = usePackages(payerId, q.trim())
  const add = useMutation({ mutationFn: (packageId: string) => api(`/insurance/claims/${claimId}/packages`, { method: 'POST', body: JSON.stringify({ packageId }) }), onSuccess: () => { done('Package added'); onClose() } })
  return (
    <Modal title="Add a package" onClose={onClose} size="lg" dirty={false}><div className="space-y-3">
      <SearchBox label="Find a package" placeholder="Code or name" value={q} onChange={setQ} />
      <Problem error={add.error} />
      <Load q={list} what="The packages">{(d) => d.packages.length === 0 ? <Empty>{q ? 'No package matches.' : 'This scheme has no packages here yet. Bring in its list under Insurers.'}</Empty> : <ul className="max-h-96 divide-y divide-line overflow-y-auto">{d.packages.map((p) => <li key={p.id}><button type="button" disabled={add.isPending} onClick={() => add.mutate(p.id)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left text-sm outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200"><b className="w-24 shrink-0 font-semibold">{p.code}</b><span className="min-w-0 flex-1">{p.name}</span><span className="tabular-nums">{rupees(p.ratePaise)}</span></button></li>)}</ul>}</Load>
    </div></Modal>
  )
}
const useDone = (claimId: string) => { const qc = useQueryClient(); return (said: string) => { for (const k of [['scheme', claimId], ['claim', claimId], ['claims']]) void qc.invalidateQueries({ queryKey: k }); toast(said) } }

function Allow({ claimId, onClose }: { claimId: string; onClose: () => void }) {
  const done = useDone(claimId), [f, setF] = useState({ amount: '', reason: '' })
  const save = useMutation({ mutationFn: () => api(`/insurance/claims/${claimId}/patient-charges`, { method: 'POST', body: JSON.stringify({ amountPaise: toPaise(f.amount), reason: f.reason }) }), onSuccess: () => { done('Allowed'); onClose() } })
  return (
    <Modal title="Let the patient be charged" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <p className="text-sm text-muted">Only for something the package does not cover. Your name, the amount and the reason stay on this claim, and the counter can then take up to this amount.</p>
      <Field label="Amount (₹)" required><MoneyInput autoFocus value={f.amount} onChange={(amount) => setF({ ...f, amount })} /></Field>
      <Field label="What it is for, and why the package does not cover it" required><textarea className={inputCls} rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      <Problem error={save.error} /><Button type="submit" className="w-full" disabled={toPaise(f.amount) <= 0 || f.reason.trim().length < 5 || save.isPending}>{save.isPending ? 'Saving…' : 'Allow it'}</Button>
    </form></Modal>
  )
}
function Remove({ claimId, p, onClose }: { claimId: string; p: { id: string; code: string }; onClose: () => void }) {
  const done = useDone(claimId), [reason, setReason] = useState('')
  const go = useMutation({ mutationFn: () => api(`/insurance/claims/${claimId}/packages/${p.id}/remove`, { method: 'POST', body: JSON.stringify({ reason }) }), onSuccess: () => { done(`${p.code} taken off`); onClose() } })
  return <Modal title={`Take ${p.code} off this claim`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); go.mutate() }}><Field label="Why" required><input autoFocus className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} /></Field><Problem error={go.error} /><Button type="submit" variant="danger" className="w-full" disabled={reason.trim().length < 3 || go.isPending}>{go.isPending ? 'Taking it off…' : 'Take it off'}</Button></form></Modal>
}

interface Scheme {
  packages: { id: string; code: string; name: string; ratePaise: number }[]; ratePaise: number; charges: { id: string; amountPaise: number; reason: string; at: string; by: string | null }[]; covered: boolean; takenPaise: number; leftPaise: number
  steps: { key: string; label: string; at: string | null; dueAt: string | null; late: boolean }[]; limits: { preauthHours: number | null; submitDays: number | null }; beneficiary: string | null; sealed: boolean; canChange: boolean
}
const when = (d: string | null) => (d ? `${fmtDate(d)}, ${fmtTime(d)}` : '-')

/** What a government scheme adds to a claim: its packages, when each step is due, and what the patient may be asked to pay. */
export default function SchemeCard({ claimId, payerId, payerName, policyId, write }: { claimId: string; payerId: string; payerName: string; policyId: string | null; write: boolean }) {
  const { can } = useAuth(), q = useQuery({ queryKey: ['scheme', claimId], queryFn: () => api<Scheme>(`/insurance/claims/${claimId}/scheme`) })
  const [open, setOpen] = useState<'add' | 'allow' | null>(null), [drop, setDrop] = useState<{ id: string; code: string } | null>(null), [full, setFull] = useState<string | null>(null)
  const look = useMutation({ mutationFn: () => api<{ beneficiaryId: string }>(`/insurance/policies/${policyId}/beneficiary`), onSuccess: (r) => setFull(r.beneficiaryId), onError: (e) => toast(e.message, 'bad') })
  return (
    <section className="rounded-2xl p-4 ring-1 ring-line" aria-label="Government scheme">
      <h2 className="text-sm font-semibold">Government scheme</h2>
      <p className="mb-3 text-xs text-muted">Nothing is sent to the scheme from here. Download the claim file and upload it on the scheme&rsquo;s own portal. NHCX is not connected.</p>
      <Load q={q} what="The scheme details">{(s) => (
        <div className="space-y-5 text-sm">
          {(full ?? s.beneficiary) && <p className="flex flex-wrap items-center gap-2"><span className="text-muted">Beneficiary ID</span> <b className="font-semibold tabular-nums">{full ?? s.beneficiary}</b>{s.sealed && !full && write && policyId && <Button size="sm" variant="quiet" disabled={look.isPending} onClick={() => look.mutate()}><Eye size={14} /> Show in full</Button>}{full && <Button size="sm" variant="quiet" onClick={() => setFull(null)}>Hide</Button>}</p>}
          <div><div className="mb-1.5 flex items-center gap-2"><h3 className="mr-auto font-medium">Packages</h3>{write && s.canChange && <Button size="sm" variant="ghost" onClick={() => setOpen('add')}><Plus size={14} /> Add a package</Button>}</div>
            {s.packages.length === 0 ? <p className="text-muted">None chosen. While there is none, nothing stops the counter from charging the patient.</p> : <ul className="divide-y divide-line rounded-xl ring-1 ring-line">{s.packages.map((p) => <li key={p.id} className="flex items-center gap-3 px-3 py-2"><b className="shrink-0 font-semibold">{p.code}</b><span className="min-w-0 flex-1">{p.name}</span><span className="tabular-nums">{rupees(p.ratePaise)}</span>{write && s.canChange && <RowMenu label={`Actions for ${p.code}`} items={[{ label: 'Take it off', danger: true, onSelect: () => setDrop(p) }]} />}</li>)}{s.packages.length > 1 && <li className="flex justify-between px-3 py-2 font-semibold"><span>Together</span><span className="tabular-nums">{rupees(s.ratePaise)}</span></li>}</ul>}</div>
          <div><h3 className="mb-1.5 font-medium">Dates</h3><Table label="Dates" minWidth={420} head={['Step', 'Done', 'Due by']}>{s.steps.map((x) => <tr key={x.key}><td>{x.label}</td><td>{when(x.at)}</td><td className={clsx(x.late && 'font-semibold text-red-600')}>{x.dueAt ? `${when(x.dueAt)}${x.late ? ' (late)' : ''}` : '-'}</td></tr>)}</Table>
            {s.limits.preauthHours === null && s.limits.submitDays === null && <p className="mt-1.5 text-xs text-muted">No time limits are entered for {payerName}. Add them under Insurers.</p>}</div>
          {s.covered && <div><div className="mb-1.5 flex items-center gap-2"><h3 className="mr-auto font-medium">Charges to the patient</h3>{can('insurance:manage') && write && <Button size="sm" variant="ghost" onClick={() => setOpen('allow')}>Allow an amount</Button>}</div>
            <p>{s.charges.length === 0 ? 'The package covers this treatment. The counter takes no deposit and no payment for this stay.' : `Up to ${rupees(s.leftPaise)} more may be taken. ${rupees(s.takenPaise)} is taken already.`}</p>
            {s.charges.length === 0 && s.takenPaise > 0 && <p className="mt-1 font-semibold text-amber-800">{rupees(s.takenPaise)} was taken before. Give it back, or say here what it is for.</p>}
            {s.charges.length > 0 && <ul className="mt-2 divide-y divide-line rounded-xl ring-1 ring-line">{s.charges.map((c) => <li key={c.id} className="px-3 py-2"><b className="font-semibold">{rupees(c.amountPaise)}</b>: {c.reason}<span className="block text-xs text-muted">{c.by}, {when(c.at)}</span></li>)}</ul>}
            <p className="mt-1.5 text-xs text-muted">This covers deposits and the bill of the stay. Medicines sold over the counter and separate bills are not checked.</p></div>}
        </div>
      )}</Load>
      {open === 'add' && <AddPackage claimId={claimId} payerId={payerId} onClose={() => setOpen(null)} />}{open === 'allow' && <Allow claimId={claimId} onClose={() => setOpen(null)} />}{drop && <Remove claimId={claimId} p={drop} onClose={() => setDrop(null)} />}
    </section>
  )
}
