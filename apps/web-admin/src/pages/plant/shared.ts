export interface Asset {
  id: string; createdAt: string; assetNo: string; name: string; category: string; make: string | null; model: string | null; serialNo: string | null; udi: string | null; riskClass: string | null; licenceNo: string | null; department: string | null; location: string | null
  theatreId: string | null; theatre: { name: string } | null; branch: { name: string }; stopsTheatre: boolean; status: string; statusNote: string | null; supplier: string | null; supplierPhone: string | null; purchasedOn: string | null; installedOn: string | null; costPaise: number | null; warrantyUntil: string | null
  contractKind: string; contractWith: string | null; contractPhone: string | null; contractFrom: string | null; contractUntil: string | null; contractPaise: number | null; notes: string | null; nextDue?: string | null
}
export interface Job { id: string; createdAt: string; workNo: string; kind: string; status: string; urgent: boolean; unusable: boolean; problem: string; reportedAt: string; reportedByName: string | null; dueOn: string | null; assignedTo: string | null; assigneeName: string | null; vendor: string | null; asset: { id: string; assetNo: string; name: string; department: string | null; location: string | null; status: string } }
export interface Part { id: string; name: string; partNo: string | null; quantity: number; unitPaise: number }
export interface Overview { working: number; down: number; openWork: number; urgentWork: number; overdue: number; dueSoon: number; condemnAsks: number; theatres: { id: string; name: string }[] }

type Tone = 'good' | 'warn' | 'bad' | 'plain' | 'info'
export const ASSET_STATUS: Record<string, { label: string; tone: Tone }> = { WORKING: { label: 'Working', tone: 'good' }, DOWN: { label: 'Out of order', tone: 'bad' }, CONDEMNED: { label: 'Condemned', tone: 'plain' } }
export const JOB_KIND: Record<string, string> = { BREAKDOWN: 'Breakdown', MAINTENANCE: 'Maintenance', CALIBRATION: 'Calibration', SAFETY_TEST: 'Safety test' }
export const JOB_STATUS: Record<string, { label: string; tone: Tone }> = { OPEN: { label: 'Not started', tone: 'warn' }, IN_PROGRESS: { label: 'Being done', tone: 'info' }, WAITING_PART: { label: 'Waiting for a part', tone: 'warn' }, DONE: { label: 'Finished', tone: 'good' }, CANCELLED: { label: 'Cancelled', tone: 'plain' } }
