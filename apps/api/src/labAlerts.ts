import type { FastifyRequest } from "fastify";
import type { Prisma, PrismaClient, TenantTx } from "@hms/db";
import { getLabSettings } from "@hms/db/lab";
import { hasPermission } from "./authz";
import { staff } from "./guards";

const alertInclude = {
  patient: { select: { id: true, fullName: true, patientNo: true } },
  order: { select: { id: true, orderNo: true, status: true, reportVersion: true, collectedAt: true } },
  branch: { select: { name: true } },
  item: { select: { testName: true, revision: true } },
  result: { select: { resultValue: true, resultText: true, flag: true, unit: true, refRange: true, reason: true, kind: true, notes: true } },
} satisfies Prisma.LabResultAlertInclude;
export type AlertRow = Prisma.LabResultAlertGetPayload<{ include: typeof alertInclude }>;

export const isMine = (a: { doctorId: string | null; admissionDoctorId: string | null }, me: string) => a.doctorId === me || a.admissionDoctorId === me;

/**
 * Alerts a request may see: the branches it is reading from, plus the caller's own patients in any branch they work in, so that
 * switching branch never hides a doctor's own critical result. A laboratory supervisor answers for overdue alerts in every branch they work in.
 */
export const alertScope = (req: FastifyRequest): Prisma.LabResultAlertWhereInput => ownAlerts(req, "lab:verify");
/** The rule itself, for any kind of result alert: `supervisor` is the permission that answers for overdue ones. */
export const ownAlerts = (req: FastifyRequest, supervisor: string) => {
  const everyBranch = { branchId: { in: req.access!.allowed.map((b) => b.id) } };
  if (hasPermission(req, supervisor)) return everyBranch;
  return { OR: [{ branchId: { in: req.access!.branchIds } }, { ...everyBranch, doctorId: staff(req).sub }, { ...everyBranch, admissionDoctorId: staff(req).sub }] };
};

/** Open alerts are never cut off at a page: the ones that would fall off the end are the oldest, which nobody has dealt with. */
export const ALL_OPEN = 2_000;
export const findAlerts = (tx: TenantTx, where: Prisma.LabResultAlertWhereInput, take = 100) =>
  tx.labResultAlert.findMany({ where, include: alertInclude, orderBy: [{ raisedAt: "desc" }], take });

/** Late: a critical value nobody has acknowledged within the time the hospital allows. Worked out from the clock on every read. */
export const isEscalated = (a: { kind: string; status: string; raisedAt: Date }, minutes: number, now = new Date()) =>
  a.status === "OPEN" && a.kind === "CRITICAL" && now.getTime() - a.raisedAt.getTime() >= minutes * 60_000;

export const valueText = (r: { resultValue: unknown; resultText: string | null; unit?: string | null } | null | undefined) =>
  !r || (r.resultValue === null && r.resultText === null) ? null : `${r.resultValue !== null ? Number(r.resultValue) : r.resultText}${r.unit ? ` ${r.unit}` : ""}`;

/** Who may close an alert on screen: its own doctor, another doctor covering, or a laboratory supervisor. The laboratory records phone calls. */
export const canAcknowledge = (req: FastifyRequest, a: { doctorId: string | null; admissionDoctorId: string | null }) =>
  isMine(a, staff(req).sub) || hasPermission(req, "clinical:write") || hasPermission(req, "lab:verify");
export const canRecordCall = (req: FastifyRequest) => hasPermission(req, "lab:write") || hasPermission(req, "lab:verify");

