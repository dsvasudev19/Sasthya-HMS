import { notifyPatient } from "@hms/db/push";
import { randomBytes } from "node:crypto";
import type { z } from "zod";
import type { consultationAmendInput, consultationInput } from "@hms/contracts";
import type { TenantTx } from "@hms/db";
import { recordWritten } from "./dxText";
import { extraOf, mergeExtra } from "./visitFields";
import { IN_ORDER, requireAnswers, runCheck, snapshot, type Acknowledgements } from "./safety";
import { httpError } from "./util";

/** One doctor's note for one visit: saved as a draft while it is written, signed once, and corrected after that only with a reason and the old version kept. */

const consultInclude = {
  items: { orderBy: IN_ORDER, include: { medicine: { select: { form: true, unitLabel: true } } } },
  overrides: { where: { stage: "PRESCRIBE" as const }, orderBy: { createdAt: "asc" as const } },
  amendments: { orderBy: { version: "asc" as const } },
  labOrders: { include: { items: { orderBy: { testName: "asc" as const } }, versions: { orderBy: { version: "asc" as const } }, invoice: { select: { id: true, invoiceNo: true, status: true } } }, orderBy: { createdAt: "asc" as const } },
} as const;

type Vitals = Record<string, number>;
type NoteInput = z.infer<typeof consultationInput>;
export const FIELD_WORDS = { complaints: "complaints", findings: "findings", extra: "speciality fields", vitals: "vitals", diagnosis: "diagnosis", advice: "advice", followUpOn: "follow-up date", items: "medicines" } as const;
export type NoteField = keyof typeof FIELD_WORDS;

