import { checkPrescription, type InteractionRule, type SafetyAlert } from '@hms/clinical-safety'

/** What the server gave this person for a cut (POST /offline/pack), and what they have done with it since. */
export interface Batch { id: string; no: string; expiry: string; qty: number }
export interface Med { id: string; name: string; genericName: string | null; strength: string | null; unitLabel: string; packSize: number; packLabel: string; pricePaise: number; gstPercent: number; taxCategory: string; scheduleClass: string; barcode: string | null; rack: string | null; batches: Batch[] }
export interface Person { id: string; patientNo: string; fullName: string; gender: string | null; dateOfBirth: string | null; dobEstimated: boolean; phone: string | null; allergy: { status: 'NOT_RECORDED' | 'NONE_KNOWN' | 'RECORDED'; allergies: { text: string; reaction: string | null; severity: string | null }[] }; /** Registered in this cut: the entry that did it. */ after?: string }
export interface Visit { id: string; patientId: string; doctorId: string | null; scheduledAt: string; tokenNo: number | null; status: string; provisionalNo: string | null; feePaise?: number; coveredBy?: string | null; /** Checked in during this cut. */ after?: string }
export interface Pack {
  now: string; day: string; hours: number; idleMinutes: number; computer: { id: string; code: string; label: string; branchId: string }; person: { id: string; name: string | null }
  hospital: { name: string; branch: string; address: string; phone: string; licence: string }
  can: { list: boolean; desk: boolean; register: boolean; fee: boolean; vitals: boolean; sell: boolean }
  doctors: { id: string; name: string; feePaise: number }[]; anyDoctorFeePaise: number; visits: Visit[]; patients: Person[]; medicines: Med[]; rules: InteractionRule[]; shiftId: string | null; discountLimit: number
  /** This computer's clock against the server's, in milliseconds. */ ahead: number
}
export type Kind = 'ARRIVAL' | 'VITALS' | 'SALE'
export interface Entry { clientId: string; kind: Kind; localNo: string; capturedAt: string; payload: Record<string, unknown> }
export interface Line { medicineId: string; qty: number }

export const medName = (m: { name: string; strength: string | null }) => [m.name, m.strength].filter(Boolean).join(' ')
export const provisionalNo = (code: string, n: number) => `OFF-${code}-${String(n).padStart(4, '0')}`
export const inStock = (m: Med, today: string) => m.batches.filter((b) => b.expiry > today).reduce((n, b) => n + b.qty, 0)

/** Six digits or more that are not the first ones anybody would try. */
export function pinProblem(pin: string): string | null {
  if (!/^\d{6,12}$/.test(pin)) return 'Use 6 to 12 digits.'
  const d = [...pin].map(Number), steps = new Set(d.slice(1).map((x, i) => x - d[i]!))
  if (steps.size === 1 || new Set(d).size < 3) return 'That is too easy to guess. Choose other digits.'
  return null
}

/** The batches a quantity comes from: earliest expiry first, never one that has expired. Null when the stored count does not reach. */
export function pickBatches(m: Med, qty: number, today: string): { batchId: string; qty: number }[] | null {
  const out: { batchId: string; qty: number }[] = []; let left = qty
  for (const b of m.batches.filter((x) => x.expiry > today && x.qty > 0).sort((a, z) => a.expiry.localeCompare(z.expiry))) { if (!left) break; const t = Math.min(left, b.qty); out.push({ batchId: b.id, qty: t }); left -= t }
  return left ? null : out
}

export const totals = (p: Pack, lines: Line[], percent: number) => {
  const subtotal = lines.reduce((s, l) => s + p.medicines.find((m) => m.id === l.medicineId)!.pricePaise * l.qty, 0), discount = Math.min(subtotal, Math.round((subtotal * percent) / 100))
  return { subtotal, discount, total: subtotal - discount }
}

/** The same check as at the counter, against the stored allergies and the hospital's own rules. What else the patient takes is not stored, and the screen says so. */
export function saleAlerts(p: Pack, lines: Line[], patient: Person | null): SafetyAlert[] {
  const meds = lines.map((l) => p.medicines.find((m) => m.id === l.medicineId)!)
  const all = checkPrescription({ stage: 'DISPENSE', allergy: patient && { status: patient.allergy.status, entries: patient.allergy.allergies }, lines: meds.map((m) => ({ name: medName(m), medicine: m })), others: [], rules: p.rules })
  return patient ? all : all.map((a) => (a.kind === 'INTERACTION' ? a : { ...a, level: 'INFO' as const }))
}

