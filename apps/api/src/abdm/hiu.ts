import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Prisma, withTenant, type TenantTx } from "@hms/db";
import type { z } from "zod";
import { seal, unseal } from "../sealed";
import { httpError } from "../util";
import { AbdmError, answered, ask, asHttp, call, liveHospital, safeText, type Abdm, type Hospital } from "./client";
import { PATH, PURPOSE_URI, PURPOSES, REGISTRATION_SYSTEM, TIMING } from "./config";
import { decryptRecord, keyMaterial, newKey, recordChecksum, type OwnKey } from "./crypto";
import { isSignedConsent } from "./gateway";
import { endConsent } from "./hip";
import { consentDetail, isHiType, type hiuConsent, type onConsentFetch, type onDataRequest, type pushed } from "./messages";
import { readable } from "./reading";
import { checkDocument } from "./validate";

/** This hospital asking for records held elsewhere (HIU): a doctor asks, the patient decides in their own app, and what arrives stays apart from our own record. */
type Live = Hospital & { hipId: string };
type Err = { code: string | null; message: string } | null;

export interface Asking { patientId: string; doctorId: string; purpose: "CAREMGT" | "BTG"; hiTypes: string[]; from: Date; to: Date; eraseAt: Date }
export async function requestConsent(x: Abdm, tenantId: string, a: Asking) {
  const h = await liveHospital(x, tenantId);
  if (!x.platform.publicUrl) throw httpError(409, "Records cannot be received yet: this system's public address is not set");
  const row = await withTenant(x.db, tenantId, async (tx) => {
    const p = await tx.patient.findUnique({ where: { id: a.patientId } });
    if (!p || p.mergedIntoId) throw httpError(404, "Patient not found");
    if (!p.abhaAddress || p.abhaStatus !== h.confirmed) throw httpError(409, "Confirm the patient's ABHA address first. The request goes to that address");
    const d = await tx.doctorProfile.findUnique({ where: { tenantId_identityId: { tenantId, identityId: a.doctorId } } });
    if (!d?.registrationNo) throw httpError(409, "Only a doctor with a registration number on their profile can ask for records. Add it under Settings, Doctors");
    const made = await tx.abdmConsentRequest.create({ data: { tenantId, patientId: p.id, requestedBy: a.doctorId, abhaAddress: p.abhaAddress, purpose: a.purpose, hiTypes: a.hiTypes, dateFrom: a.from, dateTo: a.to, eraseAt: a.eraseAt } });
    await tx.auditLog.create({ data: { tenantId, actorIdentityId: a.doctorId, action: "abdm.consent_ask", entity: "patient", entityId: p.id, meta: { requestId: made.id, purpose: a.purpose, hiTypes: a.hiTypes, eraseAt: a.eraseAt.toISOString() } } });
    return { made, doctor: { name: d.displayName, registrationNo: d.registrationNo } };
  });
  try {
    await ask(x, h, { kind: "CONSENT_REQUEST", refId: row.made.id, path: PATH.consentInit, headers: { "X-HIU-ID": h.hipId }, body: { consent: {
      purpose: { text: PURPOSES[a.purpose], code: a.purpose, refUri: PURPOSE_URI }, patient: { id: row.made.abhaAddress }, hiu: { id: h.hipId },
      requester: { name: row.doctor.name, identifier: { type: "REGNO", value: row.doctor.registrationNo, system: REGISTRATION_SYSTEM } }, hiTypes: a.hiTypes,
      permission: { accessMode: "VIEW", dateRange: { from: a.from.toISOString(), to: a.to.toISOString() }, dataEraseAt: a.eraseAt.toISOString(), frequency: { unit: "HOUR", value: 1, repeats: 0 } },
    } } });
  } catch (e) {
    if (e instanceof AbdmError) await withTenant(x.db, tenantId, (tx) => tx.abdmConsentRequest.update({ where: { id: row.made.id }, data: { status: "FAILED", error: safeText(e.message) } }));
    asHttp(e);
  }
  return row.made.id;
}

