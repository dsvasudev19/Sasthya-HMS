import type { FastifyRequest } from "fastify";
import type { Patient, TenantTx } from "@hms/db";
import { OPEN_ER } from "./care";
import { staff } from "./guards";
import { holdForMerge } from "./locks";
import { lockPatientMoney } from "./money";
import { patientBrief } from "./patients";
import { httpError } from "./util";

const snapshot = (p: Patient) => ({ patientNo: p.patientNo, fullName: p.fullName, gender: p.gender, dateOfBirth: p.dateOfBirth?.toISOString().slice(0, 10) ?? null, dobEstimated: p.dobEstimated, phone: p.phone, bloodGroup: p.bloodGroup, allergies: p.allergies, allergyStatus: p.allergyStatus, chronicConditions: p.chronicConditions, clinicalNotes: p.clinicalNotes, abhaNumber: p.abhaNumber, abhaAddress: p.abhaAddress });

/** Everything that says these are two people, or that joining them now is unsafe. An empty list means the merge can go ahead. */
async function blockers(tx: TenantTx, kept: Patient, retired: Patient): Promise<string[]> {
  const out: string[] = [];
  const both = { in: [kept.id, retired.id] };
  const count = async (rows: { patientId: string | null }[]) => new Set(rows.map((r) => r.patientId)).size;
  if (kept.mergedIntoId || retired.mergedIntoId) out.push("One of these records has already been joined with another.");
  if ((await count(await tx.admission.findMany({ where: { patientId: both, status: "ADMITTED" }, select: { patientId: true } }))) === 2) out.push("Both records are admitted right now. Discharge or correct one admission first.");
  if ((await count(await tx.erVisit.findMany({ where: { patientId: both, status: { in: OPEN_ER } }, select: { patientId: true } }))) === 2) out.push("Both records are in the emergency department right now.");
  if (kept.abhaNumber && retired.abhaNumber && kept.abhaNumber !== retired.abhaNumber) out.push("They have different ABHA numbers. Remove the wrong one first.");
  if (kept.bloodGroup && retired.bloodGroup && kept.bloodGroup !== retired.bloodGroup) out.push(`Their blood groups differ (${kept.bloodGroup} and ${retired.bloodGroup}). Correct the wrong one first.`);
  if (kept.gender && retired.gender && kept.gender !== retired.gender) out.push("One is recorded as male and the other as female. Correct the wrong one first.");
  const cards = await tx.healthCardMember.findMany({ where: { patientId: both }, select: { cardId: true, card: { select: { cardNo: true } } } });
  if (new Set(cards.map((c) => c.cardId)).size > 1) out.push(`They are on two health cards (${cards.map((c) => c.card.cardNo).join(" and ")}), and a patient can be on one.`);
  return out;
}

/** Things worth a second look that do not stop the merge. */
function differences(kept: Patient, retired: Patient): string[] {
  const out: string[] = [];
  const day = (d: Date | null) => d?.toISOString().slice(0, 10);
  if (kept.dateOfBirth && retired.dateOfBirth && day(kept.dateOfBirth) !== day(retired.dateOfBirth)) out.push(`Date of birth: ${day(kept.dateOfBirth)}${kept.dobEstimated ? " (estimated)" : ""} and ${day(retired.dateOfBirth)}${retired.dobEstimated ? " (estimated)" : ""}`);
  if (kept.phone && retired.phone && kept.phone !== retired.phone) out.push(`Phone: ${kept.phone} and ${retired.phone}`);
  if (kept.fullName.toLowerCase() !== retired.fullName.toLowerCase()) out.push(`Name: ${kept.fullName} and ${retired.fullName}`);
  if (kept.identityId && retired.identityId && kept.identityId !== retired.identityId) out.push("Both have signed in to the patient app, from two phones. Both will see the joined record.");
  return out;
}

const pair = async (tx: TenantTx, keptId: string, retiredId: string) => {
  if (keptId === retiredId) throw httpError(400, "Choose two different records");
  const rows = await tx.patient.findMany({ where: { id: { in: [keptId, retiredId] } } });
  const kept = rows.find((r) => r.id === keptId), retired = rows.find((r) => r.id === retiredId);
  if (!kept || !retired) throw httpError(404, "Patient not found");
  return { kept, retired };
};

/** What a merge would do, for the person deciding. */
export async function mergePreview(tx: TenantTx, keptId: string, retiredId: string) {
  const { kept, retired } = await pair(tx, keptId, retiredId);
  const of = { where: { patientId: retiredId } };
  const brief = (p: Patient) => Object.fromEntries([...Object.keys(patientBrief), "createdAt"].map((k) => [k, p[k as keyof Patient]]));
  return {
    kept: brief(kept), retired: brief(retired), blockers: await blockers(tx, kept, retired), differences: differences(kept, retired),
    moves: { visits: await tx.appointment.count(of), bills: await tx.invoice.count(of), labOrders: await tx.labOrder.count(of), documents: await tx.patientDocument.count(of), admissions: await tx.admission.count(of), emergency: await tx.erVisit.count(of) },
  };
}

