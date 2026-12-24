import { withTenant, type AbdmCareContext, type TenantTx } from "@hms/db";
import { scanReport } from "../routes/radiology";
import { seal, unseal } from "../sealed";
import { AbdmError, answered, ask, liveHospital, safeText, type Abdm } from "./client";
import { PATH, TIMING, type HiType } from "./config";
import { buildDischarge, buildHealthDocument, buildLabReport, buildPrescription, buildScanReport, buildVisit, buildWellness, type Clinician, type Facility, type Person } from "./documents";

/**
 * What this hospital can share through ABDM. Each signed document is one care context of one kind, so what a patient agrees to and what is sent are the
 * same thing. Its name says what kind of record it is and the day, never a reason, a diagnosis, a doctor or a department.
 */
const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
const NAME: Record<string, [HiType, string]> = {
  OP: ["OPConsultation", "Outpatient visit on"], RX: ["Prescription", "Prescription of"], WELL: ["WellnessRecord", "Vital signs on"], LAB: ["DiagnosticReport", "Test report of"], SCAN: ["DiagnosticReport", "Scan report of"], IP: ["DischargeSummary", "Hospital stay until"], DOC: ["HealthDocumentRecord", "Document added on"],
};
type Ready = { careContextRef: string; careContextType: string; hiType: string; display: string; sourceId: string; recordDate: Date; version: number };
/** Papers that are part of care. Identity, insurance and consent papers are never offered, nor is a file nobody sorted. */
const SHARED_FILES = ["PRESCRIPTION_SCAN", "LAB_REPORT", "IMAGING", "DISCHARGE_SUMMARY"] as const;
const MAX_FILE = 5 * 1024 * 1024;

async function readyDocuments(tx: TenantTx, patientId: string): Promise<Ready[]> {
  const out: Ready[] = [];
  const add = (type: keyof typeof NAME, sourceId: string, at: Date, version = 1) => out.push({ careContextRef: `${type}-${sourceId}`, careContextType: type, hiType: NAME[type]![0], display: `${NAME[type]![1]} ${istDay(at)}`, sourceId, recordDate: new Date(`${istDay(at)}T00:00:00Z`), version });
  for (const c of await tx.consultation.findMany({ where: { patientId, completedAt: { not: null }, appointment: { status: { notIn: ["CANCELLED", "NO_SHOW"] } } }, select: { id: true, completedAt: true, vitals: true, _count: { select: { items: true } } }, orderBy: { completedAt: "desc" }, take: 500 })) {
    add("OP", c.id, c.completedAt!);
    if (c._count.items) add("RX", c.id, c.completedAt!);
    if (c.vitals && typeof c.vitals === "object" && ["bpSystolic", "bpDiastolic", "pulse", "tempC", "spo2", "weightKg", "heightCm"].some((k) => typeof (c.vitals as Record<string, unknown>)[k] === "number")) add("WELL", c.id, c.completedAt!);
  }
  for (const o of await tx.labOrder.findMany({ where: { patientId, status: "RELEASED", releasedAt: { not: null } }, select: { id: true, releasedAt: true, reportVersion: true }, orderBy: { releasedAt: "desc" }, take: 500 })) add("LAB", o.id, o.releasedAt!, Math.max(1, o.reportVersion));
  for (const o of await tx.imagingOrder.findMany({ where: { patientId, status: "RELEASED", releasedAt: { not: null } }, select: { id: true, releasedAt: true, reportVersion: true }, orderBy: { releasedAt: "desc" }, take: 500 })) add("SCAN", o.id, o.releasedAt!, Math.max(1, o.reportVersion));
  for (const a of await tx.admission.findMany({ where: { patientId, status: "DISCHARGED", dischargedAt: { not: null } }, select: { id: true, dischargedAt: true, summary: true }, take: 200 })) if (a.summary) add("IP", a.id, a.dischargedAt!);
  for (const f of await tx.patientDocument.findMany({ where: { patientId, removedAt: null, visibleToPatient: true, kind: { in: [...SHARED_FILES] }, sizeBytes: { lte: MAX_FILE } }, select: { id: true, createdAt: true }, take: 500 })) add("DOC", f.id, f.createdAt);
  return out;
}

