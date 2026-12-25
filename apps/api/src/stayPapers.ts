import { withTenant, type PrismaClient } from "@hms/db";
import { ageOn } from "@hms/clinical-safety/news2";
import { interimBillPdf } from "./interimBillPdf";
import { stayAccount } from "./ipdBill";
import { headOf } from "./tax";
import { httpError } from "./util";
import { dischargeSummaryPdf } from "./wardPdf";

const names = async (db: PrismaClient, ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
const stayOf = { patient: true, bed: { include: { ward: true } }, stays: { orderBy: { fromAt: "asc" as const } } };

/** The two papers of a stay. The caller has already checked who is asking. */
export async function dischargePdf(db: PrismaClient, tenantId: string, id: string): Promise<{ pdf: Buffer; name: string }> {
  const { a, hospital } = await withTenant(db, tenantId, async (tx) => { const a = await tx.admission.findFirst({ where: { id }, include: stayOf }); if (!a) throw httpError(404, "Stay not found"); return { a, hospital: await headOf(tx, tenantId, a.branchId) }; });
  if (a.status !== "DISCHARGED" || !a.summary) throw httpError(409, "The discharge summary is ready once the patient is discharged");
  const who = await names(db, [a.doctorId, a.dischargedBy]);
  const pdf = await dischargeSummaryPdf({
    hospital, signedBy: who.get(a.dischargedBy ?? "") ?? "",
    patient: { name: a.patient.fullName, patientNo: a.patient.patientNo, gender: a.patient.gender, ageYears: a.patient.dateOfBirth ? ageOn(a.patient.dateOfBirth, a.dischargedAt!) : null, phone: a.patient.phone, allergies: a.patient.allergies, allergyStatus: a.patient.allergyStatus },
    admissionNo: a.admissionNo, admittedAt: a.admittedAt, dischargedAt: a.dischargedAt!, type: a.dischargeType!, doctor: who.get(a.doctorId) ?? "", ward: a.stays.map((x) => `${x.wardName} ${x.bedCode}`).join(", then "), reason: a.reason, summary: a.summary as unknown as Parameters<typeof dischargeSummaryPdf>[0]["summary"],
  });
  return { pdf, name: `${a.admissionNo}-discharge` };
}

export async function stayBillPdf(db: PrismaClient, tenantId: string, id: string): Promise<{ pdf: Buffer; name: string }> {
  const { a, account, hospital } = await withTenant(db, tenantId, async (tx) => {
    const a = await tx.admission.findFirst({ where: { id }, include: stayOf });
    if (!a) throw httpError(404, "Stay not found");
    return { a, account: await stayAccount(tx, a as never), hospital: await headOf(tx, tenantId, a.branchId) };
  });
  if (a.invoiceId) throw httpError(409, "The final bill has been raised. Open it under Bills.");
  const who = await names(db, [a.doctorId]);
  const pdf = await interimBillPdf({ hospital, patient: { name: a.patient.fullName, patientNo: a.patient.patientNo }, admissionNo: a.admissionNo, admittedAt: a.admittedAt, ward: a.bed ? `${a.bed.ward.name}, bed ${a.bed.code}` : "", doctor: who.get(a.doctorId) ?? "", at: new Date(), account });
  return { pdf, name: `${a.admissionNo}-bill-so-far` };
}
