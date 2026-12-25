import { randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { fetalSexWord, IONISING, type ContrastScreening, type FormF, type Modality, type PaymentMethod } from "@hms/contracts";
import { contrastConcerns, type AllergyStatus } from "@hms/clinical-safety";
import { nextSeq, type Prisma, type TenantTx } from "@hms/db";
import { hasPermission } from "./authz";
import { createInvoice, type BranchRef } from "./billing";
import { activeAdmission } from "./charges";
import { istYear, staff, todayIst } from "./guards";
import { isStaffDoctor, responsibleDoctors } from "./lab";
import { isEscalated, isMine, ownAlerts } from "./labAlerts";
import { httpError } from "./util";

// ───────────── settings ─────────────

export interface ImagingSettings { allowSameVerifier: boolean; criticalEscalateMinutes: number; billAt: "ORDER" | "PERFORMED"; maxFileMb: number; /** PC-PNDT registration by branch. */ pcpndt: Record<string, { regNo: string; validUntil: string }> }
/** The largest single file this server takes, whatever a hospital asks for. */
export const SERVER_MAX_MB = Math.max(1, Number(process.env["IMAGING_MAX_FILE_MB"]) || 512);
const KEY = "radiology";
export async function getImagingSettings(tx: TenantTx, tenantId: string): Promise<ImagingSettings> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: KEY } } });
  const s = { allowSameVerifier: false, criticalEscalateMinutes: 60, billAt: "ORDER" as const, maxFileMb: 200, pcpndt: {}, ...((row?.value as Partial<ImagingSettings> | undefined) ?? {}) };
  return { ...s, maxFileMb: Math.min(s.maxFileMb, SERVER_MAX_MB) };
}
export const putSetting = (tx: TenantTx, tenantId: string, key: string, value: object) =>
  tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key } }, update: { value: { ...value } }, create: { tenantId, key, value: { ...value } } });
export const saveImagingSettings = (tx: TenantTx, tenantId: string, value: ImagingSettings) => putSetting(tx, tenantId, KEY, value);

// ───────────── who sees what ─────────────

/** People who work on scans and see the findings before release: the department and whoever treats the patient. The desk follows the order only. */
export const seesFindings = (req: FastifyRequest) => ["clinical:read", "radiology:write", "radiology:report", "radiology:verify"].some((p) => hasPermission(req, p));

export const orderInclude = {
  patient: { select: { id: true, fullName: true, patientNo: true, phone: true, dateOfBirth: true, dobEstimated: true, gender: true, allergies: true, allergyStatus: true } },
  study: { select: { preparation: true, durationMinutes: true, turnaroundHours: true, template: true } },
  room: { select: { id: true, name: true, aeTitle: true } },
  invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true } },
  _count: { select: { files: { where: { removedAt: null } } } },
} satisfies Prisma.ImagingOrderInclude;