export interface SaleForm { lines: Line[]; patient: Person | null; customerName: string; customerPhone: string; prescriber: string; prescriberAddress: string; prescriberRegNo: string; prescriptionSeen: boolean; percent: number; reason: string; method: 'CASH' | 'UPI' | 'CARD'; reference: string; paid: boolean; answers: Record<string, string> }
/** Why a sale cannot be made in a cut, in the order a person would fix it. The server asks all of this again. */
export function saleProblem(p: Pack, f: SaleForm, today: string, alerts: SafetyAlert[]): string | null {
  if (!p.shiftId) return 'Your shift was not open when the connection went, so there is no drawer for the money. Sell from a computer with an open shift.'
  if (!f.lines.length) return 'Add a medicine.'
  for (const l of f.lines) { const m = p.medicines.find((x) => x.id === l.medicineId)!; if (!Number.isInteger(l.qty) || l.qty < 1) return `Enter how many of ${medName(m)}.`; if (!pickBatches(m, l.qty, today)) return `Only ${inStock(m, today)} of ${medName(m)} are in the stored stock.` }
  const strict = f.lines.map((l) => p.medicines.find((m) => m.id === l.medicineId)!).filter((m) => m.scheduleClass !== 'NONE'), h1x = strict.some((m) => m.scheduleClass === 'H1' || m.scheduleClass === 'X')
  if (strict.length) {
    const label = `${medName(strict[0]!)} is sold only on a prescription.`
    if (!f.prescriptionSeen) return `${label} Tick that you have it in your hand. Without it, this sale waits until the connection is back.`
    if (!f.prescriber.trim()) return `${label} Enter the prescriber's name.`
    if (h1x && !f.prescriberAddress.trim()) return `${label} Its register needs the prescriber's address too.`
    if (!f.patient && !f.customerName.trim()) return `${label} Enter the patient's name.`
  }
  if (f.percent < 0 || f.percent > 100 || Number.isNaN(f.percent)) return 'Enter a discount between 0 and 100 percent.'
  if (f.percent > p.discountLimit) return `You can give up to ${p.discountLimit}% by yourself. Somebody can approve more only with a connection.`
  if (f.percent > 0 && f.reason.trim().length < 3) return 'Say why the discount is given.'
  const open = alerts.find((a) => a.level !== 'INFO' && !(a.key in f.answers)) ?? alerts.find((a) => a.level === 'STOP' && f.answers[a.key]!.trim().length < 10)
  if (open) return open.level === 'STOP' ? `${open.title}. Write why it is still handed over, in at least ten letters.` : `${open.title}. Tick that you have checked it.`
  if (!f.paid && totals(p, f.lines, f.percent).total > 0) return f.method === 'CASH' ? 'Tick that you have the cash.' : 'Tick that you have seen the payment arrive on the hospital\'s own device.'
  return null
}

/** Everything the server needs to make the sale again exactly as it was. */
export function salePayload(p: Pack, f: SaleForm, today: string): Record<string, unknown> {
  const { total } = totals(p, f.lines, f.percent), t = (s: string) => s.trim() || undefined
  return {
    ...(f.patient ? (f.patient.after ? { after: f.patient.after } : { patientId: f.patient.id }) : {}), customerName: f.patient ? undefined : t(f.customerName), customerPhone: f.patient ? undefined : t(f.customerPhone),
    prescriber: t(f.prescriber), prescriberAddress: t(f.prescriberAddress), prescriberRegNo: t(f.prescriberRegNo), prescriptionSeen: f.prescriptionSeen || undefined, shiftId: p.shiftId,
    items: f.lines.map((l) => { const m = p.medicines.find((x) => x.id === l.medicineId)!; return { medicineId: m.id, qty: l.qty, pricePaise: m.pricePaise, gstPercent: m.gstPercent, taxCategory: m.taxCategory, batches: pickBatches(m, l.qty, today)! } }),
    ...(f.percent > 0 ? { discountPercent: f.percent, discountReason: f.reason.trim() } : {}), payments: total > 0 ? [{ method: f.method, amountPaise: total, reference: t(f.reference) }] : [],
    acknowledgements: Object.entries(f.answers).map(([key, reason]) => ({ key, ...(reason.trim() ? { reason: reason.trim() } : {}) })),
  }
}

/** What the stored list looks like once an entry is made, so that the next one sees it. */
export function after(p: Pack, e: Entry, person?: Person, visit?: Visit): Pack {
  if (e.kind === 'SALE') {
    const taken = new Map((e.payload['items'] as { batches: { batchId: string; qty: number }[] }[]).flatMap((i) => i.batches).map((b) => [b.batchId, b.qty]))
    return { ...p, medicines: p.medicines.map((m) => ({ ...m, batches: m.batches.map((b) => ({ ...b, qty: b.qty - (taken.get(b.id) ?? 0) })) })) }
  }
  if (e.kind !== 'ARRIVAL') return p
  return { ...p, patients: person ? [...p.patients, person] : p.patients, visits: visit ? [...p.visits.filter((v) => v.id !== visit.id), visit] : p.visits }
}
