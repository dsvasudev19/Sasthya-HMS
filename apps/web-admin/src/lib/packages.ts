export type ItemKind = 'FEE' | 'LAB_TEST' | 'ROOM_DAY' | 'MEDICINE'
export interface PackageItem { id: string; kind: ItemKind; feeItemId: string | null; labTestId: string | null; wardKind: string | null; quantity: number; limitPaise: number | null; label: string; listPaise: number; live: boolean }
export interface CarePackage {
  id: string; code: string; name: string; kind: 'PROCEDURE' | 'CHECKUP'; pricePaise: number; gstPercent: number; validDays: number; onSaleFrom: string | null; onSaleUntil: string | null; branchIds: string[]; cancelFeePercent: number; terms: string | null; active: boolean
  items: PackageItem[]; sold: number; listPaise: number; onSale: boolean
}
export interface SaleItem { id: string; kind: ItemKind; labTestId: string | null; label: string; quantity: number; usedQty: number; usedPaise: number; listPaise: number; limitPaise: number | null; left: number | null; leftPaise: number }
export interface Sale {
  id: string; saleNo: string; name: string; kind: CarePackage['kind']; pricePaise: number; billing: 'NOW' | 'AT_DISCHARGE'; state: 'ACTIVE' | 'EXPIRED' | 'COMPLETED' | 'CANCELLED'; soldAt: string; expiresOn: string; closedAt: string | null; closeReason: string | null; refundPaise: number; cancelFeePercent: number; terms: string | null
  patient: { id: string; fullName: string; patientNo: string }; invoice: { id: string; invoiceNo: string; status: string; totalPaise: number; paidPaise: number } | null; admission: { id: string; admissionNo: string; status: string } | null
  items: SaleItem[]; usedPaise: number; marginPaise: number; progressPct: number
}
export interface SaleDetail extends Sale {
  soldByName: string | null; closedByName: string | null; extrasPaise: number; cancelTerms: { usedPaise: number; feePaise: number; keepPaise: number; refundPaise: number }
  uses: { id: string; label: string; quantity: number; valuePaise: number; usedAt: string; by: string | null; note: string | null; on: { kind: string; ref: string } | null; reversedAt: string | null; reverseReason: string | null; byHand: boolean }[]
}
export const KIND_LABEL = { PROCEDURE: 'Procedure', CHECKUP: 'Health check' } as const
export const SALE_STATE = { ACTIVE: { label: 'In use', cls: 'bg-brand-100 text-brand-700' }, EXPIRED: { label: 'Expired', cls: 'bg-red-100 text-red-700' }, COMPLETED: { label: 'Finished', cls: 'bg-emerald-100 text-emerald-800' }, CANCELLED: { label: 'Cancelled', cls: 'bg-stone-200 text-stone-700' } } as const
export const WARD_KIND: Record<string, string> = { GENERAL: 'General ward', SEMI_PRIVATE: 'Semi-private room', PRIVATE: 'Private room', ICU: 'ICU', NICU: 'NICU', MATERNITY: 'Maternity', EMERGENCY: 'Emergency', DAY_CARE: 'Day care' }
export const PAY_METHODS = [{ value: 'CASH', label: 'Cash' }, { value: 'UPI', label: 'UPI' }, { value: 'CARD', label: 'Card' }, { value: 'BANK_TRANSFER', label: 'Bank transfer' }, { value: 'CHEQUE', label: 'Cheque' }]