/**
 * Joins two records of one person. Every row of the retired record moves to the one that is kept, which also takes any detail it was missing; allergies
 * and conditions from both are kept. The retired record stays, so its number still finds the patient, and nothing new can be added to it.
 */
export async function mergePatients(tx: TenantTx, req: FastifyRequest, o: { keptId: string; retiredId: string; reason: string }) {
  const { tid: tenantId, sub } = staff(req);
  // Locked before the checks, in a fixed order: an admission being made at this moment is seen, or waits.
  await holdForMerge(tx, [o.keptId, o.retiredId]);
  for (const id of [o.keptId, o.retiredId].sort()) await lockPatientMoney(tx, tenantId, id);
  await tx.$queryRaw`SELECT id FROM hms.patients WHERE id IN (${o.keptId}::uuid, ${o.retiredId}::uuid) ORDER BY id FOR UPDATE`;
  const { kept, retired } = await pair(tx, o.keptId, o.retiredId);
  const stop = await blockers(tx, kept, retired);
  if (stop.length) throw httpError(409, stop.join(" "), { code: "CANNOT_MERGE", blockers: stop });
  const [row] = await tx.$queryRaw<{ moved: Record<string, number> }[]>`SELECT hms.move_patient_rows(${kept.id}::uuid, ${retired.id}::uuid, ${sub}::uuid) AS moved`;
  const open = await tx.patientAllergy.findMany({ where: { patientId: kept.id, endedAt: null }, orderBy: { recordedAt: "asc" }, select: { text: true } });
  const asked = [kept, retired].find((p) => p.allergyStatus === "NONE_KNOWN");
  const merge = (a: string[], b: string[]) => [...a, ...b.filter((x) => !a.some((y) => y.toLowerCase() === x.toLowerCase()))];
  // The number must be free before the other record can carry it: it is unique in a hospital.
  await tx.patient.update({ where: { id: retired.id }, data: { mergedIntoId: kept.id, mergedAt: new Date(), identityId: null, abhaNumber: null, abhaAddress: null, abhaStatus: null, abhaCapturedAt: null, abhaCapturedBy: null, abhaVerifiedAt: null, abhaVerifiedVia: null, abhaVerificationRef: null, abhaSharingAgreedAt: null, abhaSharingAgreedBy: null } });
  await tx.abdmLinkToken.deleteMany({ where: { patientId: { in: [kept.id, retired.id] } } }); // made for one of the two addresses; a new one is asked for when needed
  const takeBirth = !kept.dateOfBirth || (kept.dobEstimated && retired.dateOfBirth && !retired.dobEstimated);
  await tx.patient.update({
    where: { id: kept.id },
    data: {
      phone: kept.phone ?? retired.phone, gender: kept.gender ?? retired.gender, bloodGroup: kept.bloodGroup ?? retired.bloodGroup, identityId: kept.identityId ?? retired.identityId, reminderOptOut: kept.reminderOptOut || retired.reminderOptOut,
      ...(takeBirth ? { dateOfBirth: retired.dateOfBirth, dobEstimated: retired.dobEstimated } : {}),
      ...(!kept.abhaNumber && !(kept.abhaAddress && kept.abhaStatus !== "UNVERIFIED") && retired.abhaNumber ? { abhaNumber: retired.abhaNumber, abhaAddress: retired.abhaAddress, abhaStatus: retired.abhaStatus, abhaCapturedAt: retired.abhaCapturedAt, abhaCapturedBy: retired.abhaCapturedBy, abhaVerifiedAt: retired.abhaVerifiedAt, abhaVerifiedVia: retired.abhaVerifiedVia, abhaVerificationRef: retired.abhaVerificationRef, abhaSharingAgreedAt: retired.abhaSharingAgreedAt, abhaSharingAgreedBy: retired.abhaSharingAgreedBy } : {}),
      chronicConditions: merge(kept.chronicConditions, retired.chronicConditions),
      clinicalNotes: [kept.clinicalNotes, retired.clinicalNotes && `From ${retired.patientNo}: ${retired.clinicalNotes}`].filter(Boolean).join("\n") || null,
      allergies: open.map((a) => a.text),
      ...(open.length ? { allergyStatus: "RECORDED" } : asked ? { allergyStatus: "NONE_KNOWN", allergyConfirmedBy: asked.allergyConfirmedBy, allergyConfirmedAt: asked.allergyConfirmedAt } : { allergyStatus: "NOT_RECORDED" }),
    },
  });
  await tx.patientMerge.create({ data: { tenantId, keptPatientId: kept.id, retiredPatientId: retired.id, reason: o.reason, moved: row!.moved, before: { kept: snapshot(kept), retired: snapshot(retired) }, mergedBy: sub } });
  await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "patient.merge", entity: "patient", entityId: kept.id, meta: { retiredId: retired.id, retiredNo: retired.patientNo, keptNo: kept.patientNo, reason: o.reason, moved: row!.moved } } });
  return { keptId: kept.id, moved: row!.moved };
}
