import { Empty, numCls, PageHeader, Table, toast } from '@hms/ui-web'
import { addDaysTo, istDate } from '@hms/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Download, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { useAsk } from '../components/Ask'
import Select from '../components/Select'
import { Load, LoadError, Loading, Notice, Problem, Tabs } from '../components/States'
import { Button, Field, inputCls } from '../components/ui'
import { api, ApiError, downloadFile } from '../lib/api'
import { fmtDate, fmtTime, rupees } from '../lib/format'
import { usePaged } from '../lib/paged'

interface Ledger { key: string; name: string | null; suggested: string; group: string; optional: boolean }
interface CheckResult {
  from: string; to: string; count: number; again: boolean; otherForm: boolean; tallies: boolean; unmapped: string[]; types: { type: string; count: number; totalPaise: number }[]; sums: { what: string; books: number; elsewhere: number }[]; reconcile: { what: string; paise: number }[]
  ledgers: { key: string; name: string | null; debitPaise: number; creditPaise: number }[]; purchaseLinesWithoutRate: number; unmatchedPayments: number; undecidedPaise: number
}
interface Made { id: string; from: string; to: string; format: string; detail: string; withNames: boolean; vouchers: number; totalPaise: number; at: string; by: string }
const FORM: Record<string, string> = { DAY: 'Daily totals', BILL: 'Bill by bill' }

