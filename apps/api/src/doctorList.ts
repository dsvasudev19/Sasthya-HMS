import { can } from "@hms/auth";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";

export interface DoctorRow {
  id: string; name: string | null; /** Holds the Doctor role. Owners and administrators may hold a doctor's permissions without seeing patients. */
  isDoctor: boolean; hasProfile: boolean; /** Takes bookings: neither switched off in the doctor's profile nor paused as a member of staff. */ active: boolean; paused: boolean; specialty: string | null; qualification: string | null; registrationNo: string | null; photoUrl: string | null;
  feeInPersonPaise: number | null; feeTelePaise: number | null; slotMinutes: number; branchIds: string[];
}

/** Whether patients can be put under all of these people now: each holds the Doctor role, or is an owner or administrator with a doctor's profile of their own, and their access is not paused. */
export async function areDoctors(tx: TenantTx, tenantId: string, ids: string[]): Promise<boolean> {
  const who = [...new Set(ids)], here = await tx.tenantMembership.findMany({ where: { tenantId, identityId: { in: who }, pausedAt: null }, select: { identityId: true, role: true } });
  const profiles = new Set((await tx.doctorProfile.findMany({ where: { identityId: { in: who }, active: true }, select: { identityId: true } })).map((p) => p.identityId));
  return who.every((id) => here.some((m) => m.identityId === id && (m.role === "DOCTOR" || profiles.has(id))));
}

/** Staff whose role lets them write clinical notes, merged with their doctor profile (fees, schedule) when they have one. */
export async function listDoctors(db: PrismaClient, tenantId: string): Promise<DoctorRow[]> {
  const roles = await db.tenantRole.findMany({ where: { tenantId } });
  const clinical = new Set(roles.filter((r) => can(r.permissions, "clinical:write")).map((r) => r.key));
  const members = await db.tenantMembership.findMany({ where: { tenantId, role: { in: [...clinical] } }, include: { identity: true } });
  const profiles = await withTenant(db, tenantId, (tx) => tx.doctorProfile.findMany({ include: { schedules: true } }));
  const byIdentity = new Map(profiles.map((p) => [p.identityId, p]));
  const seen = new Set<string>();
  const out: DoctorRow[] = [];
  for (const m of members) {
    if (seen.has(m.identityId)) continue;
    seen.add(m.identityId);
    const p = byIdentity.get(m.identityId);
    out.push({
      id: m.identityId, name: p?.displayName ?? m.displayName ?? m.identity.fullName, isDoctor: members.some((x) => x.identityId === m.identityId && x.role === "DOCTOR"), hasProfile: !!p, active: (p?.active ?? true) && !m.pausedAt, paused: !!m.pausedAt,
      specialty: p?.specialty ?? null, qualification: p?.qualification ?? null, registrationNo: p?.registrationNo ?? null, photoUrl: p?.photoUrl ?? null,
      feeInPersonPaise: p?.feeInPersonPaise ?? null, feeTelePaise: p?.feeTelePaise ?? null, slotMinutes: p?.slotMinutes ?? 15,
      branchIds: [...new Set((p?.schedules ?? []).map((s) => s.branchId))],
    });
  }
  return out;
}
