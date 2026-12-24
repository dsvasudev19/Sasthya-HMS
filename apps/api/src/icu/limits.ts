import { FIELD, limitsFor, meanFromCuff, outsideOf, WARD_FIELDS, type Limit } from "@hms/clinical-safety/icu";
import type { Admission, TenantTx } from "@hms/db";
import { getWardSettings, remindersDue, tellWard } from "@hms/db/ward";
import { getIcuSettings } from "./settings";

export interface Crossed { field: string; side: "LOW" | "HIGH"; value: number; limit: number; at: string; /** The entry the value came from. */ from: string; urgent: boolean }
/** "Pulse 134, above 120". */
export const sayOne = (c: Pick<Crossed, "field" | "side" | "value" | "limit">) => { const f = FIELD.get(c.field); return `${f?.label ?? c.field} ${c.value}${f?.unit ? ` ${f.unit}` : ""}, ${c.side === "LOW" ? "below" : "above"} ${c.limit}`; };
export const sayCrossed = (list: Crossed[]) => (list.length ? `${sayOne(list[0]!)}${list.length > 1 ? ` and ${list.length - 1} more` : ""}` : "outside a limit");

export interface Latest { value: number | null; choice: string | null; at: Date; from: string; /** Not measured but worked out from the cuff pressure. */ fromCuff?: boolean }
/** The newest value of every reading of each stay, from the hourly chart and from the ward's own observations alike. */
export async function latestValues(tx: TenantTx, admissionIds: string[], since: Date): Promise<Map<string, Map<string, Latest>>> {
  const out = new Map(admissionIds.map((id) => [id, new Map<string, Latest>()]));
  if (!admissionIds.length) return out;
  const rows = await tx.$queryRaw<{ id: string; admission_id: string; field: string; value: string | null; choice: string | null; at: Date }[]>`
    SELECT DISTINCT ON (r.admission_id, r.field) r.id, r.admission_id, r.field, r.value::text, r.choice, r.at FROM hms.icu_readings r
     WHERE r.admission_id = ANY(${admissionIds}::uuid[]) AND r.at >= ${since} AND NOT r.withdrawn AND NOT EXISTS (SELECT 1 FROM hms.icu_readings c WHERE c.tenant_id = r.tenant_id AND c.corrects_id = r.id)
     ORDER BY r.admission_id, r.field, r.at DESC, r.id DESC`;
  for (const r of rows) out.get(r.admission_id)!.set(r.field, { value: r.value === null ? null : Number(r.value), choice: r.choice, at: r.at, from: r.id });
  const sets = await tx.$queryRaw<{ id: string; admission_id: string; key: string; v: number | string; at: Date }[]>`
    SELECT DISTINCT ON (n.admission_id, e.key) n.id, n.admission_id, e.key, e.value AS v, COALESCE(n.recorded_at, n.created_at) AS at FROM hms.admission_notes n, jsonb_each(n.vitals) e
     WHERE n.admission_id = ANY(${admissionIds}::uuid[]) AND n.kind = 'VITALS' AND NOT n.withdrawn AND COALESCE(n.recorded_at, n.created_at) >= ${since} AND e.key = ANY(${WARD_FIELDS})
       AND NOT EXISTS (SELECT 1 FROM hms.admission_notes c WHERE c.tenant_id = n.tenant_id AND c.corrects_id = n.id)
     ORDER BY n.admission_id, e.key, at DESC, n.id DESC`;
  for (const s of sets) out.get(s.admission_id)!.set(s.key, { value: typeof s.v === "number" ? s.v : null, choice: typeof s.v === "string" ? s.v : null, at: s.at, from: s.id });
  for (const m of out.values()) {
    const up = m.get("systolic"), low = m.get("diastolic"), map = m.get("map");
    if (up && low && up.from === low.from && (!map || map.at < up.at)) m.set("map", { value: meanFromCuff(up.value!, low.value!), choice: null, at: up.at, from: up.from, fromCuff: true });
  }
  return out;
}

