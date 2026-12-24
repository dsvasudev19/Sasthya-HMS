import { FEATURE_CATALOG, resolveFeatures, type Feature, type PlanCode } from "@hms/billing-core";
import { withTenant, type PrismaClient } from "@hms/db";
import { featuresOf, tenantInfo } from "./gates";

export interface ModuleUse { feature: Feature; label: string; /** It holds records, so it must stay readable. */ holdsRecords: boolean; /** Patients with something unfinished in it right now. */ activePatients: number }

const RECORD_MODULES: Feature[] = ["ipd", "emergency", "ot", "lab", "pharmacy", "tele", "insurance", "tasks", "documents", "messaging", "cards"];
/** Modules that are in no plan. Most hospitals never have them, so they are looked at by themselves and cost the others nothing. */
const ADD_ONS: Feature[] = ["icu"];
const label = (feature: Feature) => FEATURE_CATALOG.find((f) => f.key === feature)!.label;
async function addOnUse(db: PrismaClient, tenantId: string): Promise<ModuleUse[]> {
  const [r] = await withTenant(db, tenantId, (tx) => tx.$queryRaw<Record<string, boolean | number>[]>`SELECT
    EXISTS (SELECT 1 FROM hms.icu_readings) OR EXISTS (SELECT 1 FROM hms.icu_infusions) OR EXISTS (SELECT 1 FROM hms.icu_lines) OR EXISTS (SELECT 1 FROM hms.icu_ventilation) OR EXISTS (SELECT 1 FROM hms.icu_limits) OR EXISTS (SELECT 1 FROM hms.icu_goals) OR EXISTS (SELECT 1 FROM hms.icu_bundle_checks) AS icu,
    (SELECT count(*)::int FROM hms.admissions a WHERE a.status = 'ADMITTED' AND EXISTS (SELECT 1 FROM hms.icu_readings r WHERE r.admission_id = a.id)) AS icu_n`);
  return ADD_ONS.map((feature) => ({ feature, label: label(feature), holdsRecords: !!r![feature], activePatients: Number(r![`${feature}_n`] ?? 0) }));
}

/** The modules that keep patient records, whether this hospital has any in them, and how many patients are in the middle of something there. */
export async function moduleUse(db: PrismaClient, tenantId: string): Promise<ModuleUse[]> {
  const [r] = await withTenant(db, tenantId, (tx) => tx.$queryRaw<Record<string, boolean | number>[]>`SELECT
    EXISTS (SELECT 1 FROM hms.admissions) OR EXISTS (SELECT 1 FROM hms.wards) AS ipd,
    (SELECT count(*)::int FROM hms.admissions WHERE status = 'ADMITTED') AS ipd_n,
    EXISTS (SELECT 1 FROM hms.er_visits) AS emergency,
    (SELECT count(*)::int FROM hms.er_visits WHERE status IN ('WAITING', 'IN_TREATMENT', 'OBSERVATION')) AS emergency_n,
    EXISTS (SELECT 1 FROM hms.surgeries) OR EXISTS (SELECT 1 FROM hms.theatres) AS ot,
    (SELECT count(DISTINCT patient_id)::int FROM hms.surgeries WHERE status IN ('SCHEDULED', 'POSTPONED', 'IN_PROGRESS')) AS ot_n,
    EXISTS (SELECT 1 FROM hms.lab_orders) AS lab,
    (SELECT count(DISTINCT patient_id)::int FROM hms.lab_orders WHERE status IN ('ORDERED', 'COLLECTED', 'RESULTED')) AS lab_n,
    EXISTS (SELECT 1 FROM hms.dispenses) OR EXISTS (SELECT 1 FROM hms.stock_batches) AS pharmacy,
    (SELECT count(DISTINCT c.patient_id)::int FROM hms.consultations c WHERE c.completed_at > now() - interval '3 days'
      AND EXISTS (SELECT 1 FROM hms.prescription_items i WHERE i.consultation_id = c.id) AND NOT EXISTS (SELECT 1 FROM hms.dispenses d WHERE d.consultation_id = c.id AND d.voided_at IS NULL)) AS pharmacy_n,
    EXISTS (SELECT 1 FROM hms.appointments WHERE channel = 'TELE') AS tele,
    (SELECT count(DISTINCT patient_id)::int FROM hms.appointments WHERE channel = 'TELE' AND status IN ('SCHEDULED', 'CHECKED_IN', 'IN_PROGRESS') AND scheduled_at > now() - interval '3 hours') AS tele_n,
    EXISTS (SELECT 1 FROM hms.claims) OR EXISTS (SELECT 1 FROM hms.company_charges) AS insurance,
    (SELECT count(DISTINCT patient_id)::int FROM hms.claims WHERE status NOT IN ('SETTLED', 'CLOSED', 'REJECTED', 'PREAUTH_REJECTED')) AS insurance_n,
    EXISTS (SELECT 1 FROM hms.tasks) AS tasks,
    (SELECT count(DISTINCT patient_id)::int FROM hms.tasks WHERE status = 'OPEN') AS tasks_n,
    EXISTS (SELECT 1 FROM hms.documents WHERE removed_at IS NULL) AS documents,
    EXISTS (SELECT 1 FROM hms.messages) AS messaging,
    EXISTS (SELECT 1 FROM hms.health_cards) AS cards`);
  return [...RECORD_MODULES.map((feature) => ({ feature, label: label(feature), holdsRecords: !!r![feature], activePatients: Number(r![`${feature}_n`] ?? 0) })), ...(await addOnUse(db, tenantId))];
}

