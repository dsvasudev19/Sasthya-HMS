import { withTenant, type PrismaClient, type TenantTx } from "./index";
import { staffHolding } from "./lab";
import { enqueuePush } from "./push";

/** A hospital's own limits for people the early-warning score is not for. Only shown as "outside your range"; they add up to nothing. */
export interface OwnRange { group: "CHILD" | "PREGNANCY"; fromMonths?: number; toMonths?: number; reading: "respRate" | "spo2" | "systolic" | "diastolic" | "pulse" | "temperatureC"; low?: number; high?: number }
export interface WardSettings {
  /** How often observations are due at each response level, in minutes. The API refuses anything longer than the RCP allows (packages/clinical-safety/src/news2.ts). */
  everyMinutes: { none: number; low: number; urgent: number; high: number; /** Under 16, pregnant, or not scored for another reason. */ unscored: number };
  /** Late, not just due, after this many minutes. */
  lateAfterMinutes: number;
  /** An alert nobody answered is sent again after this long, and again, until someone does. */
  remindMinutes: number;
  /** A medicine dose is late after this many minutes. */
  doseLateMinutes: number;
  /** Who needs a second person to check a dose: nobody unless the doctor asks for it on the order, the medicines listed below, or every dose. */
  secondCheck: "ASKED" | "LISTED" | "ALL";
  secondCheckMedicines: string[];
  /** The hour (0 to 23) at which the day of the fluid chart begins. */
  fluidDayStartsAt: number;
  ranges: OwnRange[];
}
// The gaps are within what the RCP asks for (12-hourly, 4 to 6-hourly, hourly, continuous). The other numbers are starting points for the hospital to
// change to its own policy; they are not taken from any standard. No ranges for children or in pregnancy are supplied.
export const DEFAULT_WARD_SETTINGS: WardSettings = { everyMinutes: { none: 720, low: 240, urgent: 60, high: 30, unscored: 240 }, lateAfterMinutes: 15, remindMinutes: 15, doseLateMinutes: 60, secondCheck: "ASKED", secondCheckMedicines: [], fluidDayStartsAt: 8, ranges: [] };

const KEY = "ward_care";
export async function getWardSettings(tx: TenantTx, tenantId: string): Promise<WardSettings> {
  const v = (await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: KEY } } }))?.value as Partial<WardSettings> | undefined;
  return { ...DEFAULT_WARD_SETTINGS, ...(v ?? {}), everyMinutes: { ...DEFAULT_WARD_SETTINGS.everyMinutes, ...(v?.everyMinutes ?? {}) } };
}
export async function saveWardSettings(tx: TenantTx, tenantId: string, s: WardSettings): Promise<void> {
  const value = JSON.parse(JSON.stringify(s)) as object;
  await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: KEY } }, update: { value }, create: { tenantId, key: KEY, value } });
}

/** How many times an alert should have been repeated by now. Screens use the clock itself, so a stopped worker never hides an unanswered alert. */
export const remindersDue = (since: Date, everyMinutes: number, now = new Date()) => Math.max(0, Math.floor((now.getTime() - since.getTime()) / (everyMinutes * 60_000)));

interface AlertToTell { id: string; branchId: string; level: number; doctorId: string }
/** Rings phones that use the staff app: the patient's own doctor first; from the first reminder on, or for a high score, every doctor and nurse of the branch. Says nothing about the patient. */
export async function tellWard(tx: TenantTx, tenantId: string, a: AlertToTell, reminder: number, now = new Date()): Promise<void> {
  const everyone = a.level >= 4 || reminder > 0 ? await staffHolding(tx, tenantId, a.branchId, "clinical:write", "ipd:medicines") : [];
  await enqueuePush(tx, {
    tenantId, identityIds: [a.doctorId, ...everyone], app: "staff", kind: "WARD_ALERT", title: reminder ? "A ward patient is still waiting to be seen" : "A ward patient needs to be seen", body: "Open the app to see who.",
    data: { screen: "ward", alertId: a.id }, urgent: true, dedupeKey: `ward-alert:${a.id}:${reminder}`, expiresAt: new Date(now.getTime() + 3_600_000),
  });
}

/** Sends unanswered alerts again, as often as the hospital asked, and leaves an audit row each time. */
export async function remindWardAlerts(db: PrismaClient, now = new Date(), onlyTenants?: string[]): Promise<{ reminded: number }> {
  const tenants = await db.tenant.findMany({ where: { status: { in: ["ACTIVE", "TRIAL", "SUSPENDED"] }, ...(onlyTenants ? { id: { in: onlyTenants } } : {}) }, select: { id: true } });
  let reminded = 0;
  for (const t of tenants) {
    reminded += await withTenant(db, t.id, async (tx) => {
      const { remindMinutes } = await getWardSettings(tx, t.id);
      const open = await tx.deteriorationAlert.findMany({ where: { status: "OPEN", since: { lte: new Date(now.getTime() - remindMinutes * 60_000) } }, include: { admission: { select: { doctorId: true } } }, take: 500 });
      let n = 0;
      for (const a of open) {
        const due = remindersDue(a.since, remindMinutes, now);
        // Only one worker gets to move the count, and an alert answered a moment ago is left alone.
        if (due <= a.reminders || (await tx.deteriorationAlert.updateMany({ where: { id: a.id, status: "OPEN", reminders: a.reminders }, data: { reminders: due } })).count !== 1) continue;
        await tellWard(tx, t.id, { id: a.id, branchId: a.branchId, level: a.level, doctorId: a.admission.doctorId }, due, now);
        await tx.auditLog.create({ data: { tenantId: t.id, action: "ward.alert_reminder", entity: "admission", entityId: a.admissionId, meta: { reminder: due, afterMinutes: remindMinutes } } });
        n++;
      }
      return n;
    });
  }
  return { reminded };
}
