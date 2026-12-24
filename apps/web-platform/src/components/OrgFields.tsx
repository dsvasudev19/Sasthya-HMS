import { gstinProblem } from '@hms/billing-core/gst'
import { Field, GstinInput, inputCls, Select } from '@hms/ui-web'
import { ENTITY } from '../lib/words'

/** What we have to know about a hospital before its account is switched on, and what our invoices to it say. */
export const BLANK_ORG = { legalName: '', entityType: 'PRIVATE_LIMITED', registrationNo: '', drugLicenceNo: '', gstin: '', pan: '', bedCount: '', addressLine1: '', addressLine2: '', city: '', state: '', pincode: '', contactEmail: '', contactPhone: '', website: '', billingContact: '', billingEmail: '' }
export type Org = typeof BLANK_ORG
const STATES = ['Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry']
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** What is wrong with the registrations, and with the address, by the box it belongs to. */
export function orgProblems(f: Org, kind: string): Record<string, string> {
  const e: Record<string, string> = {}
  if (f.legalName.trim().length < 3) e.legalName = 'Enter the registered name'
  if (kind === 'PHARMACY' ? !f.drugLicenceNo.trim() : !f.registrationNo.trim()) e[kind === 'PHARMACY' ? 'drugLicenceNo' : 'registrationNo'] = kind === 'PHARMACY' ? 'Enter the drug licence number' : 'Enter the clinical establishment registration number'
  const gstin = f.gstin && gstinProblem(f.gstin.toUpperCase())
  if (gstin) e.gstin = gstin
  if (f.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(f.pan.toUpperCase())) e.pan = 'A PAN has 5 letters, 4 digits and a letter'
  return e
}
export function addressProblems(f: Org): Record<string, string> {
  const e: Record<string, string> = {}
  if (f.addressLine1.trim().length < 3) e.addressLine1 = 'Enter the address'
  if (f.city.trim().length < 2) e.city = 'Enter the city or town'
  if (!f.state) e.state = 'Choose the State'
  if (!/^[1-9]\d{5}$/.test(f.pincode)) e.pincode = 'A PIN code has 6 digits'
  if (!EMAIL.test(f.contactEmail.trim())) e.contactEmail = 'Enter the official email address'
  if (f.billingEmail && !EMAIL.test(f.billingEmail.trim())) e.billingEmail = 'This is not an email address'
  return e
}

interface P { f: Org; set: (p: Partial<Org>) => void; err: Record<string, string>; kind: string }
const box = (f: Org, set: P['set'], k: keyof Org, o: { upper?: boolean; digits?: boolean; max?: number; ph?: string; type?: string } = {}) => (
  <input className={inputCls} type={o.type} value={f[k]} maxLength={o.max ?? 150} placeholder={o.ph} inputMode={o.digits ? 'numeric' : undefined} onChange={(e) => { let v = e.target.value; if (o.digits) v = v.replace(/\D/g, ''); if (o.upper) v = v.toUpperCase(); set({ [k]: v }) }} />
)
export const RegistrationFields = ({ f, set, err, kind }: P) => (
  <>
    <Field label="Registered name" required error={err.legalName} hint="As on the registration, for agreements and invoices">{box(f, set, 'legalName', { ph: 'Sunrise Healthcare Private Limited' })}</Field>
    <Field label="Kind of organization"><Select value={f.entityType} onChange={(entityType) => set({ entityType })} ariaLabel="Kind of organization" options={Object.entries(ENTITY).map(([value, label]) => ({ value, label }))} /></Field>
    {kind === 'PHARMACY' ? <Field label="Drug licence number" required error={err.drugLicenceNo}>{box(f, set, 'drugLicenceNo', { max: 60 })}</Field> : <Field label="Clinical establishment registration" required error={err.registrationNo}>{box(f, set, 'registrationNo', { max: 60 })}</Field>}
    <Field label="GSTIN" error={err.gstin} hint="So that our invoices let them claim credit"><GstinInput value={f.gstin} onChange={(gstin) => set({ gstin })} /></Field>
    <Field label="PAN" error={err.pan}>{box(f, set, 'pan', { upper: true, max: 10 })}</Field>
    {kind === 'HOSPITAL' && <Field label="Number of beds">{box(f, set, 'bedCount', { digits: true, max: 4 })}</Field>}
  </>
)
export const AddressFields = ({ f, set, err }: Omit<P, 'kind'>) => (
  <>
    <Field label="Address" required error={err.addressLine1} className="sm:col-span-2">{box(f, set, 'addressLine1')}</Field>
    <Field label="Address, second line" className="sm:col-span-2">{box(f, set, 'addressLine2')}</Field>
    <Field label="City or town" required error={err.city}>{box(f, set, 'city', { max: 60 })}</Field>
    <Field label="State" required error={err.state}><Select value={f.state} onChange={(state) => set({ state })} ariaLabel="State" placeholder="Choose the State" options={STATES.map((s) => ({ value: s, label: s }))} /></Field>
    <Field label="PIN code" required error={err.pincode}>{box(f, set, 'pincode', { digits: true, max: 6 })}</Field>
    <Field label="Official email" required error={err.contactEmail}>{box(f, set, 'contactEmail', { max: 120, type: 'email' })}</Field>
    <Field label="Phone">{box(f, set, 'contactPhone', { digits: true, max: 12 })}</Field>
    <Field label="Website">{box(f, set, 'website', { max: 120 })}</Field>
    <Field label="Who receives our invoices" hint="Empty means the organization admin">{box(f, set, 'billingContact', { max: 100 })}</Field>
    <Field label="Email for our invoices" error={err.billingEmail}>{box(f, set, 'billingEmail', { max: 120, type: 'email' })}</Field>
  </>
)
/** As the server takes it: empty boxes are left out, never sent as nothing. */
export const orgBody = (f: Org) => ({ ...f, bedCount: f.bedCount ? Number(f.bedCount) : undefined, contactEmail: f.contactEmail.trim(), billingEmail: f.billingEmail.trim() })
