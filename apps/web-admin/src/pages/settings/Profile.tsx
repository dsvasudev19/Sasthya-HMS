import type { TaxCategory } from '@hms/billing-core/gst'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from '@hms/ui-web'
import { useState, type FormEvent } from 'react'
import { Load, Notice, Problem } from '../../components/States'
import Select from '../../components/Select'
import { GstinInput, gstinReady, HSN_HINT, HsnInput, hsnReady, StateSelect } from '../../components/TaxFields'
import { Button, Field, inputCls } from '../../components/ui'
import { api } from '../../lib/api'
import { treatmentInput, treatmentOf, treatmentOptions, type Treatment } from '../../lib/tax'
import type { TaxSetup } from '../../lib/types'
import { fieldError, restOf, useUnsaved } from '../../lib/unsaved'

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

type Part = 'details' | 'tax' | 'pharmacy'
/** One record, three pages. Each saves the whole of it, with only its own boxes changed. */
function Profile({ part }: { part: Part }) {
  const q = useQuery({ queryKey: ['profile'], queryFn: () => api<ProfileValue>('/settings/profile') })
  const setup = useQuery({ queryKey: ['tax-setup'], queryFn: () => api<TaxSetup>('/billing/tax-setup') })
  return <Load q={q} what="The hospital’s details">{(p) => <Load q={setup} what="The GST rates">{(s) => <Form saved={p} setup={s} part={part} />}</Load>}</Load>
}
export const Details = () => <><Profile part="details" /><Logo /></>
export const Tax = () => <Profile part="tax" />
export const PharmacyDetails = () => <Profile part="pharmacy" />

