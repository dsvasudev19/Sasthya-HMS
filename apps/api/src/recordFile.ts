import type { AutoCheck, ChecklistItem } from "@hms/contracts";
import { DEFAULT_CHECKLIST } from "@hms/contracts";
import type { Prisma, TenantTx } from "@hms/db";
import { httpError } from "./util";

const DAY = 86_400_000, KEY = "records";
export interface RecordSettings { checklist: ChecklistItem[]; retentionYears: number | null; deficiencyDays: number; printCodes: boolean }
export async function getRecordSettings(tx: TenantTx, tenantId: string): Promise<RecordSettings> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: KEY } } });
  return { checklist: DEFAULT_CHECKLIST, retentionYears: null, deficiencyDays: 7, printCodes: false, ...((row?.value as Partial<RecordSettings> | undefined) ?? {}) };
}
export const RECORDS_KEY = KEY;

export const fileInclude = {
  patient: { select: { id: true, fullName: true, patientNo: true, gender: true, dateOfBirth: true, dobEstimated: true } },
  admission: { include: { surgeries: { select: { id: true, procedure: true, status: true, outcome: true, startedAt: true, scheduledStart: true, surgeonId: true } }, erVisit: { select: { id: true } }, stays: { orderBy: { fromAt: "asc" } } } },
  items: true, deficiencies: { orderBy: { raisedAt: "asc" } },
} satisfies Prisma.RecordFileInclude;
export type FileRow = Prisma.RecordFileGetPayload<{ include: typeof fileInclude }>;

export interface ItemState { key: string; label: string; auto: AutoCheck | null; state: "PRESENT" | "MISSING" | "NOT_NEEDED"; /** How we know: seen by the system, or ticked by a person. */ by: "SYSTEM" | "PERSON" | null; note: string | null; markedBy: string | null; markedAt: Date | null; mayTick: boolean }
/** What only the record itself can settle: a tick on paper does not make a diagnosis coded or a death registered. */
const STRICT: AutoCheck[] = ["FINAL_CODED", "DEATH_ENTERED"];

