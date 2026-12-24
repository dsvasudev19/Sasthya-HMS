import type { Patient, TenantTx } from "@hms/db";
import { httpError } from "./util";

const last4 = (n: string | null) => (n ? `••••${n.slice(-4)}` : null);

/**
 * The only place that writes a patient's ABHA number or address, so every one carries where it came from and is audited.
 * Whatever staff type is UNVERIFIED. Nothing here can set VERIFIED: that needs an answer from the national gateway.
 * Leave a field undefined to keep it, pass null to clear it. Saving the same values again changes nothing, provenance included.
 */
export async function recordAbha(tx: TenantTx, i: { tenantId: string; actorId: string; patientId: string; abhaNumber?: string | null; abhaAddress?: string | null; source: "patient_page" | "clinical_profile" }): Promise<Patient> {
  const now = await tx.patient.findUnique({ where: { id: i.patientId } });
  if (!now) throw httpError(404, "Patient not found");
  const number = i.abhaNumber === undefined ? now.abhaNumber : i.abhaNumber;
  const address = i.abhaAddress === undefined ? now.abhaAddress : i.abhaAddress;
  if (number === now.abhaNumber && address === now.abhaAddress) return now;

  const taken = () => httpError(409, "This ABHA number is already recorded for another patient");
  if (number && (await tx.patient.findFirst({ where: { abhaNumber: number, NOT: { id: i.patientId } }, select: { id: true } }))) throw taken();
  const none = !number && !address;
  const saved = await tx.patient
    .update({
      where: { id: i.patientId },
      data: { abhaNumber: number, abhaAddress: address, abhaStatus: none ? null : "UNVERIFIED", abhaCapturedBy: none ? null : i.actorId, abhaCapturedAt: none ? null : new Date() },
    })
    .catch((e) => { throw (e as { code?: string }).code === "P2002" ? taken() : e; }); // two desks at the same moment: the unique index decides
  await tx.auditLog.create({
    data: {
      tenantId: i.tenantId, actorIdentityId: i.actorId, action: none ? "abha.remove" : "abha.record", entity: "patient", entityId: i.patientId,
      meta: { from: last4(now.abhaNumber), to: last4(number), addressChanged: address !== now.abhaAddress, status: saved.abhaStatus, source: i.source },
    },
  });
  return saved;
}
