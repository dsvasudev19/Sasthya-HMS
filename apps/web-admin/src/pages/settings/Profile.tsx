import type { TaxCategory } from '@hms/billing-core/gst'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Load, Notice } from '../../components/States'
import Select from '../../components/Select'
import { GstinInput, gstinReady, HSN_HINT, HsnInput, hsnReady, StateSelect } from '../../components/TaxFields'
import { Button, Field, inputCls } from '../../components/ui'
import { api } from '../../lib/api'
import { treatmentInput, treatmentOf, treatmentOptions, type Treatment } from '../../lib/tax'
import type { TaxSetup } from '../../lib/types'

interface ProfileValue {
  legalName: string; address: string; phone: string; gstin: string; upiVpa: string; drugLicence?: string
  gstStatus?: 'REGISTERED' | 'COMPOSITION' | 'UNREGISTERED'; stateCode?: string; hsnDigits?: 4 | 6; eInvoiceDeclaration?: boolean
  pharmacistName?: string; pharmacistRegNo?: string; inpatientMedicines?: 'TAXED' | 'EXEMPT'
  cardTax?: { taxCategory: TaxCategory; gstPercent: number; hsnSac: string }
}
type Status = 'NOT_SET' | 'REGISTERED' | 'COMPOSITION' | 'UNREGISTERED'
const STATUS: { value: Status; label: string; hint: string }[] = [
  { value: 'REGISTERED', label: 'Registered (regular)', hint: 'Bills carry GST where it applies' },
  { value: 'COMPOSITION', label: 'Composition scheme', hint: 'Bill of supply, no GST on bills' },
  { value: 'UNREGISTERED', label: 'Not registered', hint: 'Plain receipts, no GST' },
]

