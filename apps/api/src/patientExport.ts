import { Readable } from "node:stream";
import { withTenant, type PrismaClient } from "@hms/db";
import { cell, CSV_BOM, type Cell } from "./exports";

/** Every table that is part of a patient's record or bill, and the hospital's own books, under the name a hospital would give it. Each becomes one spreadsheet with every column. */
export const PATIENT_TABLES = {
  patients: "Patients", appointments: "Appointments", consultations: "Consultations", consultation_amendments: "Consultations corrected after signing", prescription_items: "Prescribed medicines", tele_sessions: "Video visits",
  patient_allergies: "Allergies and how they changed", safety_overrides: "Medicine safety alerts answered",
  lab_orders: "Lab orders", lab_order_items: "Lab results", lab_result_revisions: "Lab results, every entry", lab_report_versions: "Lab reports issued", lab_result_alerts: "Critical result alerts", lab_machine_results: "Values sent by laboratory analysers", admissions: "Admissions", admission_notes: "Inpatient notes, vitals and orders", bed_stays: "Beds used", er_visits: "Emergency visits", surgeries: "Surgeries",
  observation_plans: "How inpatients are observed", deterioration_alerts: "Early-warning alerts and who answered", medicine_orders: "Ward and emergency medicine orders", medicine_doses: "Medicine doses given, withheld and refused", fluid_entries: "Fluids in and out", shift_handovers: "Nursing handovers", discharge_plans: "Discharges being prepared", er_entries: "Emergency treatment log", icu_readings: "Intensive care chart, every entry", icu_limits: "Intensive care alert limits", icu_infusions: "Infusions", icu_infusion_rates: "Infusion rates", icu_ventilation: "Times on a ventilator", icu_lines: "Lines and tubes", icu_bundle_checks: "Intensive care checklists done", icu_goals: "Intensive care daily goals", icu_scores: "SOFA scores kept", icu_device_readings: "Readings sent by bedside devices", surgery_checks: "Surgical safety checklists",
  surgery_items: "Consumables and implants used in operations", sterile_issues: "Sterile sets issued", device_events: "Device incidents",
  care_charges: "Emergency and theatre charges", admission_charges: "Inpatient charges", charge_decisions: "Care given without charge", patient_merges: "Patient records joined",
  documents: "Documents (list)", pharmacy_orders: "Medicine orders from the patient app", dispenses: "Medicines dispensed", held_bills: "Medicine bills on hold", dispense_lines: "Medicines dispensed, by item", sale_returns: "Medicines returned", sale_return_lines: "Medicines returned, by item",
  invoices: "Bills", invoice_lines: "Bill items", payments: "Payments", refunds: "Refunds", credit_notes: "Credit notes", credit_note_lines: "Credit note items", patient_advances: "Deposits", advance_refunds: "Deposits given back", advance_allocations: "Deposits used on bills", discount_approvals: "Discount approvals", unmatched_payments: "Online payments without a bill", patient_policies: "Insurance policies", claims: "Insurance claims", claim_events: "Insurance claim history",
  eligibility_checks: "Insurance eligibility checks", claim_queries: "Insurance queries and answers", claim_documents: "Papers sent with claims", claim_settlements: "Insurance money received", claim_deductions: "Insurance amounts not allowed", claim_appeals: "Insurance appeals", invoice_credits: "Tax deducted and amounts written off",
  company_members: "Company employees and dependants", company_charges: "Bills to companies", company_statement_lines: "Bills on company statements", company_allocations: "Company money by bill",
  patient_packages: "Packages bought", patient_package_items: "What each package included", package_uses: "Package use",
  health_cards: "Health cards", health_card_members: "Health card members", card_subscriptions: "Health card periods", benefit_usage: "Health card visits used",
  family_links: "Family members who may see this record", patient_requests: "Requests from the patient app", messages: "Messages sent", whatsapp_consents: "WhatsApp agreements", document_links: "Papers sent to phones", tasks: "Tasks", feedback: "Feedback", abdm_care_contexts: "ABDM care contexts", abdm_consent_artifacts: "ABDM consents",
  abdm_consent_requests: "ABDM requests for outside records", abdm_transfers: "ABDM record transfers", abdm_external_records: "Records from other hospitals (list)", abdm_link_tokens: "ABDM linking permissions",
  abdm_link_sessions: "ABDM linking by patients", abdm_abha_sessions: "ABHA created or checked", abdm_profile_shares: "ABHA profiles shared at the desk",
  imaging_orders: "Scan orders", imaging_reports: "Scan reports, every version", imaging_alerts: "Critical finding alerts", imaging_form_f: "Form F particulars", imaging_files: "Scan images (list)",
  diagnoses: "Diagnoses", procedures_done: "Procedures", record_files: "Case files", record_file_items: "Case file checklist", record_deficiencies: "Missing from case files", record_movements: "Case file movements", record_amendments: "Late additions to records", record_releases: "Copies of records given out",
  mlc_cases: "Medico-legal register", birth_register: "Birth register", death_register: "Death register", register_changes: "Corrections in the registers",
  blood_requests: "Blood requests", blood_overrides: "Exceptions a doctor allowed for blood", blood_groupings: "Blood groups tested", blood_crossmatches: "Cross-matches", blood_issues: "Blood given", blood_reactions: "Transfusion reactions",
  diet_orders: "Diet orders", diet_servings: "Meals given and refused", diet_notes: "Diet notes", ambulance_trips: "Ambulance calls",
  incidents: "Incident reports", incident_notes: "Incident reports, what was found and done", quality_actions: "Actions from incidents, audits and meetings", quality_meetings: "Audits and committee notes", quality_documents: "Policies and procedures", quality_document_versions: "Policies and procedures, versions (list)", quality_document_reads: "Policies, who has read them",
  visit_fields: "Fields added to the visit note", scheme_packages: "Government scheme packages", claim_packages: "Scheme packages on claims", claim_patient_charges: "What patients under a scheme may be asked to pay",
  audit_logs: "Audit trail",
  // The hospital's own books: its prices, stock, purchases and closed days, so that nothing has to stay behind.
  offline_entries: "Records entered in internet cuts",
  lab_machines: "Laboratory analysers", lab_machine_codes: "Codes of laboratory analysers", lab_controls: "Control materials", lab_control_targets: "Targets of control materials", lab_control_results: "Values of control materials", lab_qc_notes: "Laboratory maintenance notes", icu_bundles: "Intensive care checklists", icu_devices: "Bedside devices", icu_device_beds: "Beds of bedside devices", fee_items: "Price list", wards: "Wards", beds: "Beds", suppliers: "Suppliers", purchase_orders: "Purchase orders", purchase_order_lines: "Purchase orders, by item", goods_receipts: "Medicines received", goods_receipt_lines: "Medicines received, by item", supplier_payments: "Payments to suppliers",
  stock_batches: "Stock, by batch", stock_movements: "Stock, every movement", pos_shifts: "Pharmacy shifts", daily_closings: "Days closed", doctor_payouts: "Doctors' payouts", accounting_exports: "Files for the accountant", payer_share_moves: "Parts of bills taken on by payers",
  // What the ids in the sheets above stand for.
  staff: "Names of people who made entries", branches: "Branches", medicines: "Medicine list", lab_tests: "Lab test list", imaging_studies: "Scan list", health_card_plans: "Health card plans", theatres: "Theatres", instrument_sets: "Instrument sets", sterile_packs: "Sterile sets, by load", sterile_cycles: "Sterilising loads", payers: "Insurers and payers", company_accounts: "Company accounts", company_statements: "Company statements", company_receipts: "Company receipts", care_packages: "Package list", blood_units: "Blood bags", diet_types: "Diet list", ambulance_vehicles: "Ambulances", ambulance_drivers: "Ambulance drivers",
} as const;
export type PatientTable = keyof typeof PATIENT_TABLES;
/** Internal keys that mean nothing outside this system, or that would act as a key to something. */
const LEFT_OUT = new Set(["tenant_id", "storage_key", "token", "room", "token_enc", "code_hash", "token_hash", "push_url", "push_token_hash", "peer_key", "own_key_enc", "state_enc", "profile_enc", "content_enc", "key_hash", "beneficiary_sealed"]);
const PAGE = 500;

