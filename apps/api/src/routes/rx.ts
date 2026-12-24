import type { FastifyInstance } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { prescriptionPdf } from "../pdf";
import { getRecordSettings } from "../recordFile";
import { staff, staffGuard } from "../guards";
import { IN_ORDER } from "../safety";
import { headOf } from "../tax";
import { httpError } from "../util";
import { extraText } from "@hms/contracts";
import { extraOf } from "../visitFields";
import { FIELD_WORDS, type NoteField } from "../visitNote";

const idParam = z.object({ id: z.string().uuid() });
type Before = { complaints: string | null; findings: string | null; extra?: unknown; diagnosis: string | null; advice: string | null; followUpOn: string | null; vitals: Record<string, number> | null; safetyCheck: unknown; items: { name: string; dose: string | null; frequency: string | null; durationDays: number | null; instructions: string | null; quantity: number }[] };
const publicUrl = () => (process.env["PUBLIC_WEB_URL"] ?? "http://localhost:5173").replace(/\/$/, "");

/** Builds the prescription PDF for a consultation. Shared by staff and by the patient's own app. */
export async function buildPrescription(db: PrismaClient, tenantId: string, tx: TenantTx, consultationId: string, opts: { completedOnly: boolean; /** An earlier version of a corrected note, for the record. */ version?: number }): Promise<{ bytes: Buffer; name: string }> {
  const c = await tx.consultation.findFirst({
    where: { id: consultationId, ...(opts.completedOnly ? { completedAt: { not: null } } : {}) },
    include: { items: { orderBy: IN_ORDER }, overrides: { where: { stage: "PRESCRIBE" }, orderBy: { createdAt: "asc" } }, amendments: { orderBy: { version: "asc" } }, patient: true, appointment: { select: { channel: true, scheduledAt: true, branchId: true } } },
  });
  if (!c) throw httpError(404, "Prescription not found");
  // What each correction replaced is kept whole, so version 2 of 3 is what the third one started from.
  const wanted = opts.version ?? c.noteVersion, old = wanted < c.noteVersion ? (c.amendments.find((a) => a.version === wanted + 1)?.before as unknown as Before | undefined) : undefined;
  if (wanted !== c.noteVersion && !old) throw httpError(404, "That version does not exist");
  const note = old ? { ...old, followUpOn: old.followUpOn ? new Date(`${old.followUpOn}T00:00:00Z`) : null } : c;
  const made = c.amendments.find((a) => a.version === wanted);
  const by = made ? await tx.identity.findUnique({ where: { id: made.amendedBy }, select: { fullName: true } }) : null;
  const identity = c.doctorId ? await db.identity.findUnique({ where: { id: c.doctorId }, select: { fullName: true } }) : null;
  const dp = c.doctorId ? await tx.doctorProfile.findUnique({ where: { tenantId_identityId: { tenantId, identityId: c.doctorId } } }) : null;
  const dob = c.patient.dateOfBirth;
  const age = dob ? Math.floor((Date.now() - dob.getTime()) / (365.25 * 86_400_000)) : null;
  const signed = !!c.completedAt && !!c.rxCode && !old;
  const qrPng = signed ? await QRCode.toBuffer(`${publicUrl()}/verify/${tenantId}/${c.rxCode}`, { margin: 0, width: 160 }) : undefined;
  // A signed prescription shows the allergies it was signed against; anything recorded since is added in its own line, never slipped in.
  const at = note.safetyCheck as { allergyStatus: string; allergies: { text: string }[] } | null;
  const then = at ? at.allergies.map((a) => a.text) : c.patient.allergies;
  // The words stay as the doctor wrote them. Codes are added only where the hospital wants them on paper, and only to the version that stands.
  const codes = !old && (await getRecordSettings(tx, tenantId)).printCodes ? (await tx.diagnosis.findMany({ where: { consultationId: c.id, endedAt: null, code: { not: null }, certainty: { not: "RULED_OUT" } }, orderBy: [{ role: "asc" }, { position: "asc" }] })).map((x) => `${x.code} ${x.text}`) : [];
  const since = at && !old ? c.patient.allergies.filter((a) => !then.some((t) => t.toLowerCase() === a.toLowerCase())) : [];
  const bytes = await prescriptionPdf({
    hospital: await headOf(tx, tenantId, c.appointment.branchId),
    doctor: identity ? { name: `Dr ${(dp?.displayName ?? identity.fullName ?? "").replace(/^Dr\.?\s+/i, "")}`, specialty: dp?.specialty, qualification: dp?.qualification, registrationNo: dp?.registrationNo } : null,
    patient: { fullName: c.patient.fullName, patientNo: c.patient.patientNo, phone: c.patient.phone, gender: c.patient.gender, ageYears: age, allergies: then, allergyStatus: at?.allergyStatus ?? c.patient.allergyStatus, since, bloodGroup: c.patient.bloodGroup },
    safetyNotes: (old ? [] : c.overrides.filter((o) => o.rxVersion === c.rxVersion)).map((o) => ({ title: o.title, reason: o.reason })),
    date: c.completedAt ?? c.appointment.scheduledAt, rxNo: c.rxNo, signed, channel: c.appointment.channel, vitals: (note.vitals as Record<string, number> | null) ?? null,
    complaints: note.complaints, findings: note.findings, extra: extraOf(note.extra).map((e) => `${e.label}: ${extraText(e)}`), diagnosis: [note.diagnosis, codes.length ? `Codes: ${codes.join("; ")}` : null].filter(Boolean).join("\n") || null, advice: note.advice, followUpOn: note.followUpOn, items: note.items, qrPng, verifyCode: c.rxCode,
    correction: old ? { version: wanted, replacedBy: c.noteVersion } : made ? { version: wanted, at: made.amendedAt, by: by?.fullName ?? null, reason: made.reason, changed: made.changed.map((k) => FIELD_WORDS[k as NoteField] ?? k) } : undefined,
  });
  return { bytes, name: `${c.rxNo ?? `draft-${c.id.slice(0, 8)}`}${c.noteVersion > 1 ? `-v${wanted}` : ""}` };
}