export async function onRequested(x: Abdm, tenantId: string, requestId: string, a: { id: string | null; error: Err }) {
  await withTenant(x.db, tenantId, async (tx) => {
    const q = await answered(tx, tenantId, "CONSENT_REQUEST", requestId, a.error);
    if (q) await tx.abdmConsentRequest.updateMany({ where: { id: q.refId!, status: "SENDING" }, data: a.error || !a.id ? { status: "FAILED", error: safeText(a.error?.message ?? "ABDM gave no request number") } : { status: "REQUESTED", gatewayRequestId: a.id } });
  });
}
/** Asks ABDM where a request stands, for when its own message about it never came. */
export async function askStatus(x: Abdm, tenantId: string, id: string) {
  const h = await liveHospital(x, tenantId);
  const r = await withTenant(x.db, tenantId, (tx) => tx.abdmConsentRequest.findUnique({ where: { id } }));
  if (!r) throw httpError(404, "Request not found");
  if (!r.gatewayRequestId || !["REQUESTED", "GRANTED"].includes(r.status)) throw httpError(409, "There is nothing to check for this request");
  await ask(x, h, { kind: "CONSENT_STATUS", refId: r.id, path: PATH.consentStatus, headers: { "X-HIU-ID": h.hipId }, body: { consentRequestId: r.gatewayRequestId } }).catch(asHttp);
}

type Decision = { consentRequestId?: string | null | undefined; status: string; consentArtefacts: { id: string }[] };
/** What the patient decided. Granted: every artefact is fetched, one for each hospital that holds records. Ended: everything received under it is erased at once. */
async function decided(x: Abdm, h: Live, d: Decision) {
  const ended = d.status === "REVOKED" || d.status === "EXPIRED" || d.status === "DENIED" ? d.status : null;
  const fetch = await withTenant(x.db, h.tenantId, async (tx) => {
    const r = d.consentRequestId ? await tx.abdmConsentRequest.findUnique({ where: { tenantId_gatewayRequestId: { tenantId: h.tenantId, gatewayRequestId: d.consentRequestId } }, include: { artefacts: { select: { consentId: true } } } }) : null;
    if (ended) {
      const ids = d.consentArtefacts.length ? d.consentArtefacts.map((a) => a.id) : (r?.artefacts.map((a) => a.consentId) ?? []);
      for (const id of ids) { const row = await endConsent(tx, h.tenantId, "HIU", id, ended); await eraseRecords(tx, h.tenantId, row.id, ended === "EXPIRED" ? "EXPIRED" : "REVOKED"); }
      // One hospital's artefact may end while the others go on.
      const requests = r ? [r.id] : [...new Set((await tx.abdmConsentArtifact.findMany({ where: { role: "HIU", consentId: { in: ids }, consentRequestId: { not: null } }, select: { consentRequestId: true } })).map((a) => a.consentRequestId!))];
      for (const id of requests) if (!(await tx.abdmConsentArtifact.count({ where: { consentRequestId: id, status: "GRANTED" } }))) await tx.abdmConsentRequest.updateMany({ where: { id, status: { in: ["REQUESTED", "GRANTED"] } }, data: { status: ended } });
      return null;
    }
    if (d.status !== "GRANTED" || !r || !["REQUESTED", "GRANTED"].includes(r.status)) return null;
    await tx.abdmConsentRequest.update({ where: { id: r.id }, data: { status: "GRANTED" } });
    const have = new Set((await tx.abdmConsentArtifact.findMany({ where: { role: "HIU", consentId: { in: d.consentArtefacts.map((a) => a.id) } }, select: { consentId: true } })).map((a) => a.consentId));
    return { requestId: r.id, ids: d.consentArtefacts.map((a) => a.id).filter((id) => !have.has(id)) };
  });
  for (const consentId of fetch?.ids ?? []) await ask(x, h, { kind: "CONSENT_FETCH", refId: fetch!.requestId, path: PATH.consentFetch, headers: { "X-HIU-ID": h.hipId }, body: { consentId } });
}
export async function onHiuConsent(x: Abdm, h: Live, requestId: string, { notification: n }: z.infer<typeof hiuConsent>) {
  await call(x, h, { name: "answer to a consent", path: PATH.hiuOnConsent, repeatable: true, body: { acknowledgement: n.consentArtefacts.map((a) => ({ status: "OK", consentId: a.id })), response: { requestId } } });
  await decided(x, h, n);
}
export async function onStatus(x: Abdm, h: Live, requestId: string, a: { consentRequest?: { id: string; status: string; consentArtefacts: { id: string }[] } | null | undefined; error: Err }) {
  const q = await withTenant(x.db, h.tenantId, (tx) => answered(tx, h.tenantId, "CONSENT_STATUS", requestId, a.error));
  if (q && a.consentRequest) await decided(x, h, { consentRequestId: a.consentRequest.id, status: a.consentRequest.status, consentArtefacts: a.consentRequest.consentArtefacts });
}