/** Brings the list of care contexts up to date with the record: new documents are added, amended ones get their new version. */
export async function syncContexts(tx: TenantTx, tenantId: string, patientId: string): Promise<AbdmCareContext[]> {
  const ready = await readyDocuments(tx, patientId);
  await tx.abdmCareContext.createMany({ data: ready.map((r) => ({ tenantId, patientId, ...r })), skipDuplicates: true });
  for (const r of ready) if (r.version > 1) await tx.abdmCareContext.updateMany({ where: { patientId, careContextRef: r.careContextRef, version: { lt: r.version } }, data: { version: r.version } });
  const refs = new Set(ready.map((r) => r.careContextRef));
  return (await tx.abdmCareContext.findMany({ where: { patientId, hiType: { not: null } }, orderBy: [{ recordDate: "desc" }, { careContextRef: "asc" }] })).filter((c) => refs.has(c.careContextRef));
}

/** The shape ABDM uses for a patient's care contexts: one group for each kind of record. `count` is how many are in the group. */
export function grouped(patientId: string, display: string, contexts: Pick<AbdmCareContext, "careContextRef" | "display" | "hiType">[]) {
  const by = new Map<string, typeof contexts>();
  for (const c of contexts) by.set(c.hiType!, [...(by.get(c.hiType!) ?? []), c]);
  return [...by].map(([hiType, list]) => ({ referenceNumber: patientId, display, careContexts: list.map((c) => ({ referenceNumber: c.careContextRef, display: c.display })), hiType, count: list.length }));
}
export const masked = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => `${w[0]!.toUpperCase()}***`).join(" ");

// ── linking from here: the patient confirmed their ABHA at the desk and agreed to have their visits linked ──
const MAX_TRIES = 6;
class Taken extends Error {}
const later = (tries: number) => new Date(Date.now() + Math.min(24 * 60, 5 * 2 ** tries) * 60_000);
/** The published codes this flow has to tell apart; everything else is kept and shown as ABDM worded it. */
const CODE = { alreadyLinked: "ABDM-1056", tokenInvalid: ["ABDM-1026", "ABDM-1038"], tokenBlocked: ["ABDM-1027", "ABDM-1092", "ABDM-1022"] };