/** Everyone whose id appears as the author of something, including people who have since left. Names only. */
const STAFF = `(SELECT i.id, i.full_name FROM platform.identities i WHERE i.id IN (
  SELECT identity_id FROM platform.tenant_memberships WHERE tenant_id = hms.current_tenant_id() UNION SELECT doctor_id FROM hms.appointments UNION SELECT doctor_id FROM hms.consultations
  UNION SELECT doctor_id FROM hms.admissions UNION SELECT discharged_by FROM hms.admissions UNION SELECT author_id FROM hms.admission_notes UNION SELECT recorded_by FROM hms.medicine_doses UNION SELECT second_by FROM hms.medicine_doses UNION SELECT ordered_by FROM hms.medicine_orders UNION SELECT doctor_id FROM hms.er_visits UNION SELECT surgeon_id FROM hms.surgeries
  UNION SELECT anaesthetist_id FROM hms.surgeries UNION SELECT uploaded_by FROM hms.documents UNION SELECT actor_identity_id FROM hms.audit_logs UNION SELECT requested_by FROM hms.blood_requests UNION SELECT ordered_by FROM hms.diet_orders UNION SELECT ordered_by FROM hms.imaging_orders UNION SELECT written_by FROM hms.imaging_reports UNION SELECT recorded_by FROM hms.diagnoses UNION SELECT examined_by FROM hms.mlc_cases UNION SELECT certified_by FROM hms.death_register UNION SELECT recorded_by FROM hms.icu_readings UNION SELECT started_by FROM hms.icu_infusions UNION SELECT recorded_by FROM hms.icu_infusion_rates UNION SELECT recorded_by FROM hms.icu_lines UNION SELECT set_by FROM hms.icu_goals UNION SELECT decided_by FROM hms.lab_machine_results UNION SELECT entered_by FROM hms.lab_control_results UNION SELECT set_by FROM hms.lab_control_targets UNION SELECT written_by FROM hms.lab_qc_notes
)) AS staff`;
const source = (t: PatientTable) => (t === "staff" ? STAFF : `hms.${t}`);

