import { slotsBetween } from "@hms/clinical-safety/doses";
import type { Feature } from "@hms/billing-core";
import { HARM, type Harm, type QualitySettings } from "@hms/contracts";
import type { TenantTx } from "@hms/db";
import { getWardSettings } from "@hms/db/ward";
import { DAY, HOUR } from "./plant";
import { inForce } from "./wardMedicines";

/**
 * Figures about the quality of care, worked out only from what the hospital already records in this product. Each says what is counted, over what, and
 * which records could not be counted because something was not written down; those are never guessed. The definitions are ours, in plain words: they are
 * not copied from any accreditation standard, and a hospital that needs another definition has to work it out itself.
 */

/** One record behind a figure. `value` is in the figure's unit; null: this record could not be counted. */
export interface Row { ref: string; what: string; at: Date; href: string; hit: boolean | null; value: number | null; weight?: number }
export interface Def {
  key: string; label: string; needs: Feature[]; unit: "min" | "h" | "days" | "%" | "per 1,000 bed days"; how: "average" | "share" | "rate";
  numerator: string; denominator: string; missing: string; /** Which way is better. */ better: "lower" | "higher" | null; note?: string;
  rows: (tx: TenantTx, o: Period) => Promise<{ rows: Row[]; denominator?: number }>;
}
export interface Period { branchIds: string[]; from: Date; to: Date; now: Date; tenantId: string; settings: QualitySettings }

const mins = (a: Date | null | undefined, b: Date | null | undefined) => (a && b && b >= a ? (b.getTime() - a.getTime()) / 60_000 : null);
const timed = (ref: string, what: string, at: Date, href: string, value: number | null): Row => ({ ref, what, at, href, value, hit: value === null ? null : true });
const flag = (ref: string, what: string, at: Date, href: string, hit: boolean | null): Row => ({ ref, what, at, href, hit, value: null });
const within = (o: Period) => ({ gte: o.from, lt: o.to });
const mine = (o: Period) => ({ branchId: { in: o.branchIds } });

/** Bed days in the period, up to this moment: every bed used, for the time it was used. */
async function bedDays(tx: TenantTx, o: Period) {
  const end = o.to < o.now ? o.to : o.now;
  const stays = await tx.bedStay.findMany({ where: { admission: mine(o), fromAt: { lt: end }, OR: [{ toAt: null }, { toAt: { gt: o.from } }] }, select: { wardName: true, bedCode: true, fromAt: true, toAt: true, admission: { select: { id: true, admissionNo: true, dischargedAt: true } } }, orderBy: { fromAt: "asc" } });
  return stays.map((s) => { const last = s.toAt ?? s.admission.dischargedAt ?? end; return { s, days: Math.max(0, (Math.min(end.getTime(), last.getTime()) - Math.max(o.from.getTime(), s.fromAt.getTime())) / DAY) }; }).filter((x) => x.days > 0);
}