export async function linkPatient(x: Abdm, tenantId: string, patientId: string, o: { now?: boolean } = {}): Promise<"sent" | "waiting for token" | "nothing to link" | "not agreed"> {
  const h = await liveHospital(x, tenantId);
  const plan = await withTenant(x.db, tenantId, async (tx) => {
    const p = await tx.patient.findUnique({ where: { id: patientId } });
    if (!p?.abhaAddress || p.abhaStatus !== h.confirmed || !p.abhaSharingAgreedAt || p.mergedIntoId) return null;
    const all = await syncContexts(tx, tenantId, patientId), now = new Date();
    // A question nobody answered for ten minutes may be asked again.
    const stuck = new Date(now.getTime() - 10 * 60_000);
    const silent = await tx.abdmExchange.findMany({ where: { kind: { in: ["LINK", "LINK_TOKEN"] }, status: "SENT", sentAt: { lt: stuck }, OR: [{ requestId: { in: all.flatMap((c) => c.linkRequestId ?? []) } }, { refId: patientId }] }, select: { requestId: true } });
    await tx.abdmCareContext.updateMany({ where: { patientId, status: "SENT", linkRequestId: { in: silent.map((s) => s.requestId) } }, data: { status: "FAILED", linkError: "ABDM did not answer", nextTryAt: now } });
    const open = await tx.abdmCareContext.findMany({ where: { id: { in: all.map((c) => c.id) }, status: { in: ["WAITING", "FAILED"] }, ...(o.now ? {} : { attempts: { lt: MAX_TRIES }, OR: [{ nextTryAt: null }, { nextTryAt: { lte: now } }] }) }, orderBy: { attempts: "asc" }, take: 100 });
    const token = await tx.abdmLinkToken.findUnique({ where: { tenantId_patientId_abhaAddress: { tenantId, patientId, abhaAddress: p.abhaAddress } } });
    // One that failed before goes alone, so a single bad one cannot hold the others back.
    const due = open.filter((c) => c.attempts === 0), alone = open.find((c) => c.attempts > 0);
    return { p, batch: due.length ? due : alone ? [alone] : [], more: !due.length && open.length > 1, token };
  });
  if (!plan) return "not agreed";
  const { p, batch, token } = plan, abhaAddress = p.abhaAddress!;
  if (!batch.length) return "nothing to link";

  if (!token?.tokenEnc || !token.expiresAt || token.expiresAt.getTime() < Date.now() + 60_000) {
    if (token?.blockedUntil && token.blockedUntil > new Date()) return "waiting for token";
    if (token?.requestedAt && !token.error && token.requestedAt.getTime() > Date.now() - 10 * 60_000) return "waiting for token";
    const where = { tenantId_patientId_abhaAddress: { tenantId, patientId, abhaAddress } };
    const fail = (error: string, hours: number) => withTenant(x.db, tenantId, (tx) => tx.abdmLinkToken.upsert({ where, create: { tenantId, patientId, abhaAddress, error, blockedUntil: new Date(Date.now() + hours * 3600_000) }, update: { error, blockedUntil: new Date(Date.now() + hours * 3600_000) } }));
    if (!p.gender || !p.dateOfBirth) { await fail("Add the patient's gender and date of birth: ABDM checks them before it links anything", 1); return "waiting for token"; }
    try {
      await ask(x, h, {
        kind: "LINK_TOKEN", refId: patientId, path: PATH.linkToken, headers: { "X-HIP-ID": h.hipId },
        body: { ...(p.abhaNumber ? { abhaNumber: Number(p.abhaNumber) } : {}), abhaAddress, name: p.fullName, gender: { MALE: "M", FEMALE: "F", OTHER: "O" }[p.gender], yearOfBirth: p.dateOfBirth.getUTCFullYear() },
        // Two servers, or a click during the regular round, must not ask twice: ABDM shuts a hospital out for a day over repeated requests.
        also: async (tx, requestId) => {
          await tx.abdmLinkToken.createMany({ data: [{ tenantId, patientId, abhaAddress }], skipDuplicates: true });
          const { count } = await tx.abdmLinkToken.updateMany({ where: { tenantId, patientId, abhaAddress, OR: [{ requestedAt: null }, { requestedAt: token?.requestedAt ?? null }] }, data: { requestId, requestedAt: new Date(), error: null, blockedUntil: null, tokenEnc: null, expiresAt: null } });
          if (!count) throw new Taken();
        },
      });
    } catch (e) {
      if (e instanceof Taken) return "waiting for token";
      if (!(e instanceof AbdmError)) throw e;
      await fail(safeText(e.message), CODE.tokenBlocked.includes(e.code ?? "") ? 24 : 1); // asking again too soon locks the hospital out for a day
    }
    return "waiting for token";
  }

  const ids = batch.map((c) => c.id);
  try {
    await ask(x, h, {
      kind: "LINK", refId: patientId, path: PATH.link, headers: { "X-HIP-ID": h.hipId, "X-LINK-TOKEN": unseal(x.secret, "abdm-link-token", token.tokenEnc) },
      body: { ...(p.abhaNumber ? { abhaNumber: Number(p.abhaNumber) } : {}), abhaAddress, patient: grouped(patientId, masked(p.fullName), batch) },
      also: async (tx, requestId) => {
        const { count } = await tx.abdmCareContext.updateMany({ where: { id: { in: ids }, status: { in: ["WAITING", "FAILED"] } }, data: { status: "SENT", linkRequestId: requestId, linkError: null, attempts: { increment: 1 }, linkedAbhaAddress: abhaAddress } });
        if (count !== ids.length) throw new Taken(); // someone else is linking them at this moment
      },
    });
  } catch (e) {
    if (e instanceof Taken) return "sent";
    if (!(e instanceof AbdmError)) throw e;
    await withTenant(x.db, tenantId, (tx) => linkFailed(tx, tenantId, patientId, { id: { in: ids } }, abhaAddress, { code: e.code, message: e.message }));
  }
  if (plan.more) x.work.run("link", () => linkPatient(x, tenantId, patientId));
  return "sent";
}