const toCell = (v: unknown): Cell => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : typeof v === "number" ? v : typeof v === "object" ? JSON.stringify(v) : String(v));

export async function patientTableCounts(db: PrismaClient, tenantId: string): Promise<{ key: PatientTable; label: string; rows: number }[]> {
  const keys = Object.keys(PATIENT_TABLES) as PatientTable[];
  // Table names come only from the fixed list above, never from a request.
  const [r] = await withTenant(db, tenantId, (tx) => tx.$queryRawUnsafe<Record<string, number>[]>(`SELECT ${keys.map((k) => `(SELECT count(*)::int FROM ${source(k)}) AS ${k}`).join(", ")}`));
  return keys.map((key) => ({ key, label: PATIENT_TABLES[key], rows: r![key]! }));
}

/** One table as a spreadsheet, sent a page at a time so a large hospital does not have to fit in memory. Row-level security keeps it to this hospital. */
export function patientTableCsv(db: PrismaClient, tenantId: string, table: PatientTable): Readable {
  return Readable.from((async function* () {
    const cols = table === "staff" ? ["id", "full_name"] : (await db.$queryRaw<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_schema = 'hms' AND table_name = ${table} ORDER BY ordinal_position`).map((c) => c.column_name).filter((c) => !LEFT_OUT.has(c));
    yield `${CSV_BOM}${cols.join(",")}\r\n`;
    for (let after = "00000000-0000-0000-0000-000000000000"; ;) {
      const rows = await withTenant(db, tenantId, (tx) => tx.$queryRawUnsafe<Record<string, unknown>[]>(`SELECT ${cols.map((c) => `"${c}"`).join(", ")} FROM ${source(table)} WHERE id > $1::uuid ORDER BY id LIMIT ${PAGE}`, after));
      if (rows.length) yield rows.map((r) => cols.map((c) => cell(toCell(r[c]))).join(",")).join("\r\n") + "\r\n";
      if (rows.length < PAGE) return;
      after = String(rows.at(-1)!["id"]);
    }
  })());
}
