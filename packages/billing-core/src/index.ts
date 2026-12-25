import { subscriptionLines, type AgreedPrice, type CalendarMonth } from "./offers";

export type PlanCode = "PAY_PER_PATIENT" | "STARTER" | "UNLIMITED";
export type Feature = "cards" | "pharmacy" | "lab" | "messaging" | "multi_branch" | "documents" | "tele" | "tasks" | "reports" | "scan" | "imports" | "ipd" | "insurance" | "ot" | "emergency" | "workforce" | "feedback" | "abdm" | "blood_bank" | "diet" | "ambulance" | "payroll" | "equipment" | "cssd" | "waste" | "radiology" | "records" | "icu" | "lab_machines" | "quality";

/** Every switchable feature, for the operator's console. `group` only organises the list. */
export const FEATURE_CATALOG: { key: Feature; label: string; description: string; group: "Clinical" | "Operations" | "Growth" }[] = [
  { key: "cards", label: "Health cards", description: "Subscription health cards with covered visits", group: "Growth" },
  { key: "pharmacy", label: "Pharmacy and POS", description: "Medicine catalogue, stock, counter sales, purchasing, returns", group: "Operations" },
  { key: "lab", label: "Laboratory", description: "Test orders, sample collection, results and reports", group: "Clinical" },
  { key: "messaging", label: "Text messages to patients", description: "Appointment confirmations, reminders and report alerts. Nothing is sent until an SMS service is connected to this installation", group: "Growth" },
  { key: "multi_branch", label: "Multiple branches", description: "More than one branch with per-branch scoping", group: "Operations" },
  { key: "documents", label: "Documents and scans", description: "Scanned prescriptions and outside reports in the record", group: "Clinical" },
  { key: "tele", label: "Tele-consultation", description: "Video visits and the waiting room. Real consultations need a video server of your own", group: "Clinical" },
  { key: "tasks", label: "Tasks", description: "Assigning follow-ups and chores to staff", group: "Operations" },
  { key: "reports", label: "Reports and analytics", description: "Revenue, visit, patient, clinical and lab reports", group: "Operations" },
  { key: "scan", label: "Scan to act", description: "Barcode and QR scanning that checks in, collects and opens", group: "Operations" },
  { key: "ipd", label: "Inpatient care (IPD)", description: "Wards and beds, admissions, nursing notes, transfers and discharge summaries", group: "Clinical" },
  { key: "insurance", label: "Insurance and TPA", description: "Pre-authorisation, claims, settlements and company billing, followed up by your staff. Nothing is sent to an insurer electronically", group: "Operations" },
  { key: "ot", label: "Operation theatres", description: "Theatre schedule, surgery booking with clash checks, and the surgical record", group: "Clinical" },
  { key: "emergency", label: "Emergency", description: "Triage board, arrival modes, door-to-doctor times and admission from the ER", group: "Clinical" },
  { key: "workforce", label: "Staff rosters and payouts", description: "Shifts, attendance, leave, and doctor revenue-share statements", group: "Operations" },
  { key: "feedback", label: "Patient feedback", description: "Satisfaction scores and comments after visits and discharge", group: "Growth" },
  { key: "imports", label: "Spreadsheet import", description: "Bulk import of patients and medicines", group: "Operations" },
  { key: "abdm", label: "ABDM connection", description: "ABHA numbers, linking visits and exchanging records with consent. Works only with the hospital's own registration with the National Health Authority", group: "Clinical" },
  { key: "blood_bank", label: "Blood bank", description: "Blood stock, cross-match, issue and bedside checks; donors and testing for a licensed centre", group: "Clinical" },
  { key: "diet", label: "Diet and kitchen", description: "Diet orders for inpatients, meal rounds and the kitchen list", group: "Clinical" },
  { key: "ambulance", label: "Ambulance", description: "Vehicles, drivers, calls and patients on the way to emergency", group: "Operations" },
  { key: "payroll", label: "Payroll", description: "Salaries, monthly payroll with two people, payslips and statutory figures", group: "Operations" },
  { key: "equipment", label: "Equipment", description: "Asset register, maintenance and calibration, breakdowns, downtime and device incidents", group: "Operations" },
  { key: "cssd", label: "Sterile supply", description: "Instrument sets, sterilising cycles, recalls, and implants traced to patients", group: "Clinical" },
  { key: "waste", label: "Biomedical waste", description: "Daily register, hand-over, accidents and annual report figures", group: "Operations" },
  { key: "radiology", label: "Radiology", description: "Scan orders, slots, reports, images and the PC-PNDT Form F record", group: "Clinical" },
  { key: "records", label: "Medical records department", description: "Case file completion, coding, medico-legal, birth and death registers, copies given out and record statistics", group: "Clinical" },
  { key: "icu", label: "Intensive care", description: "Hourly chart, infusions, lines and ventilation, limits and alerts, SOFA score, and readings from bedside devices. Needs inpatient care", group: "Clinical" },
  { key: "lab_machines", label: "Laboratory analysers", description: "Results sent by the analysers themselves through a gateway in the hospital, for a technician to accept. Needs the laboratory", group: "Clinical" },
  { key: "quality", label: "Quality and incidents", description: "Incident reports with investigation and actions, indicators worked out from the hospital's own records, policies with versions and who has read them, audits and committee notes. Helps to collect evidence; it is no accreditation", group: "Operations" },
];
/** In no plan and not part of a trial. Swasthya switches each one on for the hospitals that want it, and nobody else sees it. */
export const OPTIONAL_FEATURES: readonly Feature[] = ["abdm", "blood_bank", "diet", "ambulance", "payroll", "equipment", "cssd", "waste", "radiology", "records", "icu", "lab_machines", "quality"];
const COMMON: Feature[] = ["documents", "tele", "tasks", "reports", "scan", "imports", "feedback"];