export default async function rxRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.get("/consultations/:id/prescription.pdf", { preHandler: staffGuard("clinical:read") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { version } = z.object({ version: z.coerce.number().int().min(1).optional() }).parse(req.query);
    const tenantId = staff(req).tid;
    const out = await withTenant(db, tenantId, async (tx) => {
      const r = await buildPrescription(db, tenantId, tx, id, { completedOnly: false, version });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "prescription.print", entity: "consultation", entityId: id, ...(version ? { meta: { version } } : {}) } });
      return r;
    });
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${out.name}.pdf"`).header("cache-control", "private, no-store").send(out.bytes);
  });

  // Anyone holding a printout can check it is real. Only what a pharmacist needs is revealed: no diagnosis, no contact details.
  app.get("/public/rx/:tenantId/:code", async (req) => {
    const { tenantId, code } = z.object({ tenantId: z.string().uuid(), code: z.string().regex(/^[0-9A-F]{12}$/) }).parse(req.params);
    const c = await withTenant(db, tenantId, (tx) => tx.consultation.findUnique({ where: { rxCode: code }, include: { tenant: { select: { name: true } }, doctor: { select: { fullName: true } }, patient: { select: { fullName: true } }, items: { select: { name: true, dose: true, frequency: true, durationDays: true, quantity: true }, orderBy: IN_ORDER }, amendments: { orderBy: { version: "desc" }, take: 1, select: { amendedAt: true } } } }));
    if (!c || !c.completedAt || c.tenantId !== tenantId) return { valid: false };
    const initials = c.patient.fullName.split(" ").filter(Boolean).map((p) => p[0]!.toUpperCase() + "***").join(" ");
    return { valid: true, rxNo: c.rxNo, hospital: c.tenant.name, doctor: c.doctor?.fullName ?? null, issuedAt: c.completedAt, patient: initials, items: c.items, version: c.noteVersion, correctedAt: c.amendments[0]?.amendedAt ?? null };
  });
}
