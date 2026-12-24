import type { Patient, TenantTx } from "@hms/db";
import { httpError } from "./util";

const last4 = (n: string | null) => (n ? `••••${n.slice(-4)}` : null);

const NOT_CONFIRMED = { abhaVerifiedAt: null, abhaVerifiedVia: null, abhaVerificationRef: null, abhaSharingAgreedAt: null, abhaSharingAgreedBy: null };

/**
 * Together with confirmAbha below, the only place that writes a patient's ABHA number or address, so every one carries where it came from and is audited.
 * Whatever staff type is UNVERIFIED. Leave a field undefined to keep it, pass null to clear it. Saving the same values again changes nothing, provenance included.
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
      data: { abhaNumber: number, abhaAddress: address, abhaStatus: none ? null : "UNVERIFIED", abhaCapturedBy: none ? null : i.actorId, abhaCapturedAt: none ? null : new Date(), ...NOT_CONFIRMED },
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

export type ConfirmedStatus = "VERIFIED" | "SANDBOX" | "TEST";
/**
 * Records an ABHA the other side confirmed. `ref` is the transaction the answer came with: the database refuses a confirmed ABHA without one.
 * The status says which side it was (confirmedStatus in abdm/config.ts), so an account of the test environment never looks like a real one.
 */
export async function confirmAbha(tx: TenantTx, i: { tenantId: string; actorId: string | null; patientId: string; abhaNumber: string | null; abhaAddress: string | null; status: ConfirmedStatus; via: string; ref: string; agreedToShare: boolean; note?: string }): Promise<Patient> {
  const now = await tx.patient.findUnique({ where: { id: i.patientId } });
  if (!now || now.mergedIntoId) throw httpError(404, "Patient not found");
  if (!i.abhaNumber && !i.abhaAddress) throw httpError(422, "ABDM returned neither an ABHA number nor an ABHA address");
  const taken = () => httpError(409, "This ABHA already belongs to another patient in this hospital. If they are the same person, join the two records first");
  const other = await tx.patient.findFirst({ where: { NOT: { id: i.patientId }, OR: [...(i.abhaNumber ? [{ abhaNumber: i.abhaNumber }] : []), ...(i.abhaAddress ? [{ abhaAddress: i.abhaAddress, abhaStatus: { not: "UNVERIFIED" } }] : [])] }, select: { id: true } });
  if (other) throw taken();
  const at = new Date();
  const saved = await tx.patient.update({ where: { id: i.patientId }, data: {
    abhaNumber: i.abhaNumber, abhaAddress: i.abhaAddress, abhaStatus: i.status, abhaCapturedBy: i.actorId, abhaCapturedAt: at, abhaVerifiedAt: at, abhaVerifiedVia: i.via, abhaVerificationRef: i.ref,
    ...(i.agreedToShare ? { abhaSharingAgreedAt: at, abhaSharingAgreedBy: i.actorId } : now.abhaAddress === i.abhaAddress && now.abhaStatus !== "UNVERIFIED" ? {} : { abhaSharingAgreedAt: null, abhaSharingAgreedBy: null }),
  } }).catch((e) => { throw (e as { code?: string }).code === "P2002" ? taken() : e; });
  await tx.auditLog.create({ data: { tenantId: i.tenantId, actorIdentityId: i.actorId, action: "abha.confirm", entity: "patient", entityId: i.patientId, meta: { from: last4(now.abhaNumber), to: last4(i.abhaNumber), addressChanged: i.abhaAddress !== now.abhaAddress, status: i.status, via: i.via, ref: i.ref, agreedToShare: i.agreedToShare, ...(i.note ? { note: i.note } : {}) } } });
  return saved;
}