/** Takes the order for this transaction, so two people acting on it go one after the other. Another hospital's and another branch's are both "not found". */
export async function lockImaging(tx: TenantTx, id: string, branchIds: string[]) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.imaging_orders WHERE id = ${id}::uuid AND branch_id = ANY(${branchIds}::uuid[]) FOR UPDATE`;
  if (rows.length === 0) throw httpError(404, "Scan order not found");
  return tx.imagingOrder.findUniqueOrThrow({ where: { id }, include: { patient: true, invoice: true, study: true, room: true } });
}
export type LockedImaging = Awaited<ReturnType<typeof lockImaging>>;

// ───────────── asked before the scan ─────────────

export interface Concern { code: string; text: string; /** Someone has to say why it goes ahead all the same. */ needsReason: boolean }
const YEAR = 365.25 * 86_400_000;
/** Wide on purpose: the question costs a moment, and missing a pregnancy cannot be undone. Unknown sex or age counts as "may be". */
const mayBePregnant = (p: { gender: string | null; dateOfBirth: Date | null }) => { const age = p.dateOfBirth ? (Date.now() - p.dateOfBirth.getTime()) / YEAR : null; return p.gender !== "MALE" && (age === null || (age >= 10 && age < 56)); };

/** What the record and the answers say against this scan. Worked out again when it is performed, because an allergy may have been recorded since. */
export async function concernsFor(tx: TenantTx, patient: { id: string; gender: string | null; dateOfBirth: Date | null; allergies: string[]; allergyStatus: string }, s: { modality: string; contrast: boolean }, a: { pregnancy: string; screening?: ContrastScreening | null }): Promise<Concern[]> {
  const out: Concern[] = [];
  if (s.contrast) {
    const details = await tx.patientAllergy.findMany({ where: { patientId: patient.id, endedAt: null } });
    const entries = patient.allergies.map((text) => { const d = details.find((x) => x.text.toLowerCase() === text.trim().toLowerCase()); return { text, reaction: d?.reaction, severity: d?.severity }; });
    for (const c of contrastConcerns(patient.allergyStatus as AllergyStatus, entries)) out.push({ code: c.level === "STOP" ? "CONTRAST_ALLERGY" : "ALLERGY_UNCLEAR", text: c.text, needsReason: true });
    const q = a.screening;
    if (q?.previousReaction === "YES") out.push({ code: "PREVIOUS_REACTION", text: "The patient has reacted to contrast before.", needsReason: true });
    if (q?.previousReaction === "UNKNOWN") out.push({ code: "PREVIOUS_REACTION_UNKNOWN", text: "Nobody knows whether the patient has reacted to contrast before.", needsReason: false });
    if (q?.kidneyDisease === "YES") out.push({ code: "KIDNEY", text: `The patient has kidney disease${q.creatinine ? ` (creatinine ${q.creatinine})` : ""}. The radiologist decides whether contrast is safe.`, needsReason: true });
    if (q?.kidneyDisease === "UNKNOWN") out.push({ code: "KIDNEY_UNKNOWN", text: "Kidney function is not known.", needsReason: false });
    if (q?.metformin === "YES") out.push({ code: "METFORMIN", text: "The patient takes metformin. Follow the hospital's rule on stopping it.", needsReason: false });
  }
  if (IONISING.includes(s.modality as Modality) && mayBePregnant(patient)) {
    if (a.pregnancy === "YES") out.push({ code: "PREGNANT", text: "The patient is pregnant and this scan uses radiation.", needsReason: true });
    else if (a.pregnancy === "UNSURE") out.push({ code: "MAY_BE_PREGNANT", text: "The patient may be pregnant and this scan uses radiation.", needsReason: true });
    else if (a.pregnancy === "NOT_ASKED") out.push({ code: "PREGNANCY_NOT_ASKED", text: "Nobody has asked whether the patient may be pregnant.", needsReason: false });
  }
  return out;
}
export function mustAnswer(concerns: Concern[], reason: string | undefined) {
  const open = concerns.filter((c) => c.needsReason);
  if (open.length && (reason ?? "").trim().length < 5) throw httpError(409, `${open.map((c) => c.text).join(" ")} Say why the scan goes ahead, or change it.`, { code: "CONFIRM", concerns });
}

// ───────────── an ultrasound of a pregnancy ─────────────

/** Refuses any text on such an examination that would tell the sex of the foetus. It is not stored, so it can never be printed or shown. */
export function noFetalSex(obstetric: boolean, ...texts: (string | null | undefined)[]) {
  if (!obstetric) return;
  for (const t of texts) { const w = fetalSexWord(t); if (w) throw httpError(400, `Take out “${w}”. The sex of a foetus must never be told or written down (PC-PNDT Act), so a text with a word like this is not saved.`, { code: "FETAL_SEX" }); }
}

export const latestFormF = (tx: TenantTx, orderId: string) => tx.imagingFormF.findFirst({ where: { orderId }, orderBy: { revision: "desc" } });
/**
 * What must be there before each step of an ultrasound of a pregnancy. Under the PC-PNDT Act and Rules the place must be registered, Form F is filled in for
 * every such scan (rule 9(4)), the woman signs her declaration before it, and the doctor signs theirs after it.
 */
export async function assertFormF(tx: TenantTx, o: { id: string; obstetric: boolean; branchId: string }, settings: ImagingSettings, step: "BOOK" | "PERFORM" | "RELEASE", on = todayIst()) {
  if (!o.obstetric) return null;
  const reg = settings.pcpndt[o.branchId];
  if (!reg) throw httpError(409, "This branch's PC-PNDT registration number is not entered, so an ultrasound of a pregnancy cannot be booked or done here. Add it in the radiology settings.", { code: "PCPNDT_REGISTRATION" });
  if (step !== "RELEASE" && reg.validUntil < on) throw httpError(409, `The PC-PNDT registration ${reg.regNo} ran out on ${reg.validUntil}. Enter the renewal before going on.`, { code: "PCPNDT_REGISTRATION" });
  const f = await latestFormF(tx, o.id);
  if (!f) throw httpError(409, "Fill in Form F first. It is needed for every ultrasound of a pregnancy.", { code: "FORM_F" });
  if (step !== "BOOK" && !f.declaredAt) throw httpError(409, "The woman has not signed her declaration on Form F yet. She signs before the scan.", { code: "FORM_F" });
  if (step === "RELEASE" && !f.doctorDeclaredAt) throw httpError(409, "The doctor who did the scan has not signed the declaration on Form F yet.", { code: "FORM_F" });
  return f;
}
export type StoredFormF = Omit<FormF, "reason"> & { doctor?: { name: string; registrationNo: string }; procedureOn?: string };

// ───────────── orders and their charge ─────────────

/** A study identifier made from a random number, as PS3.5 annex B.2 describes: 2.25 followed by the UUID as one whole number. */
export const newStudyUid = () => `2.25.${BigInt(`0x${randomUUID().replace(/-/g, "")}`)}`;

/**
 * Puts the scan on the inpatient's running charges, or on a bill of its own. A scan nobody has priced is not billed at nothing: it is done, and waits on the
 * billing desk's list of care not billed.
 */
export async function billImaging(tx: TenantTx, o: { id: string; tenantId: string; accessionNo: string; studyName: string; pricePaise: number; patientId: string }, to: { prefix: string; branch: BranchRef; by: string; payment?: { method: PaymentMethod } }) {
  if (o.pricePaise === 0) return null;
  const admission = to.payment ? null : await activeAdmission(tx, o.patientId);
  if (admission) {
    await tx.admissionCharge.createMany({ data: [{ tenantId: o.tenantId, admissionId: admission.id, sourceType: "IMAGING", sourceId: o.id, description: `Scan: ${o.studyName} (${o.accessionNo})`, unitPaise: o.pricePaise, createdBy: to.by }], skipDuplicates: true });
    return null;
  }
  const invoice = await createInvoice(tx, { tenantId: o.tenantId, tenantPrefix: to.prefix, branch: to.branch, patientId: o.patientId, source: "RADIOLOGY", createdBy: to.by, payment: to.payment, note: o.accessionNo, lines: [{ kind: "SERVICE", description: o.studyName, quantity: 1, unitPaise: o.pricePaise }] });
  await tx.imagingOrder.update({ where: { id: o.id }, data: { invoiceId: invoice.id } });
  return invoice;
}

export async function newAccession(tx: TenantTx, tenantId: string) {
  const year = istYear();
  return `RAD-${year}-${String(await nextSeq(tx, tenantId, `imaging:${year}`)).padStart(5, "0")}`; // 14 characters: an accession number holds at most 16
}

// ───────────── reports ─────────────

export interface ReportText { technique?: string | null; findings: string; impression: string; critical: boolean; criticalText?: string | null }
export const sameText = (a: ReportText, b: ReportText) => a.findings === b.findings && a.impression === b.impression && (a.technique || null) === (b.technique || null) && a.critical === b.critical && (a.criticalText || null) === (b.criticalText || null);
export const latestReport = (tx: TenantTx, orderId: string) => tx.imagingReport.findFirst({ where: { orderId }, orderBy: { revision: "desc" } });

/** Writes one version: the history row first, then the order, then whatever alert follows from it. The order must be locked. */
export async function writeReport(tx: TenantTx, o: LockedImaging, r: ReportText & { kind: "DRAFT" | "PRELIMINARY" | "FINAL" | "AMENDMENT"; writtenBy: string; issuedBy?: string; verification?: string; reason?: string; actor: string }) {
  const { tenantId } = o, revision = o.revision + 1, now = new Date();
  const issued = r.kind === "FINAL" || r.kind === "AMENDMENT";
  const reportVersion = issued ? o.reportVersion + 1 : null;
  const before = await latestReport(tx, o.id);
  const row = await tx.imagingReport.create({ data: { tenantId, orderId: o.id, revision, kind: r.kind, reportVersion, technique: r.technique || null, findings: r.findings, impression: r.impression, critical: r.critical, criticalText: r.critical ? r.criticalText : null, reason: r.reason ?? null, verification: r.verification ?? null, writtenBy: r.writtenBy, issuedBy: r.issuedBy ?? null, createdAt: now } });
  const status = issued ? "RELEASED" : r.kind === "PRELIMINARY" ? "REPORTED" : o.status;
  const done = await tx.imagingOrder.updateMany({
    where: { id: o.id, revision: o.revision },
    data: { revision, status, ...(issued ? { reportVersion: reportVersion!, verification: r.verification, ...(r.kind === "FINAL" ? { releasedAt: now, releasedBy: r.issuedBy } : {}) } : {}) },
  });
  if (done.count !== 1) throw httpError(409, "Someone else changed this report at the same moment. Open it again.", { code: "REPORT_CHANGED" });

  const wasCritical = !!before?.critical;
  const sameFinding = wasCritical === r.critical && (before?.criticalText ?? null) === (r.critical ? r.criticalText ?? null : null);
  // The finding itself is unchanged and nobody has to be told again; a released report that was corrected always has to be.
  if (sameFinding && r.kind !== "AMENDMENT") return row;
  await tx.imagingAlert.updateMany({ where: { orderId: o.id, status: "OPEN" }, data: { status: "SUPERSEDED", supersededAt: now } });
  await tx.imagingAlert.updateMany({ where: { orderId: o.id, status: "ACKNOWLEDGED", supersededAt: null }, data: { supersededAt: now } });
  const kind = r.critical ? "CRITICAL" : wasCritical || r.kind === "AMENDMENT" ? "CHANGED" : null;
  if (kind) await tx.imagingAlert.create({ data: { tenantId, branchId: o.branchId, patientId: o.patientId, orderId: o.id, revision, kind, raisedBy: r.actor, raisedAt: now, ...(await responsibleDoctors(tx, tenantId, o)) } });
  return row;
}

/** The bell's radiology lines: the caller's own patients one by one, everybody else's in one line. */
export async function imagingInbox(tx: TenantTx, req: FastifyRequest) {
  const me = staff(req).sub, limit = (await getImagingSettings(tx, staff(req).tid)).criticalEscalateMinutes;
  const rows = await tx.imagingAlert.findMany({ where: { AND: [ownAlerts(req, "radiology:verify"), { status: "OPEN" }] }, include: { patient: { select: { fullName: true } }, order: { select: { accessionNo: true, studyName: true } }, report: { select: { criticalText: true } } }, orderBy: { raisedAt: "asc" }, take: 200 });
  const mine = rows.filter((a) => isMine(a, me)), rest = rows.filter((a) => a.kind === "CRITICAL" && !isMine(a, me)), href = "/radiology?tab=alerts";
  const out: { key: string; severity: "critical" | "warning"; title: string; detail: string; href: string; count?: number }[] = mine.slice(0, 5).map((a) => a.kind === "CRITICAL"
    ? { key: `scan-alert:${a.id}`, severity: "critical", title: `Critical scan finding: ${a.patient.fullName}`, detail: `${a.order.studyName}: ${a.report.criticalText ?? ""} Your patient. Acknowledge it and say what you did.`, href }
    : { key: `scan-alert:${a.id}`, severity: "warning", title: `Scan report corrected: ${a.patient.fullName}`, detail: `${a.order.studyName} (${a.order.accessionNo}). Check anything you decided on the earlier report.`, href });
  if (mine.length > 5) out.push({ key: "scan-alert:more", severity: "critical", title: `${mine.length - 5} more scan alerts for your patients`, detail: "Open the list to acknowledge them.", href, count: mine.length - 5 });
  const late = rest.filter((a) => isEscalated(a, limit)).length;
  if (rest.length) out.push({ key: "scan-critical", severity: "critical", title: `${rest.length} critical scan finding${rest.length > 1 ? "s" : ""} not acknowledged`, detail: `${late ? `${late} waiting longer than ${limit} minutes. ` : ""}Make sure a doctor has been told.`, href, count: rest.length });
  return out;
}

/** The doctor a scan was asked for by. An order typed in at the desk without one says so: whoever typed it is not the referring doctor. */
export async function askedBy(tx: TenantTx, tenantId: string, o: { referredBy: string | null; orderedBy: string }) {
  if (o.referredBy) return o.referredBy;
  if (!(await isStaffDoctor(tx, tenantId, o.orderedBy))) return null;
  return (await tx.identity.findUnique({ where: { id: o.orderedBy }, select: { fullName: true } }))?.fullName ?? null;
}
