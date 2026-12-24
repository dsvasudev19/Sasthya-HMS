import { withTenant } from "@hms/db";
import type { Job } from "@hms/ops";
import type { Abdm } from "./client";
import { hospitalOf, safeText } from "./client";
import { linkPatient, tellChanged } from "./contexts";
import { sendRecords } from "./hip";
import { closeLateTransfers, eraseRecords } from "./hiu";

/**
 * The regular work for one hospital. Erasing comes first and also runs where ABDM was switched off: a promise to erase does not end with the connection.
 * Linking and sending need the hospital to be live.
 */
export async function abdmWork(x: Abdm, tenantId: string): Promise<void> {
  if (!(await withTenant(x.db, tenantId, (tx) => tx.abdmFacilityConfig.count({ take: 1 })))) return; // most hospitals: never set up, so nothing to look after
  await tidy(x, tenantId);
  const t = await x.db.tenant.findUnique({ where: { id: tenantId }, select: { status: true } });
  if (t?.status === "ACTIVE" || t?.status === "TRIAL") await work(x, tenantId);
}
export const abdmJob = (x: Abdm): Job => ({
  name: "abdm", tenants: ["TRIAL", "ACTIVE", "SUSPENDED", "CLOSED"], everyMs: 60_000, budgetMs: 5 * 60_000, maxBackoffMs: 10 * 60_000,
  run: ({ scope }) => abdmWork(x, scope).catch((e) => { throw new Error(safeText((e as Error).message)); }),
});

async function tidy(x: Abdm, tenantId: string) {
  await withTenant(x.db, tenantId, async (tx) => {
    const now = new Date(), day = new Date(now.getTime() - 86_400_000);
    for (const c of await tx.abdmConsentArtifact.findMany({ where: { status: "GRANTED", expiry: { lte: now } }, select: { id: true, role: true, consentRequestId: true }, take: 200 })) {
      await tx.abdmConsentArtifact.updateMany({ where: { id: c.id, status: "GRANTED" }, data: { status: "EXPIRED", endedAt: now } });
      await eraseRecords(tx, tenantId, c.id, "EXPIRED");
      if (c.consentRequestId && !(await tx.abdmConsentArtifact.count({ where: { consentRequestId: c.consentRequestId, status: "GRANTED" } }))) await tx.abdmConsentRequest.updateMany({ where: { id: c.consentRequestId, status: "GRANTED" }, data: { status: "EXPIRED" } });
    }
    // Whatever is still there past its own date, however its consent stands.
    for (const r of await tx.abdmExternalRecord.findMany({ where: { erasedAt: null, eraseAt: { lte: now } }, select: { consentArtifactId: true }, distinct: ["consentArtifactId"], take: 200 })) await eraseRecords(tx, tenantId, r.consentArtifactId, "EXPIRED");
    await tx.abdmAbhaSession.updateMany({ where: { finishedAt: null, expiresAt: { lte: now } }, data: { finishedAt: now, stateEnc: null } });
    await tx.abdmProfileShare.updateMany({ where: { status: "WAITING", createdAt: { lte: day } }, data: { status: "EXPIRED", profileEnc: null } });
    await tx.abdmLinkSession.updateMany({ where: { codeHash: { not: null }, expiresAt: { lte: now } }, data: { codeHash: null } });
    await tx.abdmExchange.updateMany({ where: { status: "SENT", sentAt: { lte: new Date(now.getTime() - 3600_000) } }, data: { status: "NO_ANSWER", answeredAt: now } });
  });
  await closeLateTransfers(x, tenantId);
}

async function work(x: Abdm, tenantId: string) {
  const h = await hospitalOf(x, tenantId);
  if (!h?.active || !h.hipId) return;
  const live = { ...h, hipId: h.hipId };
  // A transfer accepted just before a restart is picked up again. Whoever changes its state first sends it.
  for (const t of await withTenant(x.db, tenantId, (tx) => tx.abdmTransfer.findMany({ where: { role: "HIP", status: "WAITING", createdAt: { lt: new Date(Date.now() - 60_000) }, deadline: { gt: new Date() } }, select: { id: true }, take: 20 }))) x.work.run("transfer", () => sendRecords(x, live, t.id));
  // Patients who agreed, and have something new since last week or something that failed and is due again.
  const since = new Date(Date.now() - 7 * 86_400_000);
  const people = await withTenant(x.db, tenantId, (tx) => tx.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM hms.patients p WHERE p.abha_status = ${h.confirmed} AND p.abha_address IS NOT NULL AND p.abha_sharing_agreed_at IS NOT NULL AND p.merged_into_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM hms.abdm_link_tokens t WHERE t.patient_id = p.id AND t.abha_address = p.abha_address AND t.blocked_until > now())
      AND (EXISTS (SELECT 1 FROM hms.abdm_care_contexts c WHERE c.patient_id = p.id AND c.hi_type IS NOT NULL AND ((c.status IN ('WAITING', 'FAILED') AND c.attempts < 6 AND (c.next_try_at IS NULL OR c.next_try_at <= now())) OR (c.status = 'SENT' AND c.created_at < now() - interval '10 minutes')))
        OR EXISTS (SELECT 1 FROM hms.consultations v WHERE v.patient_id = p.id AND v.completed_at >= ${since} AND NOT EXISTS (SELECT 1 FROM hms.abdm_care_contexts c WHERE c.patient_id = p.id AND c.care_context_ref = 'OP-' || v.id))
        OR EXISTS (SELECT 1 FROM hms.lab_orders o LEFT JOIN hms.abdm_care_contexts c ON c.patient_id = p.id AND c.care_context_ref = 'LAB-' || o.id WHERE o.patient_id = p.id AND o.status = 'RELEASED' AND (c.id IS NULL OR c.version < o.report_version))
        OR EXISTS (SELECT 1 FROM hms.imaging_orders o LEFT JOIN hms.abdm_care_contexts c ON c.patient_id = p.id AND c.care_context_ref = 'SCAN-' || o.id WHERE o.patient_id = p.id AND o.status = 'RELEASED' AND (c.id IS NULL OR c.version < o.report_version))
        OR EXISTS (SELECT 1 FROM hms.admissions a WHERE a.patient_id = p.id AND a.status = 'DISCHARGED' AND a.summary IS NOT NULL AND a.discharged_at >= ${since} AND NOT EXISTS (SELECT 1 FROM hms.abdm_care_contexts c WHERE c.patient_id = p.id AND c.care_context_ref = 'IP-' || a.id))
        OR EXISTS (SELECT 1 FROM hms.documents d WHERE d.patient_id = p.id AND d.removed_at IS NULL AND d.visible_to_patient AND d.kind IN ('PRESCRIPTION_SCAN', 'LAB_REPORT', 'IMAGING', 'DISCHARGE_SUMMARY') AND d.created_at >= ${since} AND NOT EXISTS (SELECT 1 FROM hms.abdm_care_contexts c WHERE c.patient_id = p.id AND c.care_context_ref = 'DOC-' || d.id) AND d.size_bytes <= 5242880))
    ORDER BY p.id LIMIT 100`);
  for (const p of people) await linkPatient(x, tenantId, p.id);
  await tellChanged(x, tenantId);
}