export const INDICATORS: Def[] = [
  { key: "lab_time", label: "Laboratory: sample to report", needs: ["lab"], unit: "min", how: "average", better: "lower", numerator: "Minutes from the sample being collected to the report being released", denominator: "Reports released in the period", missing: "Released without a collection time",
    rows: async (tx, o) => ({ rows: (await tx.labOrder.findMany({ where: { ...mine(o), releasedAt: within(o) }, select: { id: true, orderNo: true, collectedAt: true, releasedAt: true, versions: { orderBy: { version: "asc" }, take: 1, select: { issuedAt: true } } }, orderBy: { releasedAt: "asc" } })).map((l) => timed(l.orderNo, "Lab report", l.releasedAt!, `/lab?order=${l.id}`, mins(l.collectedAt, l.versions[0]?.issuedAt ?? l.releasedAt))) }) },
  { key: "lab_critical", label: "Laboratory: critical result to a doctor's answer", needs: ["lab"], unit: "min", how: "average", better: "lower", numerator: "Minutes from a critical result to a doctor acknowledging it", denominator: "Critical results of the period that were acknowledged", missing: "Critical results nobody has acknowledged",
    rows: async (tx, o) => ({ rows: (await tx.labResultAlert.findMany({ where: { ...mine(o), kind: "CRITICAL", status: { not: "SUPERSEDED" }, raisedAt: within(o) }, include: { order: { select: { id: true, orderNo: true } }, item: { select: { testName: true } } }, orderBy: { raisedAt: "asc" } })).map((a) => timed(a.order.orderNo, a.item.testName, a.raisedAt, `/lab?order=${a.order.id}`, mins(a.raisedAt, a.informedAt ?? a.acknowledgedAt))) }) },
  { key: "lab_corrected", label: "Laboratory: reports corrected after release", needs: ["lab"], unit: "%", how: "share", better: "lower", numerator: "Reports with a corrected version", denominator: "Reports first released in the period", missing: "",
    rows: async (tx, o) => ({ rows: (await tx.labReportVersion.findMany({ where: { version: 1, issuedAt: within(o), order: mine(o) }, select: { issuedAt: true, order: { select: { id: true, orderNo: true, reportVersion: true } } }, orderBy: { issuedAt: "asc" } })).map((v) => flag(v.order.orderNo, "Lab report", v.issuedAt, `/lab?order=${v.order.id}`, v.order.reportVersion > 1)) }) },
  { key: "er_wait", label: "Emergency: arrival to doctor", needs: ["emergency"], unit: "min", how: "average", better: "lower", numerator: "Minutes from arrival to being seen by a doctor", denominator: "Arrivals of the period who were seen", missing: "Not seen, left before being seen, or the time was not marked",
    rows: async (tx, o) => ({ rows: (await tx.erVisit.findMany({ where: { ...mine(o), arrivedAt: within(o) }, select: { id: true, arrivalNo: true, arrivedAt: true, seenAt: true, triage: true }, orderBy: { arrivedAt: "asc" } })).map((v) => timed(v.arrivalNo, `Triage level ${v.triage}`, v.arrivedAt, `/emergency?visit=${v.id}`, mins(v.arrivedAt, v.seenAt))) }) },
  { key: "opd_wait", label: "OPD: check-in to being called", needs: [], unit: "min", how: "average", better: "lower", numerator: "Minutes from check-in to being called in", denominator: "Checked-in visits of the period that were called", missing: "Checked in, but nobody pressed “Call”",
    rows: async (tx, o) => ({ rows: (await tx.appointment.findMany({ where: { ...mine(o), channel: "IN_PERSON", checkedInAt: within(o), status: { not: "CANCELLED" } }, select: { id: true, tokenNo: true, checkedInAt: true, calledAt: true }, orderBy: { checkedInAt: "asc" } })).map((a) => timed(a.tokenNo ? `Token ${a.tokenNo}` : "Visit", "OPD visit", a.checkedInAt!, `/consult/${a.id}`, mins(a.checkedInAt, a.calledAt))) }) },
  { key: "bed_use", label: "Beds in use", needs: ["ipd"], unit: "%", how: "share", better: null, numerator: "Bed days used in the period, up to now", denominator: "Beds in service now × days of the period, up to now", missing: "", note: "Beds that were opened or closed during the period are counted as they are today.",
    rows: async (tx, o) => { const beds = await tx.bed.count({ where: { active: true, ward: mine(o) } }), days = Math.max(0, (Math.min(o.to.getTime(), o.now.getTime()) - o.from.getTime()) / DAY); return { rows: (await bedDays(tx, o)).map(({ s, days: d }) => ({ ref: s.admission.admissionNo, what: `${s.wardName}, bed ${s.bedCode}`, at: s.fromAt, href: `/ipd/${s.admission.id}`, hit: true, value: null, weight: d })), denominator: beds * days }; } },
  { key: "stay", label: "Average stay", needs: ["ipd"], unit: "days", how: "average", better: null, numerator: "Days from admission to discharge", denominator: "Patients discharged in the period", missing: "",
    rows: async (tx, o) => ({ rows: (await tx.admission.findMany({ where: { ...mine(o), dischargedAt: within(o) }, select: { id: true, admissionNo: true, admittedAt: true, dischargedAt: true }, orderBy: { dischargedAt: "asc" } })).map((a) => timed(a.admissionNo, "Stay", a.dischargedAt!, `/ipd/${a.id}`, (a.dischargedAt!.getTime() - a.admittedAt.getTime()) / DAY)) }) },
  { key: "return_72h", label: "Back in emergency within 72 hours", needs: ["emergency"], unit: "%", how: "share", better: "lower", numerator: "Of these, patients who came to emergency again within 72 hours", denominator: "Patients sent home in the period, from emergency or a ward", missing: "No patient record, or 72 hours are not over yet", note: "Counts every return. Whether it had to do with the first visit is for a doctor to say.",
    rows: async (tx, o) => {
      const er = await tx.erVisit.findMany({ where: { ...mine(o), status: "DISCHARGED", closedAt: within(o) }, select: { id: true, arrivalNo: true, patientId: true, closedAt: true } }), ip = await tx.admission.findMany({ where: { ...mine(o), dischargedAt: within(o), NOT: { dischargeType: "DEATH" } }, select: { id: true, admissionNo: true, patientId: true, dischargedAt: true } });
      const left = [...er.map((e) => ({ ref: e.arrivalNo, what: "From emergency", href: `/emergency?visit=${e.id}`, patientId: e.patientId, at: e.closedAt! })), ...ip.map((a) => ({ ref: a.admissionNo, what: "From a ward", href: `/ipd/${a.id}`, patientId: a.patientId as string | null, at: a.dischargedAt! }))].sort((a, b) => a.at.getTime() - b.at.getTime());
      const back = await tx.erVisit.findMany({ where: { patientId: { in: [...new Set(left.map((l) => l.patientId).filter((x): x is string => !!x))] }, arrivedAt: { gte: o.from, lt: new Date(o.to.getTime() + 72 * HOUR) } }, select: { patientId: true, arrivedAt: true } });
      return { rows: left.map((l) => { const until = l.at.getTime() + 72 * HOUR, came = back.some((b) => b.patientId === l.patientId && b.arrivedAt > l.at && b.arrivedAt.getTime() <= until); return flag(l.ref, l.what, l.at, l.href, !l.patientId ? null : came ? true : until > o.now.getTime() ? null : false); }) };
    } },
  { key: "doses", label: "Ward medicines late or not recorded", needs: ["ipd"], unit: "%", how: "share", better: "lower", numerator: "Of these, doses recorded later than the ward's limit or not recorded at all", denominator: "Doses due in the period to patients in the wards", missing: "", note: "A dose withheld or refused with a reason is not late. The limit is set under Settings, Wards.",
    rows: async (tx, o) => {
      const late = (await getWardSettings(tx, o.tenantId)).doseLateMinutes * 60_000, end = new Date(Math.min(o.to.getTime() - 1, o.now.getTime() - late));
      const orders = await tx.medicineOrder.findMany({ where: { admission: mine(o), kind: { in: ["REGULAR", "ONCE"] }, startAt: { lte: end }, OR: [{ stoppedAt: null }, { stoppedAt: { gt: o.from } }] }, select: { id: true, kind: true, times: true, everyDays: true, startAt: true, stopAt: true, stoppedAt: true, name: true, dose: true, admission: { select: { id: true, admissionNo: true, dischargedAt: true } }, doses: { where: { dueAt: { gte: o.from, lt: o.to } } } } });
      return { rows: orders.flatMap((x) => {
        const done = new Map(inForce(x.doses).filter((d) => d.outcome !== "NOT_DONE").map((d) => [d.dueAt!.getTime(), d])), out = x.admission!.dischargedAt;
        return slotsBetween({ ...x, stopAt: out && (!x.stopAt || out < x.stopAt) ? out : x.stopAt }, o.from, end).map((s) => { const d = done.get(s.getTime()); return flag(x.admission!.admissionNo, `${x.name} ${x.dose}${d ? "" : ", not recorded"}`, s, `/ipd/${x.admission!.id}`, !d || d.at.getTime() - s.getTime() > late); });
      }).sort((a, b) => a.at.getTime() - b.at.getTime()) };
    } },
  { key: "alerts", label: "Early-warning alerts answered in time", needs: ["ipd"], unit: "%", how: "share", better: "higher", numerator: "Of these, alerts somebody answered within the time you set", denominator: "Alerts raised in the wards in the period", missing: "", note: "The time is set on this page; until then it is the ward's reminder interval.",
    rows: async (tx, o) => {
      const limit = o.settings.alertMinutes ?? (await getWardSettings(tx, o.tenantId)).remindMinutes;
      // An alert that gave way to a newer one before the time was over was not left waiting.
      const rows = await tx.deteriorationAlert.findMany({ where: { ...mine(o), since: within(o), status: { not: "SUPERSEDED" } }, include: { admission: { select: { id: true, admissionNo: true } } }, orderBy: { since: "asc" } });
      return { rows: rows.map((a) => { const m = mins(a.since, a.acknowledgedAt); return flag(a.admission.admissionNo, a.kind === "LIMIT" ? "Outside a set limit" : `Score ${a.score}`, a.since, `/ipd/${a.admission.id}`, m !== null ? m <= limit : o.now.getTime() - a.since.getTime() <= limit * 60_000 ? null : false); }) };
    } },
  { key: "theatre_check", label: "Operations with the whole safety checklist", needs: ["ot"], unit: "%", how: "share", better: "higher", numerator: "Of these, with sign in, time out and sign out recorded", denominator: "Operations completed in the period", missing: "",
    rows: async (tx, o) => ({ rows: (await tx.surgery.findMany({ where: { ...mine(o), status: "COMPLETED", endedAt: within(o) }, select: { id: true, procedure: true, endedAt: true, checks: { select: { phase: true } } }, orderBy: { endedAt: "asc" } })).map((s) => { const p = new Set(s.checks.map((c) => c.phase)); return flag(s.procedure, ["SIGN_IN", "TIME_OUT", "SIGN_OUT"].filter((x) => !p.has(x)).map((x) => `No ${x.toLowerCase().replace("_", " ")}`).join(", ") || "Complete", s.endedAt!, `/theatre?surgery=${s.id}`, p.has("SIGN_IN") && p.has("TIME_OUT") && p.has("SIGN_OUT")); }) }) },
  { key: "discharge_time", label: "Time a discharge takes", needs: ["ipd"], unit: "h", how: "average", better: "lower", numerator: "Hours from the discharge being started to the patient leaving", denominator: "Patients discharged in the period whose discharge was started on the screen first", missing: "Discharged without a started discharge",
    rows: async (tx, o) => ({ rows: (await tx.admission.findMany({ where: { ...mine(o), dischargedAt: within(o) }, select: { id: true, admissionNo: true, dischargedAt: true, dischargePlan: { select: { createdAt: true } } }, orderBy: { dischargedAt: "asc" } })).map((a) => { const m = mins(a.dischargePlan?.createdAt, a.dischargedAt); return timed(a.admissionNo, "Discharge", a.dischargedAt!, `/ipd/${a.id}`, m === null ? null : m / 60); }) }) },
  { key: "incidents", label: "Incidents for every 1,000 bed days", needs: ["ipd"], unit: "per 1,000 bed days", how: "rate", better: null, numerator: "Incidents that happened in the period, near misses included", denominator: "Bed days used in the period", missing: "", note: "More reports can mean that people report more. Read it together with the harm.",
    rows: async (tx, o) => ({ rows: (await tx.incident.findMany({ where: { ...mine(o), happenedAt: within(o) }, select: { id: true, incidentNo: true, harm: true, happenedAt: true }, orderBy: { happenedAt: "asc" } })).map((i) => flag(i.incidentNo, HARM[i.harm as Harm].label, i.happenedAt, `/quality?incident=${i.id}`, true)), denominator: (await bedDays(tx, o)).reduce((a, d) => a + d.days, 0) }) },
];