export interface Plan {
  code: PlanCode;
  label: string;
  /** Flat monthly fee in paise (before GST). */
  monthlyPaise: number;
  /** Fee per newly registered patient, once for life, in paise (before GST). */
  perPatientPaise: number;
  /** Staff accounts allowed. Infinity is no limit, and reaches a screen as null. */
  seats: number;
  /** Text messages included per month, once an SMS service is connected; each message above this is billed at MESSAGE_OVERAGE_PAISE. */
  messageQuota: number;
  features: Feature[];
}

export const PLANS: Record<PlanCode, Plan> = {
  PAY_PER_PATIENT: { code: "PAY_PER_PATIENT", label: "Pay per patient", monthlyPaise: 0, perPatientPaise: 20_000, seats: 3, messageQuota: 0, features: ["cards", ...COMMON] },
  STARTER: { code: "STARTER", label: "Starter", monthlyPaise: 1_000_000, perPatientPaise: 0, seats: 10, messageQuota: 500, features: ["cards", "pharmacy", "lab", "messaging", ...COMMON] },
  UNLIMITED: { code: "UNLIMITED", label: "Unlimited", monthlyPaise: 2_000_000, perPatientPaise: 0, seats: Infinity, messageQuota: 2000, features: ["cards", "pharmacy", "lab", "messaging", "multi_branch", "ipd", "insurance", "ot", "emergency", "workforce", ...COMMON] },
};

/** Cost passed through for each message beyond the plan quota: Rs 0.25. */
export const MESSAGE_OVERAGE_PAISE = 25;
/** GST on our own invoices to hospitals, until the operator enters the GSTIN and rate that apply. Nothing is charged while there is no GSTIN. */
export const PLATFORM_GST_PERCENT = 18;
export const TRIAL_DAYS = 30;
/** A hospital with an invoice overdue by more than this is suspended (read-only). */
export const GRACE_DAYS = 7;
export const INVOICE_DUE_DAYS = 10;
/** The most extra time an operator can give for an overdue invoice in one go. Giving more takes a new, recorded decision. */
export const MAX_GRACE_DAYS = 30;
/** How long a closed hospital's organization admin can still sign in to download its records, unless the operator sets another date. */
export const HANDOVER_DAYS = 90;
export const MAX_HANDOVER_DAYS = 365;
/** Hospitals are warned this many days before a trial ends. */
export const TRIAL_WARNING_DAYS = 7;
/** And this many days before a lower price for its first months ends. */
export const PRICE_NOTICE_DAYS = [60, 15];

/** When an unpaid invoice locks the account: the due date plus the standard grace, or later if the operator gave more time. */
export const lockDate = (dueDate: Date, graceUntil?: Date | null) => new Date(Math.max(dueDate.getTime() + GRACE_DAYS * 86_400_000, graceUntil?.getTime() ?? 0));

export const hasFeature = (plan: PlanCode, f: Feature) => PLANS[plan].features.includes(f);
export const seatLimit = (plan: PlanCode, override?: number | null) => override ?? PLANS[plan].seats;