async function linkFailed(tx: TenantTx, tenantId: string, patientId: string, which: { id: { in: string[] } } | { linkRequestId: string }, abhaAddress: string | null, error: { code: string | null; message: string }) {
  const rows = await tx.abdmCareContext.findMany({ where: { ...which, status: "SENT" } });
  if (error.code === CODE.alreadyLinked && rows.length === 1) return void (await tx.abdmCareContext.update({ where: { id: rows[0]!.id }, data: { status: "LINKED", linkedAt: new Date(), linkedVia: "HOSPITAL", linkError: null, toldVersion: rows[0]!.version } }));
  if (CODE.tokenInvalid.includes(error.code ?? "")) await tx.abdmLinkToken.updateMany({ where: { tenantId, patientId, ...(abhaAddress ? { abhaAddress } : {}) }, data: { tokenEnc: null, expiresAt: null, requestedAt: null } });
  for (const r of rows) await tx.abdmCareContext.update({ where: { id: r.id }, data: { status: "FAILED", linkError: safeText(error.message), nextTryAt: error.code === CODE.alreadyLinked || CODE.tokenInvalid.includes(error.code ?? "") ? new Date() : later(r.attempts), linkedAbhaAddress: null } });
}

type Err = { code: string | null; message: string } | null;
/** The token arrived, or was refused. */
export async function onLinkToken(x: Abdm, tenantId: string, requestId: string, a: { abhaAddress?: string | undefined; linkToken?: string | undefined; error: Err }) {
  const patientId = await withTenant(x.db, tenantId, async (tx) => {
    const q = await answered(tx, tenantId, "LINK_TOKEN", requestId, a.error);
    if (!q) return null;
    const row = await tx.abdmLinkToken.findFirst({ where: { requestId } });
    if (!row || (a.abhaAddress && a.abhaAddress !== row.abhaAddress)) return null;
    if (a.error || !a.linkToken) { await tx.abdmLinkToken.update({ where: { id: row.id }, data: { error: safeText(a.error?.message ?? "ABDM gave no token"), blockedUntil: new Date(Date.now() + (CODE.tokenBlocked.includes(a.error?.code ?? "") ? 24 : 1) * 3600_000) } }); return null; }
    await tx.abdmLinkToken.update({ where: { id: row.id }, data: { tokenEnc: seal(x.secret, "abdm-link-token", a.linkToken), expiresAt: new Date(Date.now() + (TIMING.linkTokenDays - 1) * 86_400_000), error: null, blockedUntil: null } });
    return row.patientId;
  });
  if (patientId) x.work.run("link", () => linkPatient(x, tenantId, patientId, { now: true })); // whoever asked is waiting for exactly this
}
/** ABDM says whether the visits were linked. */
export async function onLinked(x: Abdm, tenantId: string, requestId: string, a: { error: Err }) {
  const again = await withTenant(x.db, tenantId, async (tx) => {
    const q = await answered(tx, tenantId, "LINK", requestId, a.error);
    if (!q) return null;
    if (a.error) { await linkFailed(tx, tenantId, q.refId!, { linkRequestId: requestId }, null, a.error); return a.error.code === CODE.alreadyLinked ? q.refId : null; }
    const rows = await tx.abdmCareContext.findMany({ where: { linkRequestId: requestId, status: "SENT" } });
    for (const r of rows) await tx.abdmCareContext.update({ where: { id: r.id }, data: { status: "LINKED", linkedAt: new Date(), linkedVia: "HOSPITAL", linkError: null, toldVersion: r.version } });
    await tx.auditLog.create({ data: { tenantId, action: "abdm.link", entity: "patient", entityId: q.refId!, meta: { requestId, linked: rows.length } } });
    return null;
  });
  if (again) x.work.run("link", () => linkPatient(x, tenantId, again));
}
/** An amended report: ABDM is told, so apps that already fetched the old one know to ask again. */
export async function tellChanged(x: Abdm, tenantId: string): Promise<number> {
  const h = await liveHospital(x, tenantId);
  const rows = await withTenant(x.db, tenantId, (tx) => tx.$queryRaw<{ id: string; ref: string; patient: string; address: string; hi: string; version: number }[]>`SELECT id, care_context_ref AS ref, patient_id AS patient, linked_abha_address AS address, hi_type AS hi, version FROM hms.abdm_care_contexts WHERE status = 'LINKED' AND version > COALESCE(told_version, 0) AND (next_try_at IS NULL OR next_try_at <= now()) LIMIT 50`);
  for (const c of rows) await ask(x, h, {
    kind: "CONTEXT_CHANGED", refId: c.id, path: PATH.contextChanged, headers: { "X-HIP-ID": h.hipId },
    body: { notification: { patient: { id: c.address }, careContext: { patientReference: c.patient, careContextReference: c.ref }, hiTypes: [c.hi], date: new Date().toISOString(), hip: { id: h.hipId } } },
    also: (tx) => tx.abdmCareContext.update({ where: { id: c.id }, data: { toldVersion: c.version, nextTryAt: null } }),
  }).catch((e) => { if (!(e instanceof AbdmError)) throw e; return withTenant(x.db, tenantId, (tx) => tx.abdmCareContext.update({ where: { id: c.id }, data: { toldVersion: null, nextTryAt: later(3) } })); });
  return rows.length;
}
export async function onChangedTold(x: Abdm, tenantId: string, requestId: string, error: Err) {
  await withTenant(x.db, tenantId, async (tx) => { const q = await answered(tx, tenantId, "CONTEXT_CHANGED", requestId, error); if (q && error) await tx.abdmCareContext.updateMany({ where: { id: q.refId! }, data: { toldVersion: null, nextTryAt: later(3) } }); });
}

