import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { ymdSchema } from "@hms/contracts";
import { nextSeq, type Admission, type TenantTx } from "@hms/db";
import { inScope } from "./authz";
import { istYear, staff, todayIst } from "./guards";
import { inUse } from "./patients";
import { httpError } from "./util";

export const stayInput = z.object({
  bedId: z.string().uuid(), doctorId: z.string().uuid(), reason: z.string().trim().min(3).max(300), provisionalDiagnosis: z.string().trim().max(300).optional(),
  expectedDischargeOn: ymdSchema.refine((d) => d >= todayIst(), "The expected discharge date has already passed").optional(),
  /** Asked when it matters for the early-warning score, which is not used in pregnancy. */
  pregnant: z.boolean().optional(),
});
/** Someone patients may be put under: holds the Doctor role, or is an owner or administrator with a doctor's profile of their own. */
export const isDoctorHere = async (tx: TenantTx, tenantId: string, identityId: string) =>
  (await tx.tenantMembership.count({ where: { tenantId, identityId, role: "DOCTOR" } })) > 0 || ((await tx.doctorProfile.count({ where: { identityId, active: true } })) > 0 && (await tx.tenantMembership.count({ where: { tenantId, identityId } })) > 0);

/** Puts a patient into a free bed: the bed is claimed, the stay opened at the ward's rate and the number given, all or nothing. */
export async function admit(tx: TenantTx, req: FastifyRequest, i: z.infer<typeof stayInput> & { patientId: string }): Promise<Admission> {
  const { tid: tenantId, sub } = staff(req);
  if (!(await tx.patient.findFirst({ where: { id: i.patientId, ...inUse } }))) throw httpError(404, "Patient not found");
  const bed = await tx.bed.findFirst({ where: { id: i.bedId, active: true, ward: { ...inScope(req), active: true } }, include: { ward: true } });
  if (!bed) throw httpError(404, "Bed not found");
  if (bed.status !== "AVAILABLE") throw httpError(409, `Bed ${bed.code} is ${bed.status.toLowerCase()}`);
  if ((await tx.bed.updateMany({ where: { id: bed.id, status: "AVAILABLE" }, data: { status: "OCCUPIED" } })).count !== 1) throw httpError(409, "Someone else has just taken that bed");
  const year = istYear(), seq = await nextSeq(tx, tenantId, `admission:${year}`);
  const adm = await tx.admission.create({ data: { tenantId, branchId: bed.ward.branchId, patientId: i.patientId, bedId: bed.id, doctorId: i.doctorId, admissionNo: `ADM-${year}-${String(seq).padStart(5, "0")}`, reason: i.reason, provisionalDiagnosis: i.provisionalDiagnosis, expectedDischargeOn: i.expectedDischargeOn ? new Date(i.expectedDischargeOn) : undefined, createdBy: sub } })
    .catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "This patient is already admitted") : e; });
  await tx.bedStay.create({ data: { tenantId, admissionId: adm.id, bedId: bed.id, wardName: bed.ward.name, bedCode: bed.code, wardKind: bed.ward.kind, dailyRatePaise: bed.ward.dailyRatePaise } });
  if (i.pregnant !== undefined) await tx.observationPlan.create({ data: { tenantId, admissionId: adm.id, pregnant: i.pregnant, setBy: sub } });
  await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "ipd.admit", entity: "admission", entityId: adm.id, meta: { admissionNo: adm.admissionNo, bed: bed.code } } });
  return adm;
}