/** Whether a module holds anything of this hospital's. One that keeps no records of its own always counts as used. */
export async function everUsed(db: PrismaClient, tenantId: string, feature: Feature): Promise<boolean> {
  if (feature === "workforce") return withTenant(db, tenantId, async (tx) => (await tx.attendance.count({ take: 1 })) + (await tx.leaveRequest.count({ take: 1 })) + (await tx.doctorPayout.count({ take: 1 })) > 0);
  return ![...RECORD_MODULES, ...ADD_ONS].includes(feature) || (await moduleUse(db, tenantId)).some((u) => u.feature === feature && u.holdsRecords);
}

/** What this hospital can use now, and what it can no longer add to but must still be able to open. */
export async function moduleAccess(db: PrismaClient, tenantId: string): Promise<{ features: Feature[]; readOnlyFeatures: Feature[]; demo: boolean }> {
  const t = await tenantInfo(db, tenantId), features = featuresOf(t);
  const have = (list: Feature[]) => list.every((f) => features.includes(f));
  const use = !have(RECORD_MODULES) ? await moduleUse(db, tenantId) : have(ADD_ONS) ? [] : await addOnUse(db, tenantId);
  return { demo: t.demo, features, readOnlyFeatures: use.filter((u) => u.holdsRecords && !features.includes(u.feature)).map((u) => u.feature) };
}

/** Modules in use that a plan would lock, with the patients in the middle of something there: what an owner must know before a trial ends or a plan changes. */
export async function lostOnPlan(db: PrismaClient, tenantId: string, plan: PlanCode, use?: ModuleUse[]): Promise<ModuleUse[]> {
  const t = await tenantInfo(db, tenantId);
  const kept = resolveFeatures(plan, t.overrides, t.kind === "PHARMACY" ? ["pharmacy"] : []);
  return (use ?? (await moduleUse(db, tenantId))).filter((u) => u.holdsRecords && !kept.includes(u.feature));
}

/** Patients whose care a hospital is in the middle of: in a bed, or in the emergency department. */
export async function patientsInCare(db: PrismaClient, tenantId: string): Promise<{ admitted: number; emergency: number }> {
  const use = await moduleUse(db, tenantId);
  const n = (f: Feature) => use.find((u) => u.feature === f)!.activePatients;
  return { admitted: n("ipd"), emergency: n("emergency") };
}
