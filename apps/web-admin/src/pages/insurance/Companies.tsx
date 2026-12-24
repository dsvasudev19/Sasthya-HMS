import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, Plus } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Empty, FormError, Loading, LoadError, MoneyInput, Pill, toPaise } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, downloadFile } from '../../lib/api'
import { rupees } from '../../lib/format'
import { CONTRACT, fmtDay, type Company } from '../../lib/payers'

export interface Terms extends Company { address: string | null; contactName: string | null; note: string | null; contactEmail: string | null; contactPhone: string | null }

/** The agreement with one company. Used to add one and to change one. */
export function CompanyModal({ company: c, onClose, onSaved }: { company?: Terms; onClose: () => void; onSaved?: (id: string) => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: c?.name ?? '', creditDays: String(c?.creditDays ?? 30), limit: c?.creditLimitPaise ? String(c.creditLimitPaise / 100) : '', percent: String(c?.companyPercent ?? 100), contractFrom: c?.contractFrom?.slice(0, 10) ?? '', contractTo: c?.contractTo?.slice(0, 10) ?? '', gstin: c?.gstin ?? '', address: c?.address ?? '', contactName: c?.contactName ?? '', contactEmail: c?.contactEmail ?? '', contactPhone: c?.contactPhone ?? '', note: c?.note ?? '', needsLetter: c?.needsLetter ?? true, coversDependants: c?.coversDependants ?? true, active: c?.active ?? true })
  const text = (key: 'name' | 'gstin' | 'contactName' | 'contactEmail' | 'contactPhone', extra: { type?: string; placeholder?: string } = {}) => <input className={inputCls} {...extra} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
  const box = (key: 'needsLetter' | 'coversDependants' | 'active', label: string) => <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.checked })} />{label}</label>
  const save = useMutation({
    mutationFn: () => {
      const body = { name: f.name.trim(), creditDays: Number(f.creditDays), creditLimitPaise: f.limit ? toPaise(f.limit) : null, companyPercent: Number(f.percent), contractFrom: f.contractFrom || null, contractTo: f.contractTo || null, gstin: f.gstin.trim() || null, address: f.address.trim() || null, contactName: f.contactName.trim() || null, contactEmail: f.contactEmail.trim() || null, contactPhone: f.contactPhone.trim() || null, note: f.note.trim() || null, needsLetter: f.needsLetter, coversDependants: f.coversDependants, active: f.active }
      return api<{ id: string }>(c ? `/companies/${c.id}` : '/companies', { method: c ? 'PATCH' : 'POST', body: JSON.stringify(body) })
    },
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['companies'] }); void qc.invalidateQueries({ queryKey: ['company', r.id] }); onClose(); onSaved?.(r.id) },
  })
  return (
    <Modal title={c ? `Terms with ${c.name}` : 'Add a company'} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Company name">{text('name')}</Field>
          <Field label="GSTIN">{text('gstin', { placeholder: 'If they have one' })}</Field>
          <Field label="Contract from"><input type="date" className={inputCls} value={f.contractFrom} onChange={(e) => setF({ ...f, contractFrom: e.target.value })} /></Field>
          <Field label="Contract until"><input type="date" className={inputCls} value={f.contractTo} min={f.contractFrom} onChange={(e) => setF({ ...f, contractTo: e.target.value })} /></Field>
          <Field label="Pays within (days)"><input className={inputCls} inputMode="numeric" value={f.creditDays} onChange={(e) => setF({ ...f, creditDays: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></Field>
          <Field label="Credit limit (₹)"><MoneyInput value={f.limit} onChange={(limit) => setF({ ...f, limit })} placeholder="No limit" /></Field>
          <Field label="Company pays (% of a bill)"><input className={inputCls} inputMode="numeric" value={f.percent} onChange={(e) => { const v = e.target.value.replace(/\D/g, ''); if (Number(v) <= 100) setF({ ...f, percent: v }) }} /></Field>
          <Field label="Person to contact">{text('contactName')}</Field>
          <Field label="Email">{text('contactEmail', { type: 'email' })}</Field>
          <Field label="Phone">{text('contactPhone')}</Field>
        </div>
        <Field label="Address on statements"><textarea className={inputCls} rows={2} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        <Field label="Notes on the agreement"><textarea className={inputCls} rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <div className="space-y-2">{box('needsLetter', 'Each visit needs an authorisation letter')}{box('coversDependants', 'Covers dependants of employees')}{c && box('active', 'We give this company credit now')}</div>
        <FormError error={save.error} />
        <Button type="submit" className="w-full" disabled={f.name.trim().length < 2 || !f.creditDays || !f.percent || save.isPending}>{save.isPending ? 'Saving…' : c ? 'Save terms' : 'Add company'}</Button>
      </form>
    </Modal>
  )
}

const nil = (n: number) => (n ? rupees(n) : '-')
export default function Companies() {
  const { can, canStart } = useAuth()
  const go = useNavigate()
  const [adding, setAdding] = useState(false)
  const q = useQuery({ queryKey: ['companies'], queryFn: () => api<Company[]>('/companies') })
  const csv = useMutation({ mutationFn: () => downloadFile('/companies/ageing.csv', 'company-ageing.csv') })
  if (q.isLoading) return <Loading />
  if (q.error) return <LoadError what="Companies" error={q.error} onRetry={() => void q.refetch()} />
  const rows = q.data ?? []
  const add = can('insurance:manage') && canStart('insurance') ? <Button onClick={() => setAdding(true)}><Plus size={15} /> Add company</Button> : undefined
  return (
    <div className="space-y-3">
      {rows.length === 0 ? <Empty action={add}>Add a company that pays for its employees' treatment. Their bills then go to the company, on one monthly statement.</Empty> : (
        <>
          <div className="flex justify-end gap-2"><Button variant="ghost" disabled={csv.isPending} onClick={() => csv.mutate()}><Download size={15} /> Ageing (CSV)</Button>{add}</div>
          <FormError error={csv.error} />
          <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
            <table className="w-full min-w-[740px] text-sm">
              <thead className="bg-surface text-xs font-semibold"><tr>{['Company', 'Not on a statement', 'Not due yet', '1-30 days late', '31-60 days late', 'Over 60 days late', 'Owes you', 'Credit limit'].map((h, i) => <th key={h} className={i ? 'px-3 py-3 text-right' : 'px-3 py-3 text-left'}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line text-right">{rows.map((c) => (
                <tr key={c.id} className="cursor-pointer hover:bg-surface" onClick={() => go(`/insurance/companies/${c.id}`)}>
                  <td className="px-3 py-3 text-left"><button className="rounded font-semibold outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{c.name}</button><p className="mt-1 text-xs text-muted"><Pill className={CONTRACT[c.state].cls}>{CONTRACT[c.state].label}</Pill>{c.contractTo ? ` until ${fmtDay(c.contractTo)}` : ''}</p></td>
                  <td className="px-3">{nil(c.ageing.unbilledPaise)}</td><td className="px-3">{nil(c.ageing.notDuePaise)}</td><td className="px-3">{nil(c.ageing.d30)}</td><td className="px-3">{nil(c.ageing.d60)}</td><td className={c.ageing.older ? 'px-3 font-semibold text-red-600' : 'px-3'}>{nil(c.ageing.older)}</td><td className="px-3 font-bold">{nil(c.ageing.totalPaise)}</td>
                  <td className="px-3">{c.creditLimitPaise === null ? 'None' : rupees(c.creditLimitPaise)}{c.creditLimitPaise !== null && c.owedPaise > c.creditLimitPaise * 0.8 && <span className="block text-xs font-semibold text-amber-800">{c.owedPaise > c.creditLimitPaise ? 'over the limit' : 'nearly used'}</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
      {adding && <CompanyModal onClose={() => setAdding(false)} onSaved={(id) => go(`/insurance/companies/${id}`)} />}
    </div>
  )
}