/**
 * What a hospital can use: its plan's features, with the operator's per-hospital switches on top. A running trial unlocks everything the plan
 * tops out at, but an explicit "off" still wins, so the operator can hold back a module even during a trial.
 */
export function resolveFeatures(plan: PlanCode, overrides: Record<string, boolean> = {}, extra: Feature[] = []): Feature[] {
  const on = new Set<Feature>([...PLANS[plan].features, ...extra]);
  // A switch kept from an earlier version for something the product no longer names counts for nothing.
  for (const [k, v] of Object.entries(overrides)) { if (!FEATURE_CATALOG.some((f) => f.key === k)) continue; if (v) on.add(k as Feature); else on.delete(k as Feature); }
  return [...on];
}

export interface InvoiceLine { description: string; quantity: number; unitPaise: number; amountPaise: number }

/** GST on an amount of our own, and the two together. */
export const withGst = (paise: number, gstPercent: number) => { const gstPaise = Math.round((paise * gstPercent) / 100); return { paise, gstPaise, totalPaise: paise + gstPaise }; };

/**
 * What a hospital owes for one calendar month. Pay-per-patient hospitals pay for patients registered in the month. `agreed` is the price it was
 * promised for its first months, when that covers a part of `month` (see offers.ts).
 */
export function computePlatformInvoice(o: { plan: PlanCode; patientsAdded: number; messagesSent: number; gstPercent?: number; month?: CalendarMonth; agreed?: AgreedPrice | null }) {
  const sub = subscriptionLines(o.plan, o.month ?? monthOf(new Date()), o.agreed ?? null);
  const p = PLANS[sub.plan];
  const lines = sub.lines;
  if (p.perPatientPaise > 0 && o.patientsAdded > 0) lines.push({ description: "New patient registrations", quantity: o.patientsAdded, unitPaise: p.perPatientPaise, amountPaise: o.patientsAdded * p.perPatientPaise });
  const over = Math.max(0, o.messagesSent - p.messageQuota);
  if (over > 0 && p.messageQuota > 0) lines.push({ description: `Messages above the ${p.messageQuota} included`, quantity: over, unitPaise: MESSAGE_OVERAGE_PAISE, amountPaise: over * MESSAGE_OVERAGE_PAISE });
  const subtotalPaise = lines.reduce((s, l) => s + l.amountPaise, 0);
  const { gstPaise, totalPaise } = withGst(subtotalPaise, o.gstPercent ?? PLATFORM_GST_PERCENT);
  return { plan: sub.plan, lines, subtotalPaise, gstPaise, totalPaise };
}

/** Tax contained in a tax-inclusive amount: amount - amount / (1 + rate). */
export const taxInside = (amountPaise: number, gstPercent: number) => (gstPercent === 0 ? 0 : amountPaise - Math.round((amountPaise * 100) / (100 + gstPercent)));

/** First and last day of the calendar month (UTC dates) containing `d` in IST. */
export function monthOf(d: Date) {
  const ist = new Date(d.getTime() + 5.5 * 3600_000);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  return { start: new Date(Date.UTC(y, m, 1)), end: new Date(Date.UTC(y, m + 1, 0)), label: `${y}-${String(m + 1).padStart(2, "0")}` };
}

export interface TenantPlanState { planCode: PlanCode; status: "TRIAL" | "ACTIVE" | "SUSPENDED" | "CLOSED"; trialEndsAt: Date | null }

/** During a running trial every feature is unlocked; afterwards the chosen plan applies. */
export const effectivePlan = (t: TenantPlanState, now = new Date()): PlanCode => (t.status === "TRIAL" && t.trialEndsAt && t.trialEndsAt > now ? "UNLIMITED" : t.planCode);

/** Why the hospital can only read, not write; null when it can work normally. */
export function readOnlyReason(t: TenantPlanState, suspendedReason?: string | null, now = new Date()): string | null {
  if (t.status === "SUSPENDED") return suspendedReason === "unpaid_invoice" ? "Your account is read-only because a Swasthya invoice is overdue. Pay it to continue." : "Your account is suspended. Contact Swasthya support.";
  if (t.status === "CLOSED") return "This hospital account is closed.";
  if (t.status === "TRIAL" && t.trialEndsAt && t.trialEndsAt <= now) return "Your free trial has ended. Choose a plan to continue.";
  return null;
}
export * from "./gst";
export * from "./gateway";
export * from "./offers";
export * from "./payroll";
