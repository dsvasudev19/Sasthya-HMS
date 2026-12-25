import { can, effectivePermissions } from "@hms/auth";
import { withTenant, type PrismaClient, type TenantTx } from "./index";
import { enqueuePush } from "./push";

export interface LabSettings {
  /** Lets one qualified person enter and verify the same order. Only the owner can switch it on, and every such report says so. */
  allowSameVerifier: boolean;
  /** How long a critical result may wait for its doctor before every supervisor is told as well. */
  criticalEscalateMinutes: number;
  /** A test whose control failed or is missing cannot be released. Off: the screen warns and the release goes on. */
  qcBlocksRelease: boolean;
  /** For how long a passed control stands. */
  qcValidHours: number;
  /** Controls measured within this many minutes of one another count as one run. */
  qcRunMinutes: number;
}
// 30 minutes, 24 hours and 60 minutes are starting points for the hospital to change to its own policy. They are not taken from any standard.
export const DEFAULT_LAB_SETTINGS: LabSettings = { allowSameVerifier: false, criticalEscalateMinutes: 30, qcBlocksRelease: false, qcValidHours: 24, qcRunMinutes: 60 };

export async function getLabSettings(tx: TenantTx, tenantId: string): Promise<LabSettings> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "lab" } } });
  return { ...DEFAULT_LAB_SETTINGS, ...((row?.value as Partial<LabSettings> | undefined) ?? {}) };
}

export async function saveLabSettings(tx: TenantTx, tenantId: string, s: LabSettings): Promise<void> {
  await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: "lab" } }, update: { value: { ...s } }, create: { tenantId, key: "lab", value: { ...s } } });
}

/** Everyone who holds one of these permissions and works at a branch. */
export async function staffHolding(tx: TenantTx, tenantId: string, branchId: string, ...permissions: string[]): Promise<string[]> {
  const [members, roles, overrides, branches] = await Promise.all([
    tx.tenantMembership.findMany({ where: { tenantId, pausedAt: null }, select: { identityId: true, role: true } }), tx.tenantRole.findMany({ where: { tenantId }, select: { key: true, permissions: true } }),
    tx.userAccessOverride.findMany({ where: { tenantId, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } }), tx.staffBranch.findMany({ where: { tenantId } }),
  ]);
  const by = new Map(roles.map((r) => [r.key, r.permissions]));
  return [...new Set(members.map((m) => m.identityId))].filter((id) => {
    const held = effectivePermissions(members.filter((m) => m.identityId === id).flatMap((m) => by.get(m.role) ?? []), overrides.filter((o) => o.identityId === id));
    const own = branches.filter((b) => b.identityId === id);
    return permissions.some((p) => can(held, p)) && (can(held, "branches:all") || own.length === 0 || own.some((b) => b.branchId === branchId));
  });
}
/** Who answers for the laboratory at a branch: everyone who may verify results there. */
export const labSupervisors = (tx: TenantTx, tenantId: string, branchId: string): Promise<string[]> => staffHolding(tx, tenantId, branchId, "lab:verify");

/**
 * Stamps critical alerts that have waited too long, once each, and leaves an audit row. Screens work out escalation from the clock,
 * so a stopped worker never hides an overdue alert; this keeps the record of when it happened, and rings the phones of the doctors and the laboratory
 * supervisors who use the staff app. The notification says only that something is waiting.
 */
export async function escalateLabAlerts(db: PrismaClient, now = new Date(), onlyTenants?: string[]): Promise<{ escalated: number }> {
  const tenants = await db.tenant.findMany({ where: { status: { in: ["ACTIVE", "TRIAL", "SUSPENDED"] }, ...(onlyTenants ? { id: { in: onlyTenants } } : {}) }, select: { id: true } });
  let escalated = 0;
  for (const t of tenants) {
    escalated += await withTenant(db, t.id, async (tx) => {
      const { criticalEscalateMinutes } = await getLabSettings(tx, t.id);
      const rows = await tx.labResultAlert.updateManyAndReturn({
        where: { status: "OPEN", kind: "CRITICAL", escalatedAt: null, raisedAt: { lte: new Date(now.getTime() - criticalEscalateMinutes * 60_000) } },
        data: { escalatedAt: now }, select: { id: true, branchId: true, doctorId: true, admissionDoctorId: true },
      });
      if (rows.length) await tx.auditLog.createMany({ data: rows.map((r) => ({ tenantId: t.id, action: "lab.alert_escalated", entity: "lab_alert", entityId: r.id, meta: { afterMinutes: criticalEscalateMinutes } })) });
      const supervisors = new Map<string, string[]>();
      for (const r of rows) {
        const who = supervisors.get(r.branchId) ?? (await labSupervisors(tx, t.id, r.branchId));
        supervisors.set(r.branchId, who);
        await enqueuePush(tx, { tenantId: t.id, identityIds: [r.doctorId, r.admissionDoctorId, ...who], app: "staff", kind: "LAB_ESCALATED", title: "Critical lab result still waiting", body: "Nobody has acknowledged it yet. Open the app to see it.", data: { screen: "lab-alerts", alertId: r.id }, urgent: true, dedupeKey: `lab-late:${r.id}`, expiresAt: new Date(now.getTime() + 12 * 3_600_000) });
      }
      return rows.length;
    });
  }
  return { escalated };
}