export async function patientLimits(tx: TenantTx, admissionId: string) { return tx.icuLimit.findFirst({ where: { admissionId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }); }
export async function limitsInForce(tx: TenantTx, tenantId: string, admissionId: string): Promise<Limit[]> {
  return limitsFor((await getIcuSettings(tx, tenantId)).limits, ((await patientLimits(tx, admissionId))?.limits as Limit[] | undefined) ?? []);
}

const same = (a: Pick<Crossed, "field" | "side">, b: Pick<Crossed, "field" | "side">) => a.field === b.field && a.side === b.side;
/**
 * Looks at the newest value of every reading that has a limit, and raises, replaces or leaves the alert, by the ward's own rules: one open alert for each
 * stay, open until a named person says what they did, repeated until then. Only for a patient in an intensive care bed. Readings a device sent do not
 * count before somebody has accepted them: until then the alarms are the monitor's own. The caller holds the stay.
 */
export async function settleLimits(tx: TenantTx, a: Admission, replaced: string[] = [], now = new Date()): Promise<void> {
  if (a.status !== "ADMITTED" || !(await tx.bedStay.count({ where: { admissionId: a.id, toAt: null, intensive: true } }))) return;
  const limits = await limitsInForce(tx, a.tenantId, a.id);
  const open = await tx.deteriorationAlert.findFirst({ where: { admissionId: a.id, status: "OPEN", kind: "LIMIT" } }), was = (open?.detail as Crossed[] | null) ?? [];
  if (!limits.length && !open) return;
  const latest = (await latestValues(tx, [a.id], new Date(now.getTime() - 24 * 3_600_000))).get(a.id)!;
  const crossed = limits.flatMap((l): Crossed[] => { const v = latest.get(l.field), side = v?.value == null ? null : outsideOf(l, v.value); return side ? [{ field: l.field, side, value: v!.value!, limit: (side === "LOW" ? l.low : l.high)!, at: v!.at.toISOString(), from: v!.from, urgent: !!l.urgent }] : []; });
  if (!crossed.length) {
    // Looking better does not answer an alert. Only when the entry it came from turned out to be wrong does it go by itself.
    if (open && was.every((c) => replaced.includes(c.from))) await tx.deteriorationAlert.update({ where: { id: open.id }, data: { status: "SUPERSEDED" } });
    return;
  }
  if (open && crossed.every((c) => was.some((w) => same(w, c) && w.from === c.from)) && was.every((w) => !replaced.includes(w.from))) return;
  if (!open) {
    const { againMinutes } = await getIcuSettings(tx, a.tenantId);
    const last = await tx.deteriorationAlert.findFirst({ where: { admissionId: a.id, status: "ACKNOWLEDGED", kind: "LIMIT" }, orderBy: { acknowledgedAt: "desc" } });
    // Somebody has come for this already. It is raised again when another reading crosses its limit, or this one is still out when the time is up.
    if (last && last.acknowledgedAt!.getTime() > now.getTime() - againMinutes * 60_000 && crossed.every((c) => ((last.detail as Crossed[] | null) ?? []).some((w) => same(w, c)))) return;
  } else await tx.deteriorationAlert.update({ where: { id: open.id }, data: { status: "SUPERSEDED" } });
  const settings = await getWardSettings(tx, a.tenantId), since = open?.since ?? now, level = crossed.some((c) => c.urgent) ? 4 : 3;
  const alert = await tx.deteriorationAlert.create({ data: { tenantId: a.tenantId, branchId: a.branchId, admissionId: a.id, kind: "LIMIT", detail: JSON.parse(JSON.stringify(crossed)) as never, level, score: 0, complete: true, since, reminders: remindersDue(since, settings.remindMinutes, now) } });
  if (!open || level > open.level || crossed.some((c) => !was.some((w) => same(w, c)))) await tellWard(tx, a.tenantId, { id: alert.id, branchId: a.branchId, level, doctorId: a.doctorId }, 0, now);
}