function Section({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return <section className="space-y-4 rounded-2xl p-5 ring-1 ring-line"><div><h2 className="font-semibold">{title}</h2>{sub && <p className="text-xs text-muted">{sub}</p>}</div>{children}</section>
}

export default function Profile() {
  const q = useQuery({ queryKey: ['profile'], queryFn: () => api<ProfileValue>('/settings/profile') })
  const setup = useQuery({ queryKey: ['tax-setup'], queryFn: () => api<TaxSetup>('/billing/tax-setup') })
  return <Load q={q} what="The hospital profile">{(p) => <Load q={setup} what="The GST rates">{(s) => <Form saved={p} setup={s} />}</Load>}</Load>
}

function Form({ saved, setup }: { saved: ProfileValue; setup: TaxSetup }) {
  const qc = useQueryClient()
  const [f, setF] = useState<ProfileValue | null>(null)
  const [picked, setPicked] = useState<Status | null>(null)
  const v = f ?? saved
  const status: Status = picked ?? (v.gstin ? (v.gstStatus === 'COMPOSITION' ? 'COMPOSITION' : 'REGISTERED') : v.gstStatus === 'UNREGISTERED' ? 'UNREGISTERED' : 'NOT_SET')
  const set = (patch: Partial<ProfileValue>) => setF({ ...v, ...patch })
  const needsGstin = status === 'REGISTERED' || status === 'COMPOSITION'
  const card: Treatment = v.cardTax ? treatmentOf(v.cardTax) : 'UNSPECIFIED'
  const save = useMutation({
    mutationFn: () => api('/settings/profile', { method: 'PUT', body: JSON.stringify({ ...v, gstin: needsGstin ? v.gstin : '', gstStatus: status === 'NOT_SET' ? undefined : status, stateCode: needsGstin ? v.gstin.slice(0, 2) : v.stateCode || undefined }) }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['profile'] }); for (const k of ['tax-setup', 'tax-options', 'tax-check', 'medicines', 'setup']) void qc.invalidateQueries({ queryKey: [k] }); setF(null); setPicked(null) },
  })
  const dirty = !!f || picked !== null
  const ready = v.legalName.trim().length >= 2 && (!needsGstin || (v.gstin.length === 15 && gstinReady(v.gstin))) && hsnReady(v.cardTax?.hsnSac ?? '')
  return (
    <form className="max-w-3xl space-y-5" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate() }}>
      {setup.status === 'NOT_SET' && <Notice tone="red" title="GST status is not set">Bills are being issued as plain receipts with no GST. If the hospital is registered, choose “Registered” below and enter the GSTIN. If it is not, choose “Not registered”.</Notice>}

      <Section title="On every bill" sub="Printed at the top of bills, receipts and prescriptions.">
        <Field label="Name on bills"><input className={inputCls} required minLength={2} value={v.legalName} onChange={(e) => set({ legalName: e.target.value })} /></Field>
        <Field label="Address"><textarea className={`${inputCls} min-h-20`} value={v.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Phone"><input className={inputCls} value={v.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
          <Field label="UPI id for payment QR (optional)"><input className={inputCls} placeholder="name@bank" value={v.upiVpa} onChange={(e) => set({ upiVpa: e.target.value })} /></Field>
        </div>
      </Section>

      <Section title="GST" sub="Decides whether a bill is a tax invoice, a bill of supply or a receipt, and what it must show.">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="GST registration"><Select value={status} onChange={(x) => { setPicked(x); if (x === 'UNREGISTERED') set({ eInvoiceDeclaration: false }) }} placeholder="Choose one" options={status === 'NOT_SET' ? [{ value: 'NOT_SET', label: 'Not set yet', hint: 'Plain receipts for now' }, ...STATUS] : STATUS} ariaLabel="GST registration" /></Field>
          {needsGstin ? <Field label="GSTIN"><GstinInput value={v.gstin} onChange={(gstin) => set({ gstin })} placeholder="15 characters" /></Field> : <Field label="State"><StateSelect value={v.stateCode ?? ''} onChange={(stateCode) => set({ stateCode })} /></Field>}
        </div>
        {picked === 'UNREGISTERED' && saved.gstin && <Notice>Saving removes the GSTIN {saved.gstin}. New bills will be plain receipts without GST. Bills already issued stay as they are.</Notice>}
        {status === 'REGISTERED' && (
          <>
            <Field label="Digits of HSN on bills"><Select value={String(v.hsnDigits ?? 4)} onChange={(x) => set({ hsnDigits: x === '6' ? 6 : 4 })} options={[{ value: '4', label: '4 digits', hint: 'Turnover up to ₹5 crore last year' }, { value: '6', label: '6 digits', hint: 'Turnover above ₹5 crore last year' }]} /></Field>
            <label className="flex items-start gap-2.5 text-sm"><input type="checkbox" className="mt-1" checked={!!v.eInvoiceDeclaration} onChange={(e) => set({ eInvoiceDeclaration: e.target.checked })} /><span>Print the e-invoice declaration on tax invoices<span className="block text-xs text-muted">Only for a hospital above the e-invoice turnover whose bills do not need an e-invoice. Ask your accountant. Swasthya does not register e-invoices with the government portal.</span></span></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Health cards and card plans"><Select value={card} onChange={(x) => { const t = treatmentInput(x); if (t) set({ cardTax: { ...t, hsnSac: v.cardTax?.hsnSac ?? '' } }) }} options={treatmentOptions(setup.serviceRates, { goods: false, saved: card, undecided: true })} /></Field>
              <Field label="SAC for health cards (optional)"><HsnInput value={v.cardTax?.hsnSac ?? ''} onChange={(hsnSac) => set({ cardTax: { ...(v.cardTax ?? { taxCategory: 'UNSPECIFIED', gstPercent: 0 }), hsnSac } })} /></Field>
            </div>
            {!hsnReady(v.cardTax?.hsnSac ?? '') && <p className="text-xs text-red-600">{HSN_HINT}</p>}
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Medicines given to an admitted patient</legend>
              {([['TAXED', 'Charge GST like a counter sale', 'The usual setting until your accountant says otherwise.'], ['EXEMPT', 'Exempt, as part of the treatment', 'One advance ruling (Tamil Nadu, 25 November 2019) held this for inpatients. A ruling binds only the hospital that asked for it.']] as const).map(([k, label, hint]) => (
                <label key={k} className="flex items-start gap-2.5 text-sm"><input type="radio" name="inpatient" className="mt-1" checked={(v.inpatientMedicines ?? 'TAXED') === k} onChange={() => set({ inpatientMedicines: k })} /><span>{label}<span className="block text-xs text-muted">{hint}</span></span></label>
              ))}
            </fieldset>
          </>
        )}
      </Section>

      <Section title="Pharmacy" sub="The law asks for these on every medicine bill.">
        <Field label="Drug licence numbers"><input className={inputCls} value={v.drugLicence ?? ''} onChange={(e) => set({ drugLicence: e.target.value })} maxLength={80} placeholder="Form 20 and 21 numbers" /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Registered pharmacist"><input className={inputCls} maxLength={100} value={v.pharmacistName ?? ''} onChange={(e) => set({ pharmacistName: e.target.value })} /></Field>
          <Field label="Pharmacist registration no."><input className={inputCls} maxLength={40} value={v.pharmacistRegNo ?? ''} onChange={(e) => set({ pharmacistRegNo: e.target.value })} /></Field>
        </div>
        <p className="text-xs text-muted">A branch with its own GSTIN or drug licence keeps them under Branches.</p>
      </Section>

      {save.error && <p role="alert" className="text-sm text-red-600">{(save.error as Error).message}</p>}
      <div className="flex items-center gap-3"><Button type="submit" disabled={!dirty || !ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>{save.isSuccess && !dirty && <span role="status" className="text-sm text-brand-700">Saved. New bills use these details.</span>}</div>
    </form>
  )
}