const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
const asDay = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`) : null);
type Line = { medicineId?: string | null; name: string; dose?: string | null; frequency?: string | null; durationDays?: number | null; instructions?: string | null; quantity: number };
const line = (i: Line) => ({ medicineId: i.medicineId ?? null, name: i.name, dose: i.dose || null, frequency: i.frequency || null, durationDays: i.durationDays ?? null, instructions: i.instructions || null, quantity: i.quantity });

/** The consultation as it stands, with who saved and who corrected it by name. */
export async function readNote(tx: TenantTx, id: string) {
  const c = await tx.consultation.findUniqueOrThrow({ where: { id }, include: consultInclude });
  const ids = [c.doctorId, c.savedBy, c.vitalsBy, ...c.amendments.map((a) => a.amendedBy)].filter(Boolean) as string[];
  const names = new Map((await tx.identity.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
  const name = (x: string | null) => (x ? names.get(x) ?? null : null);
  return {
    ...c, items: c.items.map(({ medicine, ...i }) => ({ ...i, form: medicine?.form ?? null, unitLabel: medicine?.unitLabel ?? null })),
    overrides: c.overrides.filter((o) => o.rxVersion === c.rxVersion),
    doctorName: name(c.doctorId), savedByName: name(c.savedBy), vitalsByName: name(c.vitalsBy),
    amendments: c.amendments.map((a) => ({ version: a.version, reason: a.reason, changed: a.changed, before: a.before, amendedAt: a.amendedAt, amendedByName: name(a.amendedBy) })),
  };
}

async function assertMedicines(tx: TenantTx, items: Line[]) {
  const ids = [...new Set(items.map((i) => i.medicineId).filter(Boolean) as string[])];
  if (ids.length && (await tx.medicine.count({ where: { id: { in: ids } } })) !== ids.length) throw httpError(404, "Medicine not found");
}
async function writeItems(tx: TenantTx, tenantId: string, consultationId: string, items: Line[]) {
  await assertMedicines(tx, items);
  await tx.prescriptionItem.deleteMany({ where: { consultationId } });
  if (items.length) await tx.prescriptionItem.createMany({ data: items.map((i, position) => ({ tenantId, consultationId, ...line(i), position })) });
}
/** New readings laid over the old ones. A box that is not sent keeps its value, one sent as null loses it; which readings are new decides whose name and time they carry. */
function withVitals(old: unknown, input: NoteInput["vitals"], by: string) {
  if (!input) return {};
  const had = (old as Vitals | null) ?? {}, next = Object.fromEntries(Object.entries({ ...had, ...input }).filter(([, v]) => v !== null && v !== undefined));
  const moved = Object.entries(input).some(([k, v]) => v !== undefined && (had[k] ?? null) !== v);
  return { vitals: next, ...(moved ? { vitalsAt: new Date(), vitalsBy: by } : {}) };
}
export function assertPressure(vitals: unknown) {
  const v = (vitals as Vitals | null) ?? {};
  if (v["bpSystolic"] !== undefined && v["bpDiastolic"] !== undefined && v["bpSystolic"] <= v["bpDiastolic"]) throw httpError(400, "The upper blood pressure must be higher than the lower one. Enter both again.", { code: "PRESSURE" });
}

/** Saves what was sent and leaves the rest. The consultation must be locked and open. */
export async function saveDraft(tx: TenantTx, o: { tenantId: string; id: string; by: string; input: NoteInput }) {
  const c = await tx.consultation.findUniqueOrThrow({ where: { id: o.id } });
  const { expectedRev, items, vitals, followUpOn, extra, ...text } = o.input;
  if (expectedRev !== undefined && expectedRev !== c.draftRev) {
    const saved = await readNote(tx, c.id);
    throw httpError(409, `${saved.savedBy === o.by ? "You" : saved.savedByName ?? "Someone else"} changed this note on another screen. Nothing was overwritten.`, { code: "DRAFT_CHANGED", saved });
  }
  await tx.consultation.update({
    where: { id: c.id },
    data: { doctorId: o.by, ...text, ...(extra ? { extra: (await mergeExtra(tx, c.extra, extra)) as object[] } : {}), ...withVitals(c.vitals, vitals, o.by), followUpOn: followUpOn === undefined ? undefined : asDay(followUpOn), draftRev: { increment: 1 }, savedAt: new Date(), savedBy: o.by },
  });
  if (items) await writeItems(tx, o.tenantId, c.id, items);
}

/** Compares the medicines with what is on record now and insists on an answer to every alert. Returns what to keep with the prescription. */
async function checkMedicines(tx: TenantTx, o: { tenantId: string; id: string; patientId: string; by: string; overrides: Acknowledgements; rxVersion: number }) {
  const lines = await tx.prescriptionItem.findMany({ where: { consultationId: o.id }, include: { medicine: true }, orderBy: IN_ORDER });
  const safety = await runCheck(tx, { stage: "PRESCRIBE", patientId: o.patientId, consultationId: o.id, lines });
  const answered = requireAnswers(safety, o.overrides, "sign");
  if (answered.length) {
    await tx.safetyOverride.createMany({ data: answered.map((r) => ({ ...r, tenantId: o.tenantId, stage: "PRESCRIBE", patientId: o.patientId, consultationId: o.id, rxVersion: o.rxVersion, createdBy: o.by })) });
    await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: o.by, action: "safety.prescribe_override", entity: "consultation", entityId: o.id, meta: { alerts: answered.length, stops: answered.filter((r) => r.level === "STOP").length } } });
  }
  return snapshot(safety);
}

/** Signs the note as it is stored. The person who signs is the doctor of the visit, whoever typed the draft. */
export async function signNote(tx: TenantTx, o: { tenantId: string; id: string; patientId: string; by: string; overrides: Acknowledgements; expectedRev?: number; rxNo: () => Promise<string> }) {
  const c = await tx.consultation.findUniqueOrThrow({ where: { id: o.id } });
  if (o.expectedRev !== undefined && o.expectedRev !== c.draftRev) throw httpError(409, "This note changed after it was shown to you. Read it again before you sign.", { code: "DRAFT_CHANGED", saved: await readNote(tx, c.id) });
  if (!c.diagnosis?.trim()) throw httpError(400, "Add a diagnosis before completing the visit", { code: "NO_DIAGNOSIS" });
  assertPressure(c.vitals);
  // The prescription is compared with what is on record now, whatever the screen showed earlier. No answer to an alert, no signature.
  const safetyCheck = await checkMedicines(tx, { ...o, rxVersion: 1 });
  // The name and registration number on the paper are those of the person who signs it, whoever wrote the draft.
  if (c.doctorId && c.doctorId !== o.by) await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: o.by, action: "consultation.sign_for", entity: "consultation", entityId: c.id, meta: { draftedBy: c.doctorId } } });
  // Signing off numbers the prescription and gives it a code anyone can verify. After this the note changes only by a correction that keeps this version.
  await tx.consultation.update({ where: { id: c.id }, data: { doctorId: o.by, completedAt: new Date(), safetyCheck, rxNo: await o.rxNo(), rxCode: randomBytes(6).toString("hex").toUpperCase() } });
  await notifyPatient(tx, { tenantId: c.tenantId, patientId: c.patientId, screen: "records", title: "Visit notes ready", body: "Your prescription and visit notes are in the app.", dedupeKey: `rx:${c.id}` });
  await recordWritten(tx, { tenantId: o.tenantId, branchId: await branchOfVisit(tx, c.appointmentId), patientId: c.patientId, link: { consultationId: c.id }, stage: "PROVISIONAL", text: c.diagnosis, by: o.by });
}
const branchOfVisit = async (tx: TenantTx, id: string) => (await tx.appointment.findUniqueOrThrow({ where: { id }, select: { branchId: true } })).branchId;

type AmendInput = z.infer<typeof consultationAmendInput>;
/** Corrects a signed note. The version before it is kept whole, with who changed it, when and why. */
export async function amendNote(tx: TenantTx, o: { tenantId: string; id: string; by: string; input: AmendInput }) {
  const c = await tx.consultation.findUniqueOrThrow({ where: { id: o.id }, include: { items: { orderBy: IN_ORDER }, doctor: { select: { fullName: true } } } });
  if (!c.completedAt) throw httpError(409, "This note is not signed yet. Change it directly.", { code: "NOT_SIGNED" });
  if (c.doctorId !== o.by) throw httpError(403, `Only ${c.doctor?.fullName ?? "the doctor"}, who signed this visit, can correct it.`, { code: "NOT_SIGNER" });
  if (c.noteVersion !== o.input.expectedVersion) throw httpError(409, "This note was corrected after you opened it. Read it again first.", { code: "NOTE_CHANGED" });
  const { reason, overrides, expectedVersion: _seen, items, vitals, followUpOn, extra, ...text } = o.input;

  const extraNow = extra && (await mergeExtra(tx, c.extra, extra));
  const before = { complaints: c.complaints, findings: c.findings, extra: extraOf(c.extra), vitals: c.vitals as Vitals | null, diagnosis: c.diagnosis, advice: c.advice, followUpOn: day(c.followUpOn), items: c.items.map(line) };
  const changed: NoteField[] = (["complaints", "findings", "diagnosis", "advice"] as const).filter((k) => text[k] !== undefined && text[k] !== (before[k] ?? ""));
  if (vitals && Object.entries(vitals).some(([k, v]) => v !== undefined && (before.vitals?.[k] ?? null) !== v)) changed.push("vitals");
  if (extraNow && JSON.stringify(extraNow) !== JSON.stringify(before.extra)) changed.push("extra");
  if (followUpOn !== undefined && followUpOn !== before.followUpOn) changed.push("followUpOn");
  if (items && JSON.stringify(items.map(line)) !== JSON.stringify(before.items)) changed.push("items");
  if (!changed.length) throw httpError(400, "Nothing was changed", { code: "NOTHING_CHANGED" });
  if (text.diagnosis !== undefined && !text.diagnosis.trim()) throw httpError(400, "A signed visit needs a diagnosis", { code: "NO_DIAGNOSIS" });
  const version = c.noteVersion + 1, medicines = changed.includes("items");
  if (medicines && (await tx.dispense.count({ where: { consultationId: c.id, voidedAt: null } }))) throw httpError(409, "The pharmacy has already given medicines from this prescription, so its medicines can no longer be changed. Correct the note, and write new medicines in a new visit.", { code: "DISPENSED" });

  await tx.consultationAmendment.create({ data: { tenantId: o.tenantId, consultationId: c.id, version, reason, changed, before: { ...before, signedAt: c.completedAt.toISOString(), safetyCheck: c.safetyCheck } as object, amendedBy: o.by } });
  const next = await tx.consultation.update({ where: { id: c.id }, data: { ...text, ...(extraNow ? { extra: extraNow as object[] } : {}), ...withVitals(c.vitals, vitals, o.by), followUpOn: followUpOn === undefined ? undefined : asDay(followUpOn), noteVersion: version, ...(medicines ? { rxVersion: version } : {}) } });
  assertPressure(next.vitals);
  if (changed.includes("diagnosis")) await recordWritten(tx, { tenantId: o.tenantId, branchId: await branchOfVisit(tx, c.appointmentId), patientId: c.patientId, link: { consultationId: c.id }, stage: "PROVISIONAL", before: before.diagnosis, text: next.diagnosis, by: o.by });
  if (medicines) {
    await writeItems(tx, o.tenantId, c.id, items!);
    await tx.consultation.update({ where: { id: c.id }, data: { safetyCheck: await checkMedicines(tx, { tenantId: o.tenantId, id: c.id, patientId: c.patientId, by: o.by, overrides, rxVersion: version }) } });
  }
  await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: o.by, action: "consultation.amend", entity: "consultation", entityId: c.id, meta: { version, reason, changed } } });
}