/** Works out where each file stands. Read in a few queries however many files there are. */
export async function fileStates(tx: TenantTx, tenantId: string, files: FileRow[]): Promise<Map<string, { items: ItemState[]; missing: number; coded: boolean; mlc: boolean; death: boolean; keepUntil: Date | null }>> {
  const { checklist, retentionYears } = await getRecordSettings(tx, tenantId);
  if (!files.length) return new Map();
  const stays = files.map((f) => f.admissionId), patients = [...new Set(files.map((f) => f.patientId))], ers = files.flatMap((f) => f.admission.erVisit.map((v) => v.id));
  const [dx, procedures, consents, labs, scans, deaths, mlcs] = [
    await tx.diagnosis.findMany({ where: { admissionId: { in: stays }, endedAt: null, stage: "FINAL", role: "PRINCIPAL" }, select: { admissionId: true, code: true } }),
    await tx.procedureDone.groupBy({ by: ["admissionId"], where: { admissionId: { in: stays }, endedAt: null }, _count: { _all: true } }),
    await tx.patientDocument.findMany({ where: { patientId: { in: patients }, kind: "CONSENT", removedAt: null }, select: { patientId: true, createdAt: true } }),
    await tx.labOrder.findMany({ where: { patientId: { in: patients }, status: { notIn: ["CANCELLED", "RELEASED"] } }, select: { patientId: true, createdAt: true } }),
    await tx.imagingOrder.findMany({ where: { patientId: { in: patients }, status: { notIn: ["CANCELLED", "RELEASED"] } }, select: { patientId: true, createdAt: true } }),
    await tx.deathEntry.findMany({ where: { patientId: { in: patients } }, select: { patientId: true } }),
    await tx.mlcCase.findMany({ where: { OR: [{ admissionId: { in: stays } }, { erVisitId: { in: ers } }] }, select: { admissionId: true, erVisitId: true } }),
  ];
  return new Map(files.map((f) => {
    const a = f.admission, during = (r: { patientId: string; createdAt: Date }, slack = 0) => r.patientId === f.patientId && r.createdAt.getTime() >= a.admittedAt.getTime() - DAY && r.createdAt.getTime() <= (a.dischargedAt?.getTime() ?? Date.now()) + slack;
    const operations = a.surgeries.filter((s) => s.status === "COMPLETED"), death = a.dischargeType === "DEATH", mlc = mlcs.some((m) => m.admissionId === f.admissionId || a.erVisit.some((v) => v.id === m.erVisitId));
    const coded = dx.some((d) => d.admissionId === f.admissionId && d.code);
    const seen: Record<AutoCheck, () => boolean> = {
      SUMMARY: () => a.summary !== null, FINAL_CODED: () => coded, PROCEDURES_CODED: () => (procedures.find((p) => p.admissionId === f.admissionId)?._count._all ?? 0) >= operations.length,
      CONSENT_FILED: () => consents.some((c) => during(c, 60 * DAY)), SURGERY_NOTES: () => operations.every((s) => !!s.outcome), TESTS_REPORTED: () => ![...labs, ...scans].some((r) => during(r)), DEATH_ENTERED: () => deaths.some((d) => d.patientId === f.patientId),
    };
    const applies = { ALWAYS: true, SURGERY: operations.length > 0, DEATH: death, MLC: mlc };
    const items = checklist.filter((c) => applies[c.when]).map((c): ItemState => {
      const mark = f.items.find((i) => i.itemKey === c.key), ok = c.auto ? seen[c.auto]() : false, strict = !!c.auto && STRICT.includes(c.auto);
      const state = mark?.state === "NOT_NEEDED" ? "NOT_NEEDED" : ok || (!strict && mark?.state === "PRESENT") ? "PRESENT" : "MISSING";
      return { key: c.key, label: c.label, auto: c.auto, state, by: ok && state === "PRESENT" ? "SYSTEM" : mark ? "PERSON" : null, note: mark?.note ?? null, markedBy: mark?.markedBy ?? null, markedAt: mark?.markedAt ?? null, mayTick: !strict };
    });
    const keepUntil = retentionYears && a.dischargedAt ? new Date(Date.UTC(a.dischargedAt.getUTCFullYear() + retentionYears, a.dischargedAt.getUTCMonth(), a.dischargedAt.getUTCDate())) : null;
    return [f.id, { items, missing: items.filter((i) => i.state === "MISSING").length, coded, mlc, death, keepUntil }];
  }));
}

/** Takes the file for this transaction. */
export async function lockFile(tx: TenantTx, where: { id: string } | { admissionId: string }, branchIds: string[]) {
  const [k, v] = "id" in where ? ["id", where.id] : ["admission_id", where.admissionId];
  const rows = await tx.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM hms.record_files WHERE ${k} = $1::uuid AND branch_id = ANY($2::uuid[]) FOR UPDATE`, v, branchIds); // the column is one of two fixed words
  if (!rows.length) throw httpError(404, "Case file not found");
  return tx.recordFile.findUniqueOrThrow({ where: { id: rows[0]!.id }, include: fileInclude });
}

/** Closes what a doctor was asked for once it is there, with the task that asked for it. */
export async function settleDeficiencies(tx: TenantTx, f: { id: string }, present: string[], by: string) {
  const open = await tx.recordDeficiency.findMany({ where: { fileId: f.id, resolvedAt: null, itemKey: { in: present } } });
  if (!open.length) return;
  const now = new Date();
  await tx.recordDeficiency.updateMany({ where: { id: { in: open.map((d) => d.id) } }, data: { resolvedAt: now, resolvedBy: by } });
  await tx.task.updateMany({ where: { id: { in: open.map((d) => d.taskId).filter((x): x is string => !!x) }, status: "OPEN" }, data: { status: "DONE", completedAt: now, completedBy: by } });
}
