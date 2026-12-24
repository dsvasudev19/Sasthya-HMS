import type { FastifyRequest } from "fastify";
import { bloodFits, groupText, type Abo, type BloodComponent, type Recipient, type Rh } from "@hms/clinical-safety";
import type { BloodCentre, BloodCrossmatch, BloodGrouping, BloodRequest, BloodUnit, TenantTx } from "@hms/db";
import { staff } from "./guards";
import { httpError } from "./util";

export const RED_CELLS = ["RED_CELLS", "WHOLE_BLOOD"];
export const LIVE_ISSUE = ["ISSUED", "RUNNING"];
const HOUR = 3_600_000;

export const centreOf = async (tx: TenantTx, branchId: string): Promise<BloodCentre> => {
  const c = await tx.bloodCentre.findFirst({ where: { branchId } });
  if (!c) throw httpError(409, "The blood bank is not set up for this branch yet. Enter its details first.", { code: "BLOOD_NOT_SET_UP" });
  return c;
};
/** Collecting and processing blood needs a licence (Drugs Rules 1945, rule 122F and following); a storage centre only keeps and issues what it receives. */
export const licensedCentre = async (tx: TenantTx, branchId: string): Promise<BloodCentre> => {
  const c = await centreOf(tx, branchId);
  if (c.kind !== "LICENSED") throw httpError(409, "This is a storage centre. Only a licensed blood centre may take blood from donors.", { code: "NOT_LICENSED" });
  if (c.licenceValidUntil && c.licenceValidUntil.getTime() + 24 * HOUR < Date.now()) throw httpError(409, "The blood centre's licence has run out. Enter the renewed licence before taking blood.", { code: "LICENCE_EXPIRED" });
  return c;
};

