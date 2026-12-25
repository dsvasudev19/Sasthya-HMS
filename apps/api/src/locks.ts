import type { TenantTx } from "@hms/db";

/**
 * Holding rows still while they change. Two people acting on one patient take turns instead of leaving a visit, a bed or a bill half done.
 *
 * Every request takes what it needs in this order, so that no two can each hold what the other waits for (tests/mixed-actions.test.ts):
 *  1. the key of the request itself (idempotency.ts, deviceEntries.ts)
 *  2. the visit: `holdVisit`
 *  3. the stay: `lockAdmission` in ipdBill.ts
 *  4. the emergency visit or the operation: `holdCare`
 *  5. the bed
 *  6. the patient's money: `lockPatientMoney` in money.ts
 *  7. the patient's own record: `holdPatient`, the allergy check in safety.ts
 *  8. bills, deposits, packages, cards, claims, stock, and last the counters that give numbers
 * Read a row after holding it, never before. A row that this transaction has just made needs no hold: nobody else can see it.
 *
 * NO KEY: others may go on adding rows that point to it (a note, a charge), which is what lets this order stay short.
 */
export const holdVisit = (tx: TenantTx, id: string) => tx.$queryRaw`SELECT id FROM hms.appointments WHERE id = ${id}::uuid FOR NO KEY UPDATE`;

export const holdCare = (tx: TenantTx, source: { kind: "ER" | "OT"; id: string }) => (source.kind === "ER" ? tx.$queryRaw`SELECT id FROM hms.er_visits WHERE id = ${source.id}::uuid FOR NO KEY UPDATE` : tx.$queryRaw`SELECT id FROM hms.surgeries WHERE id = ${source.id}::uuid FOR NO KEY UPDATE`);

/** So that two people registering the same patient come one after the other, and the second sees the first. */
export const holdPatient = (tx: TenantTx, id: string) => tx.$queryRaw`SELECT id FROM hms.patients WHERE id = ${id}::uuid FOR NO KEY UPDATE`;

/** Everything open around two records that are to be joined, in the order above: what is being signed, billed or moved right now is finished first. */
export async function holdForMerge(tx: TenantTx, ids: string[]) {
  await tx.$queryRaw`SELECT id FROM hms.appointments WHERE patient_id = ANY(${ids}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM hms.admissions WHERE patient_id = ANY(${ids}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM hms.er_visits WHERE patient_id = ANY(${ids}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM hms.surgeries WHERE patient_id = ANY(${ids}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
}

/** Two transactions waiting on each other: PostgreSQL ends one of them, and nothing of it remains. */
export const collided = (e: unknown) => (e as { code?: string }).code === "P2034" || /40P01|deadlock detected/.test(String((e as Error).message ?? e));
