import type { TenantTx } from "@hms/db";
import type { Seller } from "./tax";
import { httpError } from "./util";

/**
 * Who prescribed, for the pharmacy's own records. Drugs Rules 1945, rule 65 (cdsco.gov.in, Drugs Rules 1945):
 *  65(9)    a Schedule H, H1 or X medicine is sold only on a prescription; for X it is in duplicate and the shop keeps one copy for two years.
 *  65(3)(1) the prescription register names the prescriber and the patient, with addresses, and the maker, batch and expiry.
 *  65(3)(1)(h) Schedule H1 has a separate register: prescriber's name and address, patient, medicine, quantity; kept for three years.
 */
export const SCHEDULE_LABEL: Record<string, string> = { H: "Schedule H", H1: "Schedule H1", X: "Schedule X", UNCLASSIFIED: "Schedule H" };

export interface Prescribed { prescriberName?: string; prescriberAddress?: string; prescriberRegNo?: string }

export async function prescribedBy(
  tx: TenantTx,
  o: { tenantId: string; seller: Seller; medicines: { name: string; scheduleClass: string }[]; consultationId?: string; patientId?: string; customerName?: string; customerAddress?: string; prescriber?: string; prescriberAddress?: string; prescriberRegNo?: string },
): Promise<{ record: Prescribed; warnings: string[] }> {
  let record: Prescribed = { prescriberName: o.prescriber || undefined, prescriberAddress: o.prescriberAddress || undefined, prescriberRegNo: o.prescriberRegNo || undefined };
  if (o.consultationId) {
    // Our own signed prescription already says who wrote it, and where.
    const c = await tx.consultation.findUnique({ where: { id: o.consultationId }, select: { doctorId: true, doctor: { select: { fullName: true } } } });
    const p = c?.doctorId ? await tx.doctorProfile.findUnique({ where: { tenantId_identityId: { tenantId: o.tenantId, identityId: c.doctorId } } }) : null;
    const name = p?.displayName ?? c?.doctor?.fullName ?? undefined;
    if (name) record = { prescriberName: name, prescriberAddress: [o.seller.name, o.seller.address].filter(Boolean).join(", "), prescriberRegNo: p?.registrationNo ?? undefined };
  }
  const scheduled = o.medicines.filter((m) => m.scheduleClass !== "NONE");
  if (scheduled.length === 0) return { record, warnings: [] };
  const strict = scheduled.find((m) => m.scheduleClass === "H1" || m.scheduleClass === "X");
  const what = strict ?? scheduled[0]!;
  const label = `${what.name} is a ${SCHEDULE_LABEL[what.scheduleClass]} medicine`;
  if (!record.prescriberName) throw httpError(400, `${label}. Enter the prescriber's name from the prescription.`, { code: "PRESCRIBER_REQUIRED" });
  if (strict && !record.prescriberAddress) throw httpError(400, `${label}. Its register needs the prescriber's address too.`, { code: "PRESCRIBER_REQUIRED" });
  if (!o.patientId && !o.customerName?.trim()) throw httpError(400, `${label}. Enter the patient's name.`, { code: "PATIENT_NAME_REQUIRED" });
  const warnings: string[] = [];
  if (!record.prescriberAddress) warnings.push("The prescription register should also show the prescriber's address.");
  if (scheduled.some((m) => m.scheduleClass === "X")) warnings.push("Schedule X: keep the second copy of the prescription for two years.");
  return { record, warnings };
}
