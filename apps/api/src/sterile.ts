import type { FastifyRequest } from "fastify";
import type { InstrumentSet, SterilePack, TenantTx } from "@hms/db";
import { istDate } from "@hms/contracts";
import { hasPermission } from "./authz";
import { staff } from "./guards";
import { audit, dayOf, toDate } from "./plant";
import { httpError } from "./util";

export async function lockSet(tx: TenantTx, by: { id: string } | { setNo: string }, branchIds: string[]): Promise<InstrumentSet> {
  const found = await tx.instrumentSet.findFirst({ where: { ...by, branchId: { in: branchIds } }, select: { id: true } });
  if (!found) throw httpError(404, "setNo" in by ? `No set has the number ${by.setNo.slice(0, 30)}. Check the label.` : "Set not found");
  await tx.$queryRaw`SELECT id FROM hms.instrument_sets WHERE id = ${found.id}::uuid FOR UPDATE`;
  return tx.instrumentSet.findUniqueOrThrow({ where: { id: found.id } });
}

type Out = { id: string; toKind: string; toName: string; issuedAt: Date };
export const setView = <S extends InstrumentSet>(s: S, pack: (SterilePack & { cycle: { id: string; cycleNo: string } }) | undefined, out: Out | undefined, today: Date) => ({ ...s, sterileUntil: dayOf(pack?.sterileUntil), expired: s.status === "STERILE" && !!pack && pack.sterileUntil < today, cycle: pack ? { id: pack.cycle.id, cycleNo: pack.cycle.cycleNo } : null, out: out ? { id: out.id, toKind: out.toKind, toName: out.toName, issuedAt: out.issuedAt } : null });

/** Why a set may not be opened on a patient. `asked` can be answered with a reason when there is no other set; the rest is final. */
async function trouble(tx: TenantTx, s: InstrumentSet): Promise<{ message: string; code: string; asked: boolean } | null> {
  const pack = s.currentPackId ? await tx.sterilePack.findUnique({ where: { id: s.currentPackId }, include: { cycle: { select: { cycleNo: true, status: true } } } }) : null;
  if (!s.active) return { message: `${s.setNo} is retired`, code: "SET_RETIRED", asked: false };
  if (s.status === "RECALLED" || pack?.status === "RECALLED" || pack?.cycle.status === "FAILED") return { message: `Do not use ${s.setNo}. Its load${pack ? ` ${pack.cycle.cycleNo}` : ""} was recalled.`, code: "SET_RECALLED", asked: false };
  if (s.status === "TO_PROCESS" || !pack) return { message: `${s.setNo} has not been sterilised since it was last used`, code: "SET_NOT_STERILE", asked: false };
  if (s.status === "IN_CYCLE") return { message: `${s.setNo} is in load ${pack.cycle.cycleNo}, which has not been released`, code: "SET_NOT_RELEASED", asked: false };
  if (pack.sterileUntil < toDate(istDate())!) return { message: `${s.setNo} was sterile until ${dayOf(pack.sterileUntil)}. Use another set or sterilise it again.`, code: "SET_EXPIRED", asked: true };
  return null;
}

/** Gives a set out. Only one that is released, in date and in the store; one past its date only with the reason, which stays on the record. */
export async function handOut(tx: TenantTx, req: FastifyRequest, s: InstrumentSet, to: { toKind: string; toName: string; receivedBy?: string | null; surgeryId?: string; warning?: string | null }) {
  const { tid: tenantId, sub } = staff(req);
  if (s.status === "ISSUED") throw httpError(409, `${s.setNo} is already out`);
  const t = await trouble(tx, s);
  if (t && !(t.asked && (to.warning ?? "").length >= 3)) throw httpError(409, t.message, { code: t.code });
  const now = new Date();
  const issue = await tx.sterileIssue.create({ data: { tenantId, branchId: s.branchId, packId: s.currentPackId!, setId: s.id, toKind: to.toKind, toName: to.toName, receivedBy: to.receivedBy, surgeryId: to.surgeryId, warning: t ? `${t.message} ${to.warning}` : null, issuedBy: sub, issuedAt: now, ...(to.surgeryId ? { linkedBy: sub, linkedAt: now } : {}) } });
  await tx.sterilePack.update({ where: { id: s.currentPackId! }, data: { status: "ISSUED" } });
  await tx.instrumentSet.update({ where: { id: s.id }, data: { status: "ISSUED" } });
  await audit(tx, req, "cssd.issue", "instrument_set", s.id, { setNo: s.setNo, to: to.toName, surgeryId: to.surgeryId, warning: t ? to.warning : undefined });
  return issue;
}

/** Notes which operation a set was opened for. It may be on its way there already, or straight from the shelf. */
export async function useOn(tx: TenantTx, req: FastifyRequest, s: InstrumentSet, surgery: { id: string; theatre: string }, warning?: string | null) {
  if (s.status !== "ISSUED") return handOut(tx, req, s, { toKind: "THEATRE", toName: surgery.theatre, surgeryId: surgery.id, warning });
  const issue = await tx.sterileIssue.findFirstOrThrow({ where: { setId: s.id, returnedAt: null } });
  if (issue.surgeryId === surgery.id) throw httpError(409, `${s.setNo} is already on this operation`);
  if (issue.surgeryId) throw httpError(409, `${s.setNo} was opened for another operation. It has to be sterilised again first.`, { code: "SET_USED" });
  const t = await trouble(tx, s);
  if (t && !(t.asked && (warning ?? "").length >= 3)) throw httpError(409, t.message, { code: t.code });
  await audit(tx, req, "cssd.use", "instrument_set", s.id, { setNo: s.setNo, surgeryId: surgery.id, warning: t ? warning : undefined });
  return tx.sterileIssue.update({ where: { id: issue.id }, data: { surgeryId: surgery.id, linkedBy: staff(req).sub, linkedAt: new Date(), ...(t ? { warning: `${t.message} ${warning}` } : {}) } });
}

/** People who sterilise see the patient's number; the name is for those who work with patients' records. */
export const nameless = <T extends { patient: { patientNo: string; fullName: string } }>(req: FastifyRequest, s: T | null) => (!s || hasPermission(req, "patients:read") ? s : { ...s, patient: { patientNo: s.patient.patientNo, fullName: null } });
/** Everywhere the sets of a load went, with the operation and the patient when it was opened for one. */
export const affectedBy = async (tx: TenantTx, cycleId: string) => (await tx.sterileIssue.findMany({ where: { pack: { cycleId } }, include: { set: { select: { setNo: true, name: true } }, surgery: { select: { id: true, procedure: true, scheduledStart: true, status: true, surgeonId: true, theatre: { select: { name: true } }, patient: { select: { id: true, fullName: true, patientNo: true } } } } }, orderBy: { issuedAt: "asc" } }))
  .map((i) => ({ id: i.id, setNo: i.set.setNo, setName: i.set.name, toKind: i.toKind, toName: i.toName, issuedAt: i.issuedAt, returnedAt: i.returnedAt, surgery: i.surgery }));
