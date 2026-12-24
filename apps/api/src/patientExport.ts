import { Readable } from "node:stream";
import { withTenant, type PrismaClient } from "@hms/db";
import { cell, CSV_BOM, type Cell } from "./exports";

/** Every table that is part of a patient's record or bill, under the name a hospital would give it. Each becomes one spreadsheet with every column. */
export const PATIENT_TABLES = {
  patients: "Patients", appointments: "Appointments", consultations: "Consultations", prescription_items: "Prescribed medicines", tele_sessions: "Video visits",
  patient_allergies: "Allergies and how they changed", safety_overrides: "Medicine safety alerts answered",
  lab_orders: "Lab orders", lab_order_items: "Lab results", lab_result_revisions: "Lab results, every entry", lab_report_versions: "Lab reports issued", lab_result_alerts: "Critical result alerts", admissions: "Admissions", admission_notes: "Inpatient notes, vitals and orders", bed_stays: "Beds used", er_visits: "Emergency visits", surgeries: "Surgeries",
  care_charges: "Emergency and theatre charges", admission_charges: "Inpatient charges", charge_decisions: "Care given without charge", patient_merges: "Patient records joined",
  documents: "Documents (list)", dispenses: "Medicines dispensed", dispense_lines: "Medicines dispensed, by item", sale_returns: "Medicines returned", sale_return_lines: "Medicines returned, by item",
  invoices: "Bills", invoice_lines: "Bill items", payments: "Payments", refunds: "Refunds", patient_advances: "Deposits", patient_policies: "Insurance policies", claims: "Insurance claims", claim_events: "Insurance claim history",
  health_cards: "Health cards", health_card_members: "Health card members", card_subscriptions: "Health card periods", benefit_usage: "Health card visits used",
  messages: "Messages sent", tasks: "Tasks", feedback: "Feedback", abdm_care_contexts: "ABDM care contexts", abdm_consent_artifacts: "ABDM consents",
  imaging_orders: "Scan orders", imaging_reports: "Scan reports, every version", imaging_alerts: "Critical finding alerts", imaging_form_f: "Form F particulars", imaging_files: "Scan images (list)",
  diagnoses: "Diagnoses", procedures_done: "Procedures", record_files: "Case files", record_file_items: "Case file checklist", record_deficiencies: "Missing from case files", record_movements: "Case file movements", record_amendments: "Late additions to records", record_releases: "Copies of records given out",
  mlc_cases: "Medico-legal register", birth_register: "Birth register", death_register: "Death register", register_changes: "Corrections in the registers",
  audit_logs: "Audit trail",
  // What the ids in the sheets above stand for.
  staff: "Names of people who made entries", branches: "Branches", medicines: "Medicine list", lab_tests: "Lab test list", imaging_studies: "Scan list", health_card_plans: "Health card plans", theatres: "Theatres", payers: "Insurers and payers",
} as const;
export type PatientTable = keyof typeof PATIENT_TABLES;
/** Internal keys that mean nothing outside this system, or that would act as a key to something. */
const LEFT_OUT = new Set(["tenant_id", "storage_key", "token", "room"]);
const PAGE = 500;

/** Everyone whose id appears as the author of something, including people who have since left. Names only. */
const STAFF = `(SELECT i.id, i.full_name FROM platform.identities i WHERE i.id IN (
  SELECT identity_id FROM platform.tenant_memberships WHERE tenant_id = hms.current_tenant_id() UNION SELECT doctor_id FROM hms.appointments UNION SELECT doctor_id FROM hms.consultations
  UNION SELECT doctor_id FROM hms.admissions UNION SELECT discharged_by FROM hms.admissions UNION SELECT author_id FROM hms.admission_notes UNION SELECT doctor_id FROM hms.er_visits UNION SELECT surgeon_id FROM hms.surgeries
  UNION SELECT anaesthetist_id FROM hms.surgeries UNION SELECT uploaded_by FROM hms.documents UNION SELECT ordered_by FROM hms.imaging_orders UNION SELECT written_by FROM hms.imaging_reports UNION SELECT recorded_by FROM hms.diagnoses UNION SELECT examined_by FROM hms.mlc_cases UNION SELECT certified_by FROM hms.death_register UNION SELECT actor_identity_id FROM hms.audit_logs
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
