import { withTenant, type PrismaClient, type TenantTx } from "./index";

export interface LabSettings {
  /** Lets one qualified person enter and verify the same order. Only the owner can switch it on, and every such report says so. */
  allowSameVerifier: boolean;
  /** How long a critical result may wait for its doctor before every supervisor is told as well. */
  criticalEscalateMinutes: number;
}
// 30 minutes is a starting point for the hospital to change to its own policy. It is not taken from any standard.
export const DEFAULT_LAB_SETTINGS: LabSettings = { allowSameVerifier: false, criticalEscalateMinutes: 30 };

export async function getLabSettings(tx: TenantTx, tenantId: string): Promise<LabSettings> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "lab" } } });
  return { ...DEFAULT_LAB_SETTINGS, ...((row?.value as Partial<LabSettings> | undefined) ?? {}) };
}

export async function saveLabSettings(tx: TenantTx, tenantId: string, s: LabSettings): Promise<void> {
  await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: "lab" } }, update: { value: { ...s } }, create: { tenantId, key: "lab", value: { ...s } } });
}

/**
 * Stamps critical alerts that have waited too long, once each, and leaves an audit row. Screens work out escalation from the clock,
 * so a stopped worker never hides an overdue alert; this keeps the record of when it happened. No message leaves the building.
 */
export async function escalateLabAlerts(db: PrismaClient, now = new Date(), onlyTenants?: string[]): Promise<{ escalated: number }> {
  const tenants = await db.tenant.findMany({ where: { status: { in: ["ACTIVE", "TRIAL", "SUSPENDED"] }, ...(onlyTenants ? { id: { in: onlyTenants } } : {}) }, select: { id: true } });
  let escalated = 0;
  for (const t of tenants) {
    escalated += await withTenant(db, t.id, async (tx) => {
      const { criticalEscalateMinutes } = await getLabSettings(tx, t.id);
      const rows = await tx.labResultAlert.updateManyAndReturn({
        where: { status: "OPEN", kind: "CRITICAL", escalatedAt: null, raisedAt: { lte: new Date(now.getTime() - criticalEscalateMinutes * 60_000) } },
        data: { escalatedAt: now }, select: { id: true },
      });
      if (rows.length) await tx.auditLog.createMany({ data: rows.map((r) => ({ tenantId: t.id, action: "lab.alert_escalated", entity: "lab_alert", entityId: r.id, meta: { afterMinutes: criticalEscalateMinutes } })) });
      return rows.length;
    });
  }
  return { escalated };
}