function Form({ saved, setup, part }: { saved: ProfileValue; setup: TaxSetup; part: Part }) {
  const qc = useQueryClient()
  const [f, setF] = useState<ProfileValue | null>(null)
  const [picked, setPicked] = useState<Status | null>(null)
  const v = f ?? saved
  const before: Status = (v.gstin ? (v.gstStatus === 'COMPOSITION' ? 'COMPOSITION' : 'REGISTERED') : v.gstStatus === 'UNREGISTERED' ? 'UNREGISTERED' : 'NOT_SET')
  const status = picked ?? before
  const set = (patch: Partial<ProfileValue>) => setF({ ...v, ...patch })
  const needsGstin = status === 'REGISTERED' || status === 'COMPOSITION'
  const card: Treatment = v.cardTax ? treatmentOf(v.cardTax) : 'UNSPECIFIED'
  const save = useMutation({
    mutationFn: () => api('/settings/profile', { method: 'PUT', body: JSON.stringify({ ...v, gstin: needsGstin ? v.gstin : '', gstStatus: status === 'NOT_SET' ? undefined : status, stateCode: needsGstin ? v.gstin.slice(0, 2) : v.stateCode || undefined }) }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['profile'] }); for (const k of ['tax-setup', 'tax-options', 'tax-check', 'medicines', 'setup']) void qc.invalidateQueries({ queryKey: [k] }); setF(null); setPicked(null); toast('Saved. New bills use these details.') },
  })
  const dirty = (!!f && JSON.stringify(f) !== JSON.stringify(saved)) || (picked !== null && picked !== before)
  useUnsaved(dirty)
  const err = (k: string) => fieldError(save.error, k)
  const ready = v.legalName.trim().length >= 2 && (!needsGstin || (v.gstin.length === 15 && gstinReady(v.gstin))) && hsnReady(v.cardTax?.hsnSac ?? '')
  return (
    <form className="max-w-3xl space-y-5" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate() }}>
      {part === 'details' && <>
        <Field label="Name on bills" required error={err('legalName')} hint="The registered name of the hospital, as it should appear on a bill"><input className={inputCls} required minLength={2} maxLength={120} value={v.legalName} onChange={(e) => set({ legalName: e.target.value })} /></Field>
        <Field label="Address" error={err('address')}><textarea className={`${inputCls} min-h-20`} maxLength={300} value={v.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone" error={err('phone')}><input className={inputCls} maxLength={20} value={v.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
          <Field label="UPI id" error={err('upiVpa')} hint="Prints a QR code on unpaid bills, so patients can pay from any UPI app"><input className={inputCls} placeholder="name@bank" value={v.upiVpa} onChange={(e) => set({ upiVpa: e.target.value.trim() })} /></Field>
        </div>
      </>}

      {part === 'tax' && <>
        {setup.status === 'NOT_SET' && <Notice tone="red" title="GST status is not set">Bills are being issued as plain receipts with no GST. If the hospital is registered, choose “Registered” and enter the GSTIN. If it is not, choose “Not registered”.</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="GST registration" error={err('gstStatus')}><Select value={status} onChange={(x) => { setPicked(x); if (x === 'UNREGISTERED') set({ eInvoiceDeclaration: false }) }} placeholder="Choose one" options={status === 'NOT_SET' ? [{ value: 'NOT_SET', label: 'Not set yet', hint: 'Plain receipts for now' }, ...STATUS] : STATUS} ariaLabel="GST registration" /></Field>
          {needsGstin ? <Field label="GSTIN" error={err('gstin')}><GstinInput value={v.gstin} onChange={(gstin) => set({ gstin })} placeholder="15 characters" /></Field> : <Field label="State" error={err('stateCode')}><StateSelect value={v.stateCode ?? ''} onChange={(stateCode) => set({ stateCode })} /></Field>}
        </div>
        {picked !== null && picked !== before && CONSEQUENCE[picked] && <Notice title="From the next bill">{CONSEQUENCE[picked]}{picked === 'UNREGISTERED' && saved.gstin && ` Saving removes the GSTIN ${saved.gstin}.`} Bills already issued stay as they are.</Notice>}
        {status === 'REGISTERED' && (
          <>
            <Field label="Digits of HSN on bills"><Select value={String(v.hsnDigits ?? 4)} ariaLabel="Digits of HSN on bills" onChange={(x) => set({ hsnDigits: x === '6' ? 6 : 4 })} options={[{ value: '4', label: '4 digits', hint: 'Turnover up to ₹5 crore last year' }, { value: '6', label: '6 digits', hint: 'Turnover above ₹5 crore last year' }]} /></Field>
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
        <p className="text-xs text-muted">A branch with its own GSTIN keeps it under Branches.</p>
      </>}

      {part === 'pharmacy' && <>
        <Field label="Drug licence numbers" error={err('drugLicence')} hint="A branch with its own licence keeps it under Branches"><input className={inputCls} value={v.drugLicence ?? ''} onChange={(e) => set({ drugLicence: e.target.value })} maxLength={80} placeholder="Form 20 and 21 numbers" /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Registered pharmacist" error={err('pharmacistName')}><input className={inputCls} maxLength={100} value={v.pharmacistName ?? ''} onChange={(e) => set({ pharmacistName: e.target.value })} /></Field>
          <Field label="Pharmacist registration number" error={err('pharmacistRegNo')}><input className={inputCls} maxLength={40} value={v.pharmacistRegNo ?? ''} onChange={(e) => set({ pharmacistRegNo: e.target.value })} /></Field>
        </div>
      </>}

      <Problem error={restOf(save.error, ...SHOWN[part])} />
      <div className="flex items-center gap-2"><Button type="submit" disabled={!dirty || !ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>{dirty && <Button type="button" variant="ghost" onClick={() => { setF(null); setPicked(null); save.reset() }}>Undo the changes</Button>}</div>
    </form>
  )
}

/** Which boxes each page has, so that an error about a box elsewhere is still shown. */
const SHOWN: Record<Part, string[]> = { details: ['legalName', 'address', 'phone', 'upiVpa'], tax: ['gstStatus', 'gstin', 'stateCode'], pharmacy: ['drugLicence', 'pharmacistName', 'pharmacistRegNo'] }
const CONSEQUENCE: Partial<Record<Status, string>> = {
  REGISTERED: 'Taxable items carry GST, bills become tax invoices or bills of supply, and refunds make credit notes.',
  COMPOSITION: 'Every bill is a bill of supply and no GST is shown or charged to patients.',
  UNREGISTERED: 'Every bill is a plain receipt without GST.',
}

/** The picture at the top of printed papers. */
function Logo() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['logo'], queryFn: () => api<{ image: string | null }>('/settings/logo') })
  const [bad, setBad] = useState<string | null>(null)
  const save = useMutation({ mutationFn: (image: string | null) => api('/settings/logo', { method: 'PUT', body: JSON.stringify({ image }) }), onSuccess: (_, image) => { void qc.invalidateQueries({ queryKey: ['logo'] }); toast(image ? 'Logo saved' : 'Logo removed') } })
  const pick = async (file: File | undefined) => {
    setBad(null)
    if (!file) return
    try { save.mutate(await shrink(file)) } catch { setBad('This file could not be read as a picture. Choose a PNG or JPEG.') }
  }
  return (
    <section className="mt-8 max-w-3xl border-t border-line pt-6">
      <h2 className="font-semibold">Logo</h2><p className="mb-3 text-sm text-muted">Printed beside the name on A4 bills and receipts. A wide or square picture on a white background works best.</p>
      <Load q={q} what="The logo">{(d) => (
        <div className="flex flex-wrap items-center gap-4">
          <span className="grid h-20 w-40 place-items-center overflow-hidden rounded-xl bg-[#fff] p-2 ring-1 ring-line">{d.image ? <img src={d.image} alt="The hospital’s logo" className="max-h-full max-w-full object-contain" /> : <span className="text-xs text-slate-500">No logo</span>}</span>
          <label className="cursor-pointer rounded-xl bg-white px-4 py-2.5 text-sm font-semibold ring-1 ring-line focus-within:ring-4 focus-within:ring-brand-200 hover:bg-surface">{save.isPending ? 'Saving…' : d.image ? 'Choose another' : 'Choose a picture'}<input type="file" accept="image/png,image/jpeg" className="sr-only" disabled={save.isPending} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = '' }} /></label>
          {d.image && <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => save.mutate(null)}>Remove</Button>}
        </div>
      )}</Load>
      <Problem error={bad ? new Error(bad) : save.error} />
    </section>
  )
}
/** Drawn again at print size, so a photo from a phone does not travel with every bill. */
async function shrink(file: File): Promise<string> {
  const img = await createImageBitmap(file)
  const scale = Math.min(1, 480 / img.width, 240 / img.height)
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale))
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.9)
}