// ── the document behind a care context, made when it is asked for ──
export async function facilityOf(x: Abdm, tenantId: string, hfrId: string, name: string): Promise<Facility> {
  const p = await x.db.tenantProfile.findUnique({ where: { tenantId } });
  return { id: tenantId, name, hfrId, registrationNo: p?.registrationNo ?? null, address: p ? { line1: p.addressLine1, city: p.city, state: p.state, pincode: p.pincode } : null };
}
async function clinician(x: Abdm, tx: TenantTx, tenantId: string, id: string | null): Promise<Clinician | null> {
  if (!id) return null;
  const [p, i] = [await tx.doctorProfile.findUnique({ where: { tenantId_identityId: { tenantId, identityId: id } } }), await x.db.identity.findUnique({ where: { id }, select: { fullName: true } })];
  const name = p?.displayName ?? i?.fullName;
  return name ? { id, name, registrationNo: p?.registrationNo ?? null, hprId: p?.hprId ?? null } : null;
}
/** Null: the record behind it is no longer there to share (a report withdrawn, a file taken back from the patient). */
export async function documentFor(x: Abdm, tx: TenantTx, tenantId: string, facility: Facility, c: Pick<AbdmCareContext, "careContextType" | "sourceId" | "patientId">, abhaAddress: string): Promise<Record<string, unknown> | null> {
  const p = await tx.patient.findUnique({ where: { id: c.patientId } });
  if (!p || !c.sourceId) return null;
  const mine = p.abhaAddress === abhaAddress && p.abhaStatus !== "UNVERIFIED"; // a number nobody confirmed does not travel
  const patient: Person = { id: p.id, patientNo: p.patientNo, fullName: p.fullName, gender: p.gender, dateOfBirth: p.dateOfBirth, dobEstimated: p.dobEstimated, phone: p.phone, abhaNumber: mine ? p.abhaNumber : null, abhaAddress };
  const id = c.sourceId, of = { id, patientId: c.patientId };
  if (c.careContextType === "OP" || c.careContextType === "RX" || c.careContextType === "WELL") {
    const v = await tx.consultation.findFirst({ where: { ...of, completedAt: { not: null } }, include: { appointment: true, items: true, labOrders: { where: { status: { not: "CANCELLED" } }, include: { items: true } } } });
    if (!v?.completedAt) return null;
    const allergies = await tx.patientAllergy.findMany({ where: { patientId: p.id, recordedAt: { lte: v.completedAt }, OR: [{ endedAt: null }, { endedAt: { gt: v.completedAt } }] } });
    const d = {
      facility, patient, doctor: await clinician(x, tx, tenantId, v.doctorId), visit: { id: v.appointmentId, channel: v.appointment.channel, startedAt: v.createdAt, completedAt: v.completedAt },
      complaints: v.complaints, diagnosis: v.diagnosis, advice: v.advice, followUpOn: v.followUpOn, vitals: v.vitals, medicines: v.items,
      allergies: allergies.length ? allergies : p.allergyStatus === "NONE_KNOWN" && p.allergyConfirmedAt && p.allergyConfirmedAt <= v.completedAt ? ("NONE_KNOWN" as const) : null,
      tests: v.labOrders.flatMap((o) => o.items.map((i) => ({ id: i.id, name: i.testName, orderedAt: o.createdAt }))),
    };
    return c.careContextType === "OP" ? buildVisit(d) : c.careContextType === "RX" ? buildPrescription(d) : buildWellness(d);
  }
  if (c.careContextType === "LAB") {
    const o = await tx.labOrder.findFirst({ where: { ...of, status: "RELEASED", releasedAt: { not: null } }, include: { items: true } });
    if (!o?.releasedAt) return null;
    return buildLabReport({
      facility, patient, doctor: await clinician(x, tx, tenantId, o.releasedBy), order: { id: o.id, orderNo: o.orderNo, collectedAt: o.collectedAt, releasedAt: o.releasedAt, amended: o.reportVersion > 1 },
      results: o.items.map((i) => ({ id: i.id, name: i.testName, text: i.resultText, value: i.resultValue === null ? null : Number(i.resultValue), unit: i.unit, range: i.refRange, low: i.refLow === null ? null : Number(i.refLow), high: i.refHigh === null ? null : Number(i.refHigh), flag: i.flag, method: i.method, notes: i.notes })),
    });
  }
  if (c.careContextType === "SCAN") {
    const o = await tx.imagingOrder.findFirst({ where: { ...of, status: "RELEASED", releasedAt: { not: null } } });
    const r = o?.releasedAt ? await tx.imagingReport.findFirst({ where: { orderId: o.id, reportVersion: o.reportVersion } }) : null;
    return o?.releasedAt && r ? buildScanReport({ facility, patient, doctor: await clinician(x, tx, tenantId, r.issuedBy ?? o.releasedBy), order: { id: o.id, accessionNo: o.accessionNo, study: o.studyName, performedAt: o.performedAt, releasedAt: o.releasedAt, amended: o.reportVersion > 1 }, report: { ...r, pdf: (await scanReport(x.db, tenantId, of, false)).pdf } }) : null;
  }
  if (c.careContextType === "IP") {
    const a = await tx.admission.findFirst({ where: { ...of, status: "DISCHARGED", dischargedAt: { not: null } }, include: { surgeries: { where: { status: "COMPLETED" } } } });
    if (!a?.dischargedAt || !a.summary) return null;
    return buildDischarge({
      facility, patient, doctor: await clinician(x, tx, tenantId, a.dischargedBy ?? a.doctorId), stay: { id: a.id, admissionNo: a.admissionNo, admittedAt: a.admittedAt, dischargedAt: a.dischargedAt, reason: a.reason },
      summary: a.summary as Record<string, string>, procedures: a.surgeries.map((s) => ({ id: s.id, name: s.procedure, startedAt: s.startedAt, endedAt: s.endedAt })),
    });
  }
  const f = await tx.patientDocument.findFirst({ where: { ...of, removedAt: null, visibleToPatient: true, kind: { in: [...SHARED_FILES] }, sizeBytes: { lte: MAX_FILE } } });
  return f ? buildHealthDocument({ facility, patient, doctor: null, file: { id: f.id, title: f.title, mimeType: f.mimeType, addedAt: f.createdAt, bytes: await x.store.get(f.storageKey) } }) : null;
}