function Files({ ledgers, onLedgers }: { ledgers: { next: string | null; ledgers: Ledger[] }; onLedgers: () => void }) {
  const ask = useAsk(), qc = useQueryClient(), yesterday = addDaysTo(istDate(), -1), next = ledgers.next && ledgers.next <= yesterday ? ledgers.next : null
  const [from, setFrom] = useState(next ?? `${yesterday.slice(0, 8)}01`), [to, setTo] = useState(yesterday), [detail, setDetail] = useState('DAY'), [names, setNames] = useState(false)
  const label = (k: string) => ledgers.ledgers.find((l) => l.key === k)?.suggested ?? k
  const q = useQuery({ queryKey: ['accounting-check', from, to, detail], queryFn: () => api<CheckResult>(`/accounting/check?from=${from}&to=${to}&detail=${detail}`), enabled: !!from && !!to, staleTime: 0 })
  const get = useMutation({ mutationFn: (v: { format: 'TALLY' | 'CSV'; otherFormOk?: boolean }) => downloadFile('/accounting/exports', `${v.format.toLowerCase()}-${from}-to-${to}.${v.format === 'TALLY' ? 'xml' : 'csv'}`, true, { method: 'POST', body: JSON.stringify({ from, to, detail, names, ...v }) }),
    onSuccess: () => { toast('The file is in your downloads'); void qc.invalidateQueries({ queryKey: ['accounting-made'] }); void qc.invalidateQueries({ queryKey: ['accounting-check'] }) } })
  const download = async (format: 'TALLY' | 'CSV', d: CheckResult) => {
    if (d.otherForm && (await ask({ title: 'These days went out in the other form before', body: `Some of these days were exported as ${detail === 'DAY' ? 'single bills' : 'daily totals'}. If those vouchers are in the accounting software already, delete them there first, or the days are counted twice.`, yes: 'I have checked, download', danger: true })) === null) return
    get.mutate({ format, ...(d.otherForm ? { otherFormOk: true } : {}) })
  }
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm font-medium">First day<input type="date" className={`${inputCls} !w-44`} value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="grid gap-1 text-sm font-medium">Last day<input type="date" className={`${inputCls} !w-44`} value={to} min={from} max={yesterday} onChange={(e) => setTo(e.target.value)} /></label>
        <div className="grid w-60 gap-1 text-sm font-medium"><span>Vouchers</span><Select value={detail} onChange={setDetail} ariaLabel="Vouchers" options={[{ value: 'DAY', label: 'Daily totals' }, { value: 'BILL', label: 'One for each bill and receipt' }]} /></div>
        {next && (from !== next || to !== yesterday) && <Button variant="ghost" onClick={() => { setFrom(next); setTo(yesterday) }}>Since the last file</Button>}
      </div>
      <p className="text-sm text-muted">{ledgers.next ? next ? `The last file ended on ${fmtDate(addDaysTo(ledgers.next, -1))}.` : 'Everything up to yesterday has gone out already.' : 'Nothing has gone out yet. Agree the first day and the opening balances with your accountant.'} A day can go out once it is over.</p>
      {q.error ? <LoadError error={q.error} what="The check" retry={() => void q.refetch()} /> : !q.data ? <Loading /> : ((d) => (
        <>
          {d.unmapped.length > 0 && <Notice title={`${d.unmapped.length} ${d.unmapped.length === 1 ? 'ledger has' : 'ledgers have'} no name yet`}>{d.unmapped.map(label).join(', ')}. The file can be made once your accountant has given them a name. <button type="button" className="font-semibold underline underline-offset-2" onClick={onLedgers}>Name the ledgers</button></Notice>}
          {!d.tallies && <Notice tone="red" title="The figures do not add up">No file is made for these days. Please tell Swasthya support which days you chose.</Notice>}
          {d.again && !d.otherForm && <Notice title="Some of these days have gone out before">Each voucher keeps its id. In Tally, set “Overwrite voucher when a voucher with same GUID exists” to Yes (Import, Configuration) so that they are replaced and not doubled.</Notice>}
          {d.count === 0 ? <Empty>Nothing happened on these days, so there is nothing to export.</Empty> : (
            <div className="grid items-start gap-5 2xl:grid-cols-2">
              <Table label="The same money, added up twice" minWidth={420} head={['Figure', { label: 'Vouchers', right: true }, { label: 'GST summary, day book', right: true }, { label: '', sr: 'Result' }]}>
                {d.sums.map((s) => <tr key={s.what}><td>{s.what}</td><td className={numCls}>{rupees(s.books)}</td><td className={numCls}>{rupees(s.elsewhere)}</td><td className="text-right">{s.books === s.elsewhere ? <Check size={16} aria-label="Equal" className="inline text-brand-700" /> : <TriangleAlert size={16} aria-label="Different" className="inline text-red-600" />}</td></tr>)}
              </Table>
              <Table label="Totals by ledger" minWidth={420} head={['Ledger', { label: 'Debit', right: true }, { label: 'Credit', right: true }]}>
                {d.ledgers.map((l) => <tr key={l.key}><td>{l.name ?? <span className="font-medium text-amber-700">{label(l.key)}: no name yet</span>}</td><td className={numCls}>{l.debitPaise ? rupees(l.debitPaise) : ''}</td><td className={numCls}>{l.creditPaise ? rupees(l.creditPaise) : ''}</td></tr>)}
              </Table>
            </div>
          )}
          {d.reconcile.length > 1 && <details className="text-sm"><summary className="cursor-pointer font-semibold">How the sales differ from the GST summary</summary><dl className="mt-2 max-w-xl divide-y divide-line rounded-xl px-3 ring-1 ring-line">{d.reconcile.map((r) => <div key={r.what} className="flex justify-between gap-3 py-1.5"><dt>{r.what}</dt><dd className="tabular-nums">{rupees(r.paise)}</dd></div>)}</dl></details>}
          <Notice items={[
            ...(d.undecidedPaise ? [`${rupees(d.undecidedPaise)} was billed for items whose GST is not decided. It is booked as income without tax.`] : []), ...(d.purchaseLinesWithoutRate ? [`${d.purchaseLinesWithoutRate} medicine ${d.purchaseLinesWithoutRate === 1 ? 'line' : 'lines'} came in without a GST rate, so the whole cost is in purchases.`] : []),
            ...(d.unmatchedPayments ? [`${d.unmatchedPayments} online ${d.unmatchedPayments === 1 ? 'payment waits' : 'payments wait'} without a bill. It comes into the books once someone decides about it.`] : []),
          ]} />
          {d.count > 0 && (
            <div className="space-y-3 rounded-2xl p-4 ring-1 ring-line">
              <p className="text-sm">{d.types.map((t) => `${t.type}: ${t.count}`).join(', ')}. Every voucher balances.</p>
              {detail === 'BILL' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={names} onChange={(e) => setNames(e.target.checked)} /> Put patients’ names in the notes of the vouchers. Leave it off unless the accountant needs them.</label>}
              <Problem error={get.error instanceof ApiError && get.error.status < 500 ? get.error : get.error && new Error('Could not make the file. Try again.')} />
              <div className="flex flex-wrap gap-2"><Button disabled={get.isPending || d.unmapped.length > 0 || !d.tallies} onClick={() => void download('TALLY', d)}><Download size={16} /> {get.isPending ? 'Preparing…' : 'File for Tally'}</Button><Button variant="ghost" disabled={get.isPending || d.unmapped.length > 0 || !d.tallies} onClick={() => void download('CSV', d)}><Download size={16} /> Spreadsheet for other software</Button></div>
            </div>
          )}
        </>
      ))(q.data)}
    </div>
  )
}