export interface Figure { key: string; label: string; unit: Def["unit"]; better: Def["better"]; numeratorText: string; denominatorText: string; missingText: string; note: string | null; value: number | null; median: number | null; numerator: number; denominator: number; missing: number }
const tidy = (n: number) => Math.round(n * 10) / 10;
export function figure(d: Def, r: { rows: Row[]; denominator?: number }): Figure {
  const counted = r.rows.filter((x) => x.hit !== null), sum = d.how === "average" ? counted.reduce((a, x) => a + (x.value ?? 0), 0) : counted.reduce((a, x) => a + (x.hit ? x.weight ?? 1 : 0), 0), over = r.denominator ?? counted.length;
  const sorted = counted.map((x) => x.value ?? 0).sort((a, b) => a - b), mid = sorted.length >> 1;
  return {
    key: d.key, label: d.label, unit: d.unit, better: d.better, numeratorText: d.numerator, denominatorText: d.denominator, missingText: d.missing, note: d.note ?? null, numerator: tidy(sum), denominator: tidy(over), missing: r.rows.length - counted.length,
    value: over > 0 ? tidy((sum / over) * (d.how === "share" ? 100 : d.how === "rate" ? 1000 : 1)) : null, median: d.how === "average" && sorted.length ? tidy(sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2) : null,
  };
}