/** Adds names, the value before the change and the value in force now, so a corrected alert always shows both. */
export async function presentAlerts(db: PrismaClient, tx: TenantTx, req: FastifyRequest, rows: AlertRow[]) {
  if (rows.length === 0) return [];
  const { criticalEscalateMinutes } = await getLabSettings(tx, staff(req).tid);
  const now = new Date();
  const revs = await tx.labResultRevision.findMany({ where: { itemId: { in: [...new Set(rows.map((r) => r.itemId))] } }, select: { itemId: true, revision: true, resultValue: true, resultText: true, flag: true, unit: true, reason: true, kind: true, enteredAt: true } });
  const rev = (itemId: string, revision: number | null) => {
    const r = revision ? revs.find((x) => x.itemId === itemId && x.revision === revision) : undefined;
    return r ? { value: valueText(r), flag: r.flag, reason: r.reason, kind: r.kind, at: r.enteredAt } : null;
  };
  const people = await db.identity.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.doctorId, r.admissionDoctorId, r.raisedBy, r.acknowledgedBy]).filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } });
  const name = (id: string | null) => (id ? people.find((p) => p.id === id)?.fullName ?? null : null);
  return rows.map((a) => ({
    id: a.id, kind: a.kind, status: a.status, raisedAt: a.raisedAt, raisedByName: name(a.raisedBy),
    mine: isMine(a, staff(req).sub), escalated: isEscalated(a, criticalEscalateMinutes, now), escalateMinutes: criticalEscalateMinutes, noDoctor: !a.doctorId && !a.admissionDoctorId,
    patient: a.patient, order: a.order, branchName: a.branch.name, itemId: a.itemId, testName: a.item.testName,
    value: valueText(a.result), flag: a.result.flag, refRange: a.result.refRange, reason: a.result.reason, withdrawn: a.result.kind === "WITHDRAWN",
    previous: rev(a.itemId, a.previousRevision), current: a.item.revision === a.revision ? null : rev(a.itemId, a.item.revision),
    doctorName: name(a.doctorId), admissionDoctorName: name(a.admissionDoctorId),
    acknowledged: a.acknowledgedAt ? { at: a.acknowledgedAt, byName: name(a.acknowledgedBy), via: a.ackVia, action: a.actionTaken, informedName: a.informedName, informedAt: a.informedAt } : null,
    supersededAt: a.supersededAt,
    canAcknowledge: a.status === "OPEN" && canAcknowledge(req, a), canRecordCall: a.status === "OPEN" && canRecordCall(req),
  }));
}

const rank = { critical: 0, warning: 1 } as const;
/** The bell's laboratory lines: the caller's own patients one by one, and everybody else's in one line. */
export async function labInbox(tx: TenantTx, req: FastifyRequest) {
  const me = staff(req).sub;
  const { criticalEscalateMinutes: limit } = await getLabSettings(tx, staff(req).tid);
  const rows = await findAlerts(tx, { status: "OPEN", ...alertScope(req) }, ALL_OPEN);
  const out: { key: string; severity: "critical" | "warning"; title: string; detail: string; href: string; count?: number }[] = [];
  const mine = rows.filter((a) => isMine(a, me));
  const words = (f: string | null) => (f ? ` (${f.toLowerCase().replace("_", " ")})` : "");
  for (const a of mine.slice(0, 5)) {
    out.push(a.kind === "CRITICAL"
      ? { key: `lab-alert:${a.id}`, severity: "critical", title: `${a.item.testName} ${valueText(a.result)}${words(a.result.flag)}: ${a.patient.fullName}`, detail: `${a.order.orderNo}. Your patient. Acknowledge it and say what you did.`, href: "/lab?tab=alerts" }
      : { key: `lab-alert:${a.id}`, severity: "warning", title: `${a.item.testName} was corrected: ${a.patient.fullName}`, detail: `${a.order.orderNo}. The value now is ${valueText(a.result) ?? "withdrawn"}. Check anything you decided on the old one.`, href: "/lab?tab=alerts" });
  }
  if (mine.length > 5) out.push({ key: "lab-alert:more", severity: "critical", title: `${mine.length - 5} more lab alerts for your patients`, detail: "Open the list to acknowledge them.", href: "/lab?tab=alerts", count: mine.length - 5 });
  const rest = rows.filter((a) => a.kind === "CRITICAL" && !isMine(a, me));
  const late = rest.filter((a) => isEscalated(a, limit)).length;
  const orphan = rest.filter((a) => !a.doctorId && !a.admissionDoctorId).length;
  if (rest.length) {
    const why = [late ? `${late} waiting longer than ${limit} minutes` : null, orphan ? `${orphan} with no doctor on the order` : null].filter(Boolean).join(", ");
    out.push({ key: "lab-critical", severity: "critical", title: `${rest.length} critical lab result${rest.length > 1 ? "s" : ""} not acknowledged`, detail: `${why ? `${why}. ` : ""}Make sure a doctor has been told.`, href: "/lab?tab=alerts", count: rest.length });
  }
  const changed = rows.filter((a) => a.kind === "CHANGED" && !isMine(a, me) && !a.doctorId && !a.admissionDoctorId).length;
  if (changed && hasPermission(req, "lab:verify")) out.push({ key: "lab-changed", severity: "warning", title: `${changed} corrected lab result${changed > 1 ? "s" : ""} with no doctor to tell`, detail: "Let the patient know, then acknowledge.", href: "/lab?tab=alerts", count: changed });
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