/** The artefact itself. It must be the one asked for, from this patient, for this hospital, and signed; then the records are asked for. */
export async function onFetched(x: Abdm, h: Live, requestId: string, a: z.infer<typeof onConsentFetch>) {
  const parsed = a.consent ? consentDetail.safeParse(a.consent.consentDetail) : null, d = parsed?.success ? parsed.data : null, trust = x.platform.trust(h.sandbox);
  const signed = !!a.consent && !!trust && (await isSignedConsent(trust, a.consent.consentDetail, a.consent.signature));
  const transferId = await withTenant(x.db, h.tenantId, async (tx) => {
    const q = await answered(tx, h.tenantId, "CONSENT_FETCH", requestId, a.error);
    if (!q) return null;
    const r = await tx.abdmConsentRequest.findUniqueOrThrow({ where: { id: q.refId! } });
    const why = a.error?.message ?? (!d || a.consent!.status !== "GRANTED" ? "ABDM sent an incomplete consent" : d.patient.id.toLowerCase() !== r.abhaAddress ? "The consent is from another person" : d.hiu && d.hiu.id !== h.hipId ? "The consent is for another facility" : !d.hip ? "The consent names no hospital" : !signed && x.platform.consentSignature === "REQUIRED" ? "The signature of the consent could not be confirmed" : d.eraseAt <= new Date() ? "The consent has already expired" : null);
    if (why || !d) {
      await tx.abdmConsentRequest.update({ where: { id: r.id }, data: { error: safeText(why ?? "") } });
      await tx.auditLog.create({ data: { tenantId: h.tenantId, action: "abdm.consent_refused", entity: "patient", entityId: r.patientId, meta: { role: "HIU", why: safeText(why ?? "") } } });
      return null;
    }
    const { count } = await tx.abdmConsentArtifact.createMany({ skipDuplicates: true, data: [{
      tenantId: h.tenantId, role: "HIU", consentId: d.consentId, patientId: r.patientId, abhaAddress: r.abhaAddress, status: "GRANTED", purpose: d.purpose.code, purposeText: d.purpose.text ?? null, hiTypes: d.hiTypes, dateFrom: d.from, dateTo: d.to, expiry: d.eraseAt, hipId: d.hip!.id, hipName: d.hip!.name ?? null, hiuId: h.hipId, hiuName: d.hiu?.name ?? h.name,
      requesterName: d.requester?.name ?? null, careContexts: d.careContexts.map((c) => c.careContextReference), artefact: JSON.stringify(a.consent!.consentDetail), signature: typeof a.consent!.signature === "string" ? a.consent!.signature : null, signatureState: signed ? "VALID" : "NOT_CHECKED", consentRequestId: r.id,
    }] });
    if (!count) return null;
    const c = await tx.abdmConsentArtifact.findUniqueOrThrow({ where: { tenantId_role_consentId: { tenantId: h.tenantId, role: "HIU", consentId: d.consentId } } });
    await tx.auditLog.create({ data: { tenantId: h.tenantId, action: "abdm.consent", entity: "patient", entityId: r.patientId, meta: { role: "HIU", consentId: d.consentId, from: d.hip!.name ?? d.hip!.id, hiTypes: d.hiTypes, until: d.eraseAt.toISOString(), signature: signed ? "valid" : "not checked" } } });
    return c.id;
  });
  if (transferId) await askForRecords(x, h, transferId);
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
/** Asks for the records under one consent. The address to send them to works for this transfer only, and stops when it ends. */
export async function askForRecords(x: Abdm, h: Live, artefactId: string) {
  const key = newKey(), token = randomBytes(32).toString("base64url"), deadline = new Date(Date.now() + TIMING.transferMinutes * 60_000);
  const out = await withTenant(x.db, h.tenantId, async (tx) => {
    const c = await tx.abdmConsentArtifact.findFirst({ where: { id: artefactId, role: "HIU", status: "GRANTED", expiry: { gt: new Date() } } });
    if (!c) throw httpError(409, "This consent has ended");
    if (await tx.abdmTransfer.count({ where: { consentArtifactId: c.id, finishedAt: null, deadline: { gt: new Date() } } })) throw httpError(409, "These records are already on their way");
    const t = await tx.abdmTransfer.create({ data: { tenantId: h.tenantId, role: "HIU", consentArtifactId: c.id, dateFrom: c.dateFrom, dateTo: c.dateTo, ownKeyEnc: seal(x.secret, "abdm-transfer-key", JSON.stringify(key)), pushTokenHash: hash(token), deadline } });
    return { t, c };
  });
  try {
    await ask(x, h, { kind: "DATA_REQUEST", refId: out.t.id, path: PATH.dataRequest, headers: { "X-HIU-ID": h.hipId }, body: { hiRequest: { consent: { id: out.c.consentId }, dateRange: { from: out.c.dateFrom.toISOString(), to: out.c.dateTo.toISOString() }, dataPushUrl: `${x.platform.publicUrl}/abdm/push/${h.tenantId}.${token}`, keyMaterial: keyMaterial(key, deadline) } } });
  } catch (e) {
    if (e instanceof AbdmError) await withTenant(x.db, h.tenantId, (tx) => finish(tx, out.t.id, "FAILED", safeText(e.message)));
    throw e;
  }
}
const finish = (tx: TenantTx, id: string, status: "DONE" | "PARTLY" | "FAILED", error: string | null) => tx.abdmTransfer.updateMany({ where: { id, finishedAt: null }, data: { status, error, finishedAt: new Date(), ownKeyEnc: null, pushTokenHash: null, pushUrl: null, peerKey: Prisma.DbNull } });
export async function onDataAccepted(x: Abdm, h: Live, requestId: string, a: z.infer<typeof onDataRequest>) {
  await withTenant(x.db, h.tenantId, async (tx) => {
    const q = await answered(tx, h.tenantId, "DATA_REQUEST", requestId, a.error);
    if (!q) return;
    if (a.error || !a.hiRequest) return void (await finish(tx, q.refId!, "FAILED", safeText(a.error?.message ?? "ABDM gave no transaction number")));
    await tx.abdmTransfer.updateMany({ where: { id: q.refId!, transactionId: null }, data: { transactionId: a.hiRequest.transactionId } }); // the first page can be faster than this message
  });
}

/** Whether this address stands for a transfer that is still open. Asked before the body is read, so a stranger cannot make the server take in a large one. */
export const expects = async (x: Abdm, tenantId: string, token: string) => (await withTenant(x.db, tenantId, (tx) => tx.abdmTransfer.count({ where: { role: "HIU", pushTokenHash: hash(token), finishedAt: null, deadline: { gt: new Date() } } }))) > 0;

type Got = { careContextReference: string; hiStatus: "OK" | "ERRORED"; description: string };
/** One page of records, straight from the hospital that holds them. Null: the address means nothing here, or no longer does. */
export async function receive(x: Abdm, tenantId: string, token: string, page: z.infer<typeof pushed>): Promise<{ accepted: boolean } | null> {
  const wanted = hash(token);
  const t = await withTenant(x.db, tenantId, (tx) => tx.abdmTransfer.findFirst({ where: { role: "HIU", pushTokenHash: wanted, finishedAt: null, deadline: { gt: new Date() }, consent: { status: "GRANTED", expiry: { gt: new Date() } } }, include: { consent: { include: { patient: true } } } }));
  if (!t?.ownKeyEnc || !timingSafeEqual(Buffer.from(t.pushTokenHash!), Buffer.from(wanted)) || (t.transactionId !== null && t.transactionId !== page.transactionId)) return null;
  const key = JSON.parse(unseal(x.secret, "abdm-transfer-key", t.ownKeyEnc)) as OwnKey, peer = { keyValue: page.keyMaterial.dhPublicKey.keyValue, nonce: page.keyMaterial.nonce }, c = t.consent;
  const got: Got[] = [], keep: Prisma.AbdmExternalRecordCreateManyInput[] = [];
  for (const e of page.entries) {
    const say = (description: string, ok = false) => got.push({ careContextReference: e.careContextReference, hiStatus: ok ? "OK" : "ERRORED", description });
    if (c.careContexts.length && !c.careContexts.includes(e.careContextReference)) { say("This record is not part of the consent"); continue; }
    if (!e.content) { say("Only records sent in the message itself can be received"); continue; }
    let plain: string;
    try { plain = decryptRecord(e.content, key, peer); } catch { say("The record could not be decrypted"); continue; }
    if (e.checksum && /^[0-9a-f]{32}$/i.test(e.checksum) && e.checksum.toLowerCase() !== recordChecksum(plain)) { say("The checksum does not match"); continue; }
    let doc: unknown;
    try { doc = JSON.parse(plain); } catch { say("The record is not a FHIR document"); continue; }
    const { issues, composition } = checkDocument(doc);
    if (!composition) { say("The record is not a FHIR document"); continue; }
    const r = readable(doc);
    // Whose record it says it is, next to whose consent it came under.
    const other = r.abhaNumbers.length && c.patient?.abhaNumber && !r.abhaNumbers.includes(c.patient.abhaNumber) ? ["The record carries another ABHA number than the patient's. Check that it is theirs"] : [];
    keep.push({ tenantId, patientId: c.patientId!, consentArtifactId: c.id, sourceId: c.hipId!, sourceName: c.hipName ?? r.hospital, careContextRef: e.careContextReference, hiType: r.hiType && isHiType(r.hiType) ? r.hiType : null, title: r.title?.slice(0, 200) ?? null, recordDate: r.date, contentEnc: seal(x.secret, "abdm-record", plain), digest: createHash("sha256").update(plain).digest("hex"), issues: [...other, ...issues].slice(0, 20), eraseAt: c.expiry });
    say("Received", true);
  }
  const done = await withTenant(x.db, tenantId, async (tx) => {
    // Locked, so two pages arriving together are counted one after the other, and a consent that ends at this moment is seen.
    await tx.$queryRaw`SELECT id FROM hms.abdm_transfers WHERE id = ${t.id}::uuid FOR UPDATE`;
    const nowT = await tx.abdmTransfer.findUniqueOrThrow({ where: { id: t.id }, include: { consent: { select: { status: true } } } });
    if (nowT.finishedAt || nowT.consent.status !== "GRANTED" || (nowT.transactionId !== null && nowT.transactionId !== page.transactionId)) return "ended" as const;
    if (nowT.pagesDone.includes(page.pageNumber)) return "again" as const; // the sender did not hear us the first time
    if (keep.length) await tx.abdmExternalRecord.createMany({ data: keep, skipDuplicates: true });
    const pagesDone = [...nowT.pagesDone, page.pageNumber], results = [...(nowT.results as unknown as Got[]), ...got], pages = Math.max(nowT.pagesExpected ?? 0, page.pageCount);
    await tx.abdmTransfer.update({ where: { id: t.id }, data: { status: "RUNNING", transactionId: page.transactionId, pagesDone, results: results as unknown as Prisma.InputJsonValue, pagesExpected: pages } });
    if (pagesDone.length < pages) return null;
    const bad = results.filter((r) => r.hiStatus !== "OK").length;
    await finish(tx, t.id, bad === results.length ? "FAILED" : bad ? "PARTLY" : "DONE", null);
    return { results, consentId: c.consentId, transactionId: page.transactionId, hipId: c.hipId! };
  });
  if (done === "ended") return null;
  if (done && done !== "again") x.work.run("transfer report", async () => reportReceived(x, await liveHospital(x, tenantId), done));
  return { accepted: true };
}
const reportReceived = (x: Abdm, h: Live, d: { results: Got[]; consentId: string; transactionId: string; hipId: string }) => call(x, h, { name: "end of a transfer", path: PATH.transferDone, repeatable: true, body: { notification: { consentId: d.consentId, transactionId: d.transactionId, doneAt: new Date().toISOString(), notifier: { type: "HIU", id: h.hipId }, statusNotification: { sessionStatus: d.results.some((r) => r.hiStatus === "OK") ? "RECEIVED" : "FAILED", hipId: d.hipId, statusResponses: d.results } } } });

/** Transfers whose time is over: what came is kept, what did not is said. */
export async function closeLateTransfers(x: Abdm, tenantId: string) {
  const late = await withTenant(x.db, tenantId, async (tx) => {
    const rows = await tx.abdmTransfer.findMany({ where: { finishedAt: null, deadline: { lt: new Date() } }, include: { consent: true }, take: 50 });
    for (const t of rows) await finish(tx, t.id, t.pagesDone.length ? "PARTLY" : "FAILED", t.role === "HIU" ? (t.pagesDone.length ? "Some records did not arrive in time" : "No records arrived in time") : "The transfer did not finish in time");
    return rows;
  });
  for (const t of late) if (t.role === "HIU" && t.transactionId) x.work.run("transfer report", async () => reportReceived(x, await liveHospital(x, tenantId), { results: t.results as unknown as Got[], consentId: t.consent.consentId, transactionId: t.transactionId!, hipId: t.consent.hipId! }));
}

/** Empties records whose consent has ended. The row stays, to show what was held, from where, and when it was erased. */
export async function eraseRecords(tx: TenantTx, tenantId: string, artefactId: string, why: "REVOKED" | "EXPIRED"): Promise<number> {
  const rows = await tx.abdmExternalRecord.findMany({ where: { consentArtifactId: artefactId, erasedAt: null }, select: { id: true, patientId: true } });
  if (!rows.length) return 0;
  await tx.abdmExternalRecord.updateMany({ where: { id: { in: rows.map((r) => r.id) }, erasedAt: null }, data: { contentEnc: null, erasedAt: new Date(), erasedWhy: why } });
  await tx.auditLog.create({ data: { tenantId, action: "abdm.records_erased", entity: "patient", entityId: rows[0]!.patientId, meta: { records: rows.length, why } } });
  return rows.length;
}