function Ledgers({ list }: { list: Ledger[] }) {
  const { can } = useAuth(), qc = useQueryClient(), mayEdit = can('settings:write')
  const [v, setV] = useState(() => Object.fromEntries(list.map((l) => [l.key, l.name ?? ''])))
  const save = useMutation({ mutationFn: () => api('/accounting/ledgers', { method: 'PUT', body: JSON.stringify({ ledgers: v }) }), onSuccess: () => { toast('Ledger names saved'); void qc.invalidateQueries({ queryKey: ['accounting-ledgers'] }); void qc.invalidateQueries({ queryKey: ['accounting-check'] }) } })
  const masters = useMutation({ mutationFn: () => downloadFile('/accounting/ledgers.xml', 'tally-ledgers.xml') }), changed = list.some((l) => (l.name ?? '') !== v[l.key]!.trim()), groups = [...new Set(list.map((l) => l.group))]
  return (
    <form className="max-w-4xl space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <p className="text-sm text-muted">Type each name exactly as it is in the accounting software. Two lines may have the same name, for instance UPI and card when both reach one bank account.</p>
      {mayEdit && list.some((l) => !v[l.key]!.trim()) && <Button type="button" variant="ghost" onClick={() => setV(Object.fromEntries(list.map((l) => [l.key, v[l.key]!.trim() || (l.optional ? '' : l.suggested)])))}>Fill the empty ones with our names</Button>}
      {groups.map((g) => (
        <fieldset key={g} className="rounded-2xl p-4 ring-1 ring-line"><legend className="px-1 text-sm font-semibold">{g}</legend>
          <div className="grid gap-3 sm:grid-cols-2">{list.filter((l) => l.group === g).map((l) => <Field key={l.key} label={l.suggested} hint={l.optional ? 'Leave it empty to book sales after discount' : undefined}><input className={inputCls} maxLength={100} disabled={!mayEdit} value={v[l.key]} onChange={(e) => setV({ ...v, [l.key]: e.target.value })} /></Field>)}</div>
        </fieldset>
      ))}
      <Problem error={save.error ?? masters.error} />
      <div className="flex flex-wrap gap-2">
        {mayEdit && <Button type="submit" disabled={!changed || save.isPending}>{save.isPending ? 'Saving…' : 'Save the names'}</Button>}
        <Button type="button" variant="ghost" disabled={masters.isPending || changed || list.every((l) => !l.name)} onClick={() => masters.mutate()}><Download size={16} /> These ledgers for Tally</Button>
      </div>
      <p className="text-xs text-muted">The ledger file is for a Tally company that does not have these ledgers yet. Import it as masters before the vouchers.</p>
    </form>
  )
}

/** The hospital's money as vouchers for the accountant's software, checked against the GST summary and the day book before it leaves. */
export default function Accounting() {
  const [tab, setTab] = useState<'files' | 'ledgers' | 'made'>('files')
  const ledgers = useQuery({ queryKey: ['accounting-ledgers'], queryFn: () => api<{ next: string | null; ledgers: Ledger[] }>('/accounting/ledgers') }), made = usePaged<Made>(['accounting-made'], '/accounting/exports', {}, { enabled: tab === 'made' })
  return (
    <div className="pb-6">
      <PageHeader title="Files for the accountant" sub="Sales, tax, money, deposits and purchases as vouchers, for Tally or other accounting software." back={<Link className="hover:underline" to="/exports">Exports</Link>} />
      <div className="mb-4"><Notice title="Not tried with a real Tally yet">The file follows Tally’s published format. Import the first one into a copy of your company and let your accountant look at it.</Notice></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'files', label: 'New file' }, { key: 'ledgers', label: 'Ledger names' }, { key: 'made', label: 'Earlier files' }]} />
      <div className="mt-5">
        {tab === 'files' && <Load q={ledgers} what="The ledgers">{(l) => <Files key={l.next ?? ''} ledgers={l} onLedgers={() => setTab('ledgers')} />}</Load>}
        {tab === 'ledgers' && <Load q={ledgers} what="The ledgers">{(l) => <Ledgers key={JSON.stringify(l.ledgers.map((x) => x.name))} list={l.ledgers} />}</Load>}
        {tab === 'made' && <Load q={made} what="The earlier files">{({ rows: list, total }) => (
          <><Table label="Earlier files" minWidth={680} head={['Days', 'File', { label: 'Vouchers', right: true }, { label: 'Total', right: true }, 'Made']} empty={total ? undefined : <Empty>Files appear here once they are made, with who made them.</Empty>}>
            {list.map((m) => <tr key={m.id}><td className="font-medium">{fmtDate(m.from)}{m.to !== m.from && ` to ${fmtDate(m.to)}`}</td><td>{m.format === 'TALLY' ? 'Tally' : 'Spreadsheet'}<span className="block text-xs text-muted">{FORM[m.detail]}{m.withNames ? ', with patients’ names' : ''}</span></td><td className={numCls}>{m.vouchers}</td><td className={numCls}>{rupees(m.totalPaise)}</td><td>{fmtDate(m.at)}, {fmtTime(m.at)}<span className="block text-xs text-muted">{m.by}</span></td></tr>)}
          </Table>{made.pager}</>
        )}</Load>}
      </div>
    </div>
  )
}