/** Takes the row for this transaction, so that of two people working on one bag or one request the second sees what the first did. */
export async function lockUnit(tx: TenantTx, id: string, branchIds: string[]): Promise<BloodUnit> {
  const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.blood_units WHERE id = ${id}::uuid AND branch_id = ANY(${branchIds}::uuid[]) FOR UPDATE`;
  if (!r.length) throw httpError(404, "Blood unit not found");
  return tx.bloodUnit.findUniqueOrThrow({ where: { id } });
}
export async function lockRequest(tx: TenantTx, id: string, branchIds: string[], open = true): Promise<BloodRequest & { patient: { id: string; fullName: string; patientNo: string; bloodGroup: string | null } }> {
  const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.blood_requests WHERE id = ${id}::uuid AND branch_id = ANY(${branchIds}::uuid[]) FOR UPDATE`;
  if (!r.length) throw httpError(404, "Request not found");
  const q = await tx.bloodRequest.findUniqueOrThrow({ where: { id }, include: { patient: { select: { id: true, fullName: true, patientNo: true, bloodGroup: true } } } });
  if (open && q.status === "CANCELLED") throw httpError(409, "This request was cancelled");
  return q;
}
export async function lockIssue(tx: TenantTx, id: string, branchIds: string[]) {
  const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.blood_issues WHERE id = ${id}::uuid AND branch_id = ANY(${branchIds}::uuid[]) FOR UPDATE`;
  if (!r.length) throw httpError(404, "Issued unit not found");
  return tx.bloodIssue.findUniqueOrThrow({ where: { id }, include: { unit: true, request: true, patient: { select: { id: true, fullName: true, patientNo: true } } } });
}

const parseGroup = (g: string | null | undefined): { abo: Abo; rh: Rh } | null => { const m = /^(A|B|AB|O)([+-])$/.exec(g ?? ""); return m ? { abo: m[1] as Abo, rh: m[2] === "+" ? "POS" : "NEG" } : null; };

export interface PatientGroup extends Recipient { /** Known well enough to choose blood by. */ settled: boolean; /** The newest sample is still young enough to cross-match with. */ grouping: BloodGrouping | null; validUntil: Date | null; warning: string | null }
/**
 * The group blood may be chosen by. It must come from a sample tested here for this patient. When it differs from what was found before, on an earlier sample or in
 * the patient's record, one of the two is the wrong person's: the group counts as not known until a second, separate sample agrees with the newest one.
 */
export async function patientGroup(tx: TenantTx, patient: { id: string; bloodGroup: string | null }, sampleHours: number): Promise<PatientGroup> {
  const rows = await tx.bloodGrouping.findMany({ where: { patientId: patient.id }, orderBy: [{ testedAt: "desc" }, { id: "desc" }], take: 20 });
  const last = rows[0], none = { abo: null, rh: null, settled: false, grouping: null, validUntil: null };
  if (!last) return { ...none, warning: "The patient's group is not tested yet." };
  const other = rows.find((r) => r.sampleNo !== last.sampleNo), record = parseGroup(patient.bloodGroup);
  const agrees = (g: { abo: string; rh: string }) => g.abo === last.abo && g.rh === last.rh;
  const validUntil = new Date(last.sampleTakenAt.getTime() + sampleHours * HOUR);
  const base = { grouping: validUntil > new Date() ? last : null, validUntil };
  if (rows.some((r) => r.sampleNo === last.sampleNo && !agrees(r))) return { ...none, ...base, warning: `Sample ${last.sampleNo} gave two different groups. Take a new sample.` };
  if (other ? !agrees(other) : record && !agrees(record))
    return { ...none, ...base, warning: `The newest sample is ${groupText(last.abo, last.rh)}, but ${other ? `sample ${other.sampleNo} was ${groupText(other.abo, other.rh)}` : `the patient's record says ${patient.bloodGroup}`}. Take a second sample from the patient before any blood is chosen.` };
  return { abo: last.abo as Abo, rh: last.rh as Rh, antibodyScreen: last.antibodyScreen as Recipient["antibodyScreen"], settled: true, ...base, warning: !other && !record ? "Grouped on one sample only. A second sample from the patient guards against a mix-up." : base.grouping ? null : "The sample is too old to cross-match with. Take a new one." };
}

export const usable = (u: { status: string; expiresAt: Date }, now = new Date()) => ["AVAILABLE", "RESERVED"].includes(u.status) && u.expiresAt > now;

/** Bags whose cross-match has run out, or was never used, go back on the shelf. */
export async function freeLapsed(tx: TenantTx, branchIds: string[]): Promise<void> {
  const old = await tx.bloodCrossmatch.findMany({ where: { result: "COMPATIBLE", endedAt: null, validUntil: { lt: new Date() }, unit: { status: "RESERVED", branchId: { in: branchIds } } }, select: { id: true, unitId: true } });
  for (const x of old) await endReservation(tx, x);
}
export async function endReservation(tx: TenantTx, x: { id: string; unitId: string }) {
  await tx.bloodCrossmatch.update({ where: { id: x.id }, data: { endedAt: new Date() } });
  await tx.bloodUnit.updateMany({ where: { id: x.unitId, status: "RESERVED" }, data: { status: "AVAILABLE" } });
}
/** Lets go of every bag still kept for a request. */
export async function releaseRequest(tx: TenantTx, requestId: string) {
  for (const x of await tx.bloodCrossmatch.findMany({ where: { requestId, result: "COMPATIBLE", endedAt: null, unit: { status: "RESERVED" } }, select: { id: true, unitId: true } })) await endReservation(tx, x);
}

export interface Choice { unit: Pick<BloodUnit, "abo" | "rh" | "component" | "status" | "expiresAt">; group: PatientGroup; overrides: { id: string; kind: string }[]; crossmatches: BloodCrossmatch[] }
/** Whether this bag may leave for this patient now, and if not, why. The same answer decides what the screen offers and what the server accepts. */
export function mayIssue(c: Choice, now = new Date()): { ok: true; crossmatchId: string | null; overrideId: string | null; why: string } | { ok: false; code: string; why: string } {
  const component = c.unit.component as BloodComponent, no = (code: string, why: string) => ({ ok: false as const, code, why });
  if (!usable(c.unit, now)) return no("UNIT_NOT_READY", c.unit.expiresAt <= now ? "This bag has expired" : "This bag is not on the shelf");
  const fit = bloodFits(component, { abo: c.unit.abo as Abo, rh: c.unit.rh as Rh }, c.group);
  if (fit.verdict === "NO") return no("BLOOD_MISMATCH", fit.why);
  const given = (kind: string) => c.overrides.find((o) => o.kind === kind)?.id ?? null;
  let overrideId = fit.needs ? given(fit.needs) : null;
  if (fit.needs && !overrideId) return no("DOCTOR_NEEDED", `${fit.why}. A doctor has to allow it in writing first`);
  if (!RED_CELLS.includes(component)) return { ok: true, crossmatchId: null, overrideId, why: fit.why };
  // A bag that reacted with the patient's sample never goes out, whatever else is written.
  if (c.crossmatches.some((x) => x.result === "INCOMPATIBLE")) return no("INCOMPATIBLE", "This bag did not match the patient's sample");
  const match = c.crossmatches.find((x) => x.result === "COMPATIBLE" && !x.endedAt && x.validUntil > now);
  if (match && c.group.settled) return { ok: true, crossmatchId: match.id, overrideId, why: `Cross-matched. ${fit.why}` };
  const emergency = given("UNCROSSMATCHED");
  if (!emergency) return no("CROSSMATCH_NEEDED", "Cross-match this bag first. In an emergency a doctor can allow blood without it, in writing");
  overrideId ??= emergency;
  return { ok: true, crossmatchId: null, overrideId, why: `Not cross-matched, on a doctor's written word. ${fit.why}` };
}

export const auditBlood = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId: string, meta?: object) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });
