import { randomUUID } from "node:crypto";
import { generateOtp, hashOtp, safeEqualHex } from "@hms/auth";
import { nextSeq, Prisma, withTenant, type TenantTx } from "@hms/db";
import { render, toE164India } from "@hms/notifications";
import type { z } from "zod";
import { confirmAbha } from "../abha";
import { todayIst } from "../guards";
import { seal, unseal } from "../sealed";
import { accessToken, call, safeText, type Abdm, type Hospital } from "./client";
import { FIRST_PAGE, PATH, SHARE_TOKEN_EXPIRY, TIMING } from "./config";
import { documentFor, facilityOf, grouped, masked, syncContexts } from "./contexts";
import { encryptRecord, keyMaterial, newKey, recordChecksum, type KeyMaterial } from "./crypto";
import { isSignedConsent } from "./gateway";
import { consentDetail, type discover, type hipConsent, type hiRequest, type linkConfirm, type linkInit, type share } from "./messages";
import { checkedUrl, postJson } from "./net";

/** This hospital as the holder of records (HIP): being found, linked to, given a consent, and asked to send. Everything here starts with the gateway. */
type Live = Hospital & { hipId: string };
type Problem = { code: string; message: string };
const reply = (requestId: string) => ({ response: { requestId } });
const back = (x: Abdm, h: Live, name: string, path: string, body: object, headers: Record<string, string> = {}) => call(x, h, { name, path, body, headers, repeatable: true });

// ── who is this? ──
type Asked = z.infer<typeof discover>["patient"];
type Candidate = { id: string; patientNo: string; fullName: string; phone: string | null; gender: "MALE" | "FEMALE" | "OTHER" | null; dateOfBirth: Date | null; abhaNumber: string | null; abhaAddress: string | null; abhaStatus: string | null };
const candidate = { id: true, patientNo: true, fullName: true, phone: true, gender: true, dateOfBirth: true, abhaNumber: true, abhaAddress: true, abhaStatus: true } as const;
const GENDER: Record<string, Candidate["gender"]> = { M: "MALE", F: "FEMALE", O: "OTHER", T: "OTHER", D: "OTHER" };
/** Indian mobiles are stored as ten digits; the gateway sends them with the country code. Anything else matches nobody. */
const mobile = (v: string) => /^(?:\+?91)?([6-9]\d{9})$/.exec(v.replace(/[\s-]/g, ""))?.[1] ?? null;
const digits = (v: string) => v.replace(/\D/g, "");
/** An ABHA counts only once the same environment confirmed it: a number typed at the desk identifies nobody. */
const holds = (p: Candidate, i: { type: string; value: string }, confirmed: string) =>
  i.type === "MOBILE" ? p.phone !== null && p.phone === mobile(i.value) : i.type === "MR" ? p.patientNo === i.value.trim()
  : p.abhaStatus !== confirmed ? false : i.type === "ABHA_NUMBER" ? p.abhaNumber !== null && p.abhaNumber === digits(i.value) : i.type === "ABHA_ADDRESS" ? p.abhaAddress !== null && p.abhaAddress === i.value.trim().toLowerCase() : false;

const words = (s: string) => s.normalize("NFKD").toLowerCase().replace(/^(dr|mr|mrs|ms|smt|shri|master|baby)\.?\s+/, "").split(/[^\p{L}\p{M}]+/u).filter(Boolean);
/** Same person's name, allowing for order, a missing part or an initial ("R Sharma", "Sharma Rohan"), but at least one whole word must agree. */
export function sameName(a: string, b: string): boolean {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length) as [string[], string[]];
  const left = [...long];
  let whole = 0;
  const take = (i: number) => (i < 0 ? false : (left.splice(i, 1), true));
  const rest = short.filter((w) => { const hit = take(left.indexOf(w)); if (hit && w.length > 1) whole++; return !hit; });
  return whole > 0 && rest.every((w) => take(left.findIndex((l) => (w.length === 1 && l.startsWith(w)) || (l.length === 1 && w.startsWith(l)))));
}
/** A shared family phone is normal, so an identifier alone never picks a person: name, gender and year of birth must agree as well. */
const isSamePerson = (p: Candidate, asked: Asked, confirmed: string) =>
  // Someone whose confirmed ABHA is another one is another person, whatever else agrees.
  !(p.abhaStatus === confirmed && p.abhaAddress !== null && p.abhaAddress !== asked.id.toLowerCase()) &&
  [{ type: "ABHA_ADDRESS", value: asked.id }, ...asked.verifiedIdentifiers].some((i) => holds(p, i, confirmed)) &&
  sameName(p.fullName, asked.name) &&
  p.gender !== null && p.gender === GENDER[asked.gender] &&
  p.dateOfBirth !== null && Math.abs(p.dateOfBirth.getUTCFullYear() - asked.yearOfBirth) <= 2 &&
  (asked.unverifiedIdentifiers.length === 0 || asked.unverifiedIdentifiers.some((i) => holds(p, i, confirmed)));

export async function onDiscover(x: Abdm, h: Live, requestId: string, input: z.infer<typeof discover>) {
  const asked = input.patient, values = (type: string) => asked.verifiedIdentifiers.filter((i) => i.type === type).map((i) => i.value.trim());
  const answer = await withTenant(x.db, h.tenantId, async (tx) => {
    const found = (await tx.patient.findMany({ where: { mergedIntoId: null, OR: [{ phone: { in: values("MOBILE").map(mobile).filter((v) => v !== null) } }, { patientNo: { in: values("MR") } }, { abhaNumber: { in: values("ABHA_NUMBER").map(digits) }, abhaStatus: h.confirmed }, { abhaAddress: { in: [asked.id.toLowerCase(), ...values("ABHA_ADDRESS").map((v) => v.toLowerCase())] }, abhaStatus: h.confirmed }] }, select: candidate, take: 200 })).filter((p) => isSamePerson(p, asked, h.confirmed));
    const one = found.length === 1 ? found[0]! : null; // two people who both fit is a refusal, not a guess
    const contexts = one ? (await syncContexts(tx, h.tenantId, one.id)).filter((c) => c.status !== "LINKED") : [];
    const matchedBy = one ? [...new Set([{ type: "ABHA_ADDRESS", value: asked.id }, ...asked.verifiedIdentifiers].filter((i) => holds(one, i, h.confirmed)).map((i) => i.type))] : [];
    await tx.auditLog.create({ data: { tenantId: h.tenantId, action: "abdm.discovery", entity: "patient", entityId: one?.id ?? null, meta: { requestId, transactionId: input.transactionId, matches: found.length, matchedBy, careContexts: contexts.length } } });
    if (!one) return { error: { code: "ABDM-1010", message: found.length ? "More than one patient fits these details" : "Patient not found" } satisfies Problem };
    // The same search again starts over; a finished one stays as it was.
    await tx.abdmLinkSession.upsert({ where: { tenantId_transactionId: { tenantId: h.tenantId, transactionId: input.transactionId } }, update: {}, create: { tenantId: h.tenantId, patientId: one.id, transactionId: input.transactionId, abhaAddress: asked.id.toLowerCase(), contextRefs: contexts.map((c) => c.careContextRef), expiresAt: new Date(Date.now() + TIMING.linkCodeMinutes * 60_000) } });
    return { patient: grouped(one.id, masked(one.fullName), contexts), matchedBy };
  });
  // The published page names X-HIU-ID here and the reference implementation sends X-HIP-ID. Both carry this facility's own id.
  await back(x, h, "answer to a search", PATH.onDiscover, { transactionId: input.transactionId, ...answer, ...reply(requestId) }, { "X-HIP-ID": h.hipId, "X-HIU-ID": h.hipId });
}

// ── linking from the patient's own app, confirmed with a code sent to the mobile number this hospital has on file ──
export async function onLinkInit(x: Abdm, h: Live, requestId: string, input: z.infer<typeof linkInit>) {
  const code = generateOtp(), linkRef = randomUUID(), expiresAt = new Date(Date.now() + TIMING.linkCodeMinutes * 60_000);
  const wanted = input.patient.flatMap((p) => p.careContexts.map((c) => c.referenceNumber));
  const out = await withTenant(x.db, h.tenantId, async (tx): Promise<Problem | { phone: string }> => {
    const s = await tx.abdmLinkSession.findUnique({ where: { tenantId_transactionId: { tenantId: h.tenantId, transactionId: input.transactionId } }, include: { patient: true } });
    if (!s || s.linkRef || s.expiresAt < new Date() || s.abhaAddress !== input.abhaAddress.toLowerCase() || input.patient.some((p) => p.referenceNumber !== s.patientId)) return { code: "ABDM-1010", message: "Search for the records again" };
    if (!wanted.length || !wanted.every((r) => s.contextRefs.includes(r))) return { code: "ABDM-1010", message: "These records were not offered" };
    if (!s.patient.phone) return { code: "ABDM-1010", message: "The hospital has no mobile number for this patient" };
    if ((await tx.abdmLinkSession.count({ where: { patientId: s.patientId, codeHash: { not: null }, createdAt: { gt: new Date(Date.now() - 3600_000) } } })) >= 5) return { code: "ABDM-1022", message: "Too many codes were sent. Try again in an hour" };
    const won = await tx.abdmLinkSession.updateMany({ where: { id: s.id, linkRef: null }, data: { linkRef, codeHash: hashOtp(linkRef, code, x.secret), contextRefs: [...new Set(wanted)], expiresAt } });
    return won.count ? { phone: s.patient.phone } : { code: "ABDM-1010", message: "Search for the records again" };
  });
  let error = "code" in out ? out : null;
  if ("phone" in out) {
    // A message that is only written to a log reaches nobody, so the patient is told now instead of waiting for it.
    if (!x.messagingLive && x.platform.kind === "NHA") error = { code: "ABDM-1024", message: "The hospital cannot send text messages at the moment" };
    else await x.provider.send({ to: toE164India(out.phone), channel: "SMS", template: "ABHA_LINK_CODE", body: render("ABHA_LINK_CODE", "en", { hospital: h.name, code }), reference: linkRef }).catch(() => { error = { code: "ABDM-1024", message: "The code could not be sent. Try again" }; });
  }
  await back(x, h, "answer to a link request", PATH.onLinkInit, { transactionId: input.transactionId, ...(error ? { error } : { link: { referenceNumber: linkRef, authenticationType: "DIRECT", meta: { communicationMedium: "MOBILE", communicationHint: `code sent to ••••••${(out as { phone: string }).phone.slice(-4)}`, communicationExpiry: expiresAt.toISOString() } } }), ...reply(requestId) });
}

export async function onLinkConfirm(x: Abdm, h: Live, requestId: string, { confirmation }: z.infer<typeof linkConfirm>) {
  const wrong: Problem = { code: "ABDM-1035", message: "Incorrect OTP" };
  // The try is counted before the code is looked at, on its own, so several guesses at once get no more than five answers between them.
  const counted = await withTenant(x.db, h.tenantId, (tx) => tx.abdmLinkSession.updateMany({ where: { linkRef: confirmation.linkRefNumber, usedAt: null, attempts: { lt: 5 }, expiresAt: { gt: new Date() } }, data: { attempts: { increment: 1 } } }));
  const out = counted.count === 0 ? { error: wrong } : await withTenant(x.db, h.tenantId, async (tx) => {
    const s = await tx.abdmLinkSession.findUniqueOrThrow({ where: { tenantId_linkRef: { tenantId: h.tenantId, linkRef: confirmation.linkRefNumber } }, include: { patient: true } });
    if (!safeEqualHex(s.codeHash!, hashOtp(s.linkRef!, confirmation.token.trim(), x.secret))) return { error: wrong };
    if ((await tx.abdmLinkSession.updateMany({ where: { id: s.id, usedAt: null }, data: { usedAt: new Date(), codeHash: null } })).count === 0) return { error: wrong };
    const rows = await tx.abdmCareContext.findMany({ where: { patientId: s.patientId, careContextRef: { in: s.contextRefs } } });
    for (const r of rows) await tx.abdmCareContext.update({ where: { id: r.id }, data: { status: "LINKED", linkedAt: new Date(), linkedVia: "PATIENT", linkedAbhaAddress: s.abhaAddress, linkError: null, toldVersion: r.version } });
    // The person proved the ABHA to ABDM and the mobile number to us, so a record without one takes it. A different one already there is left for the desk.
    if (!s.patient.abhaNumber && !s.patient.abhaAddress) {
      const clash = await tx.patient.count({ where: { abhaAddress: s.abhaAddress, abhaStatus: { not: "UNVERIFIED" } } });
      if (!clash) await confirmAbha(tx, { tenantId: h.tenantId, actorId: null, patientId: s.patientId, abhaNumber: null, abhaAddress: s.abhaAddress, status: h.confirmed, via: "Linked by the patient in their health app", ref: s.transactionId, agreedToShare: false });
    }
    await tx.auditLog.create({ data: { tenantId: h.tenantId, action: "abdm.link", entity: "patient", entityId: s.patientId, meta: { requestId, via: "patient", linked: rows.length } } });
    return { patient: grouped(s.patientId, masked(s.patient.fullName), rows) };
  });
  await back(x, h, "answer to a link confirmation", PATH.onLinkConfirm, { ...out, ...reply(requestId) });
}

// ── consents ──
/** Ends a consent: nothing is sent under it from this moment, and a transfer that is under way stops. */
export async function endConsent(tx: TenantTx, tenantId: string, role: "HIP" | "HIU", consentId: string, status: "REVOKED" | "EXPIRED" | "DENIED") {
  const { count } = await tx.abdmConsentArtifact.updateMany({ where: { role, consentId, status: { in: ["GRANTED", "REQUESTED"] } }, data: { status, endedAt: new Date() } });
  const row = await tx.abdmConsentArtifact.findUnique({ where: { tenantId_role_consentId: { tenantId, role, consentId } } });
  if (!row) {
    // Word of the end came before word of the start. It is kept, so the consent cannot come to life later.
    const now = new Date();
    return tx.abdmConsentArtifact.create({ data: { tenantId, role, consentId, status, purpose: "UNKNOWN", hiTypes: [], dateFrom: now, dateTo: now, expiry: now, endedAt: now } });
  }
  if (count) {
    await tx.abdmTransfer.updateMany({ where: { consentArtifactId: row.id, finishedAt: null, ...(role === "HIP" ? { status: "WAITING" } : {}) }, data: { status: "FAILED", error: "The consent ended", finishedAt: new Date(), pushUrl: null, pushTokenHash: null, peerKey: Prisma.DbNull, ownKeyEnc: null } });
    await tx.auditLog.create({ data: { tenantId, action: "abdm.consent_end", entity: "patient", entityId: row.patientId, meta: { role, consentId, status } } });
  }
  return row;
}

export async function onHipConsent(x: Abdm, h: Live, requestId: string, { notification: n }: z.infer<typeof hipConsent>) {
  let error: Problem | null = null;
  if (n.status === "GRANTED") {
    const parsed = consentDetail.safeParse(n.consentDetail), trust = x.platform.trust(h.sandbox);
    const signed = !!trust && (await isSignedConsent(trust, n.consentDetail, n.signature));
    if (!parsed.success || parsed.data.consentId !== n.consentId) error = { code: "ABDM-1112", message: "The consent artefact is not complete" };
    else if (parsed.data.hip && parsed.data.hip.id !== h.hipId) error = { code: "ABDM-1112", message: "The consent is for another facility" };
    else if (!signed && x.platform.consentSignature === "REQUIRED") error = { code: "ABDM-1112", message: "The signature of the consent artefact could not be confirmed" };
    const d = parsed.data;
    await withTenant(x.db, h.tenantId, async (tx) => {
      const refs = d?.careContexts.map((c) => c.careContextReference) ?? [], address = d?.patient.id.toLowerCase() ?? null;
      const owner = error ? null : await tx.abdmCareContext.findFirst({ where: { careContextRef: { in: refs }, linkedAbhaAddress: address, status: "LINKED" }, select: { patientId: true } });
      if (!error && d) await tx.abdmConsentArtifact.createMany({ skipDuplicates: true, data: [{
        tenantId: h.tenantId, role: "HIP", consentId: d.consentId, patientId: owner?.patientId ?? null, abhaAddress: address, status: "GRANTED", purpose: d.purpose.code, purposeText: d.purpose.text ?? null, hiTypes: d.hiTypes, dateFrom: d.from, dateTo: d.to, expiry: d.eraseAt,
        hipId: d.hip?.id ?? h.hipId, hipName: d.hip?.name ?? null, hiuId: d.hiu?.id ?? null, hiuName: d.hiu?.name ?? null, requesterName: d.requester?.name ?? null, careContexts: refs, artefact: JSON.stringify(n.consentDetail), signature: typeof n.signature === "string" ? n.signature : null, signatureState: signed ? "VALID" : "NOT_CHECKED",
      }] });
      await tx.auditLog.create({ data: { tenantId: h.tenantId, action: error ? "abdm.consent_refused" : "abdm.consent", entity: "patient", entityId: owner?.patientId ?? null, meta: { role: "HIP", consentId: n.consentId, ...(error ? { why: error.message } : { purpose: d!.purpose.code, hiTypes: d!.hiTypes, to: d!.hiu?.name ?? d!.hiu?.id ?? null, until: d!.eraseAt.toISOString(), signature: signed ? "valid" : "not checked" }) } } });
    });
  } else if (n.status !== "REQUESTED") await withTenant(x.db, h.tenantId, (tx) => endConsent(tx, h.tenantId, "HIP", n.consentId, n.status as "REVOKED"));
  await back(x, h, "answer to a consent", PATH.hipOnConsent, { ...(error ? { error } : { acknowledgement: { status: "OK", consentId: n.consentId } }), ...reply(requestId) });
}

// ── being asked for the records ──
export async function onHiRequest(x: Abdm, h: Live, requestId: string, { transactionId, hiRequest: q }: z.infer<typeof hiRequest>) {
  let error: Problem | null = null, transferId: string | null = null;
  try {
    checkedUrl(q.dataPushUrl, x.platform.allowPrivateHosts);
    encryptRecord("", newKey(), { keyValue: q.keyMaterial.dhPublicKey.keyValue, nonce: q.keyMaterial.nonce }); // finds an unusable key now, while the asker can still be told
    if (q.keyMaterial.dhPublicKey.expiry && q.keyMaterial.dhPublicKey.expiry < new Date()) throw new Error("The encryption key has expired");
  } catch (e) { error = { code: "ABDM-1112", message: safeText((e as Error).message) }; }
  if (!error) {
    const out = await withTenant(x.db, h.tenantId, async (tx): Promise<Problem | { id: string } | null> => {
      const c = await tx.abdmConsentArtifact.findUnique({ where: { tenantId_role_consentId: { tenantId: h.tenantId, role: "HIP", consentId: q.consent.id } } });
      if (!c || c.status !== "GRANTED") return { code: "ABDM-1062", message: "There is no consent for this request, or it has ended" };
      if (c.expiry <= new Date()) return { code: "ABDM-1112", message: "The consent has expired" };
      if (q.dateRange.from < c.dateFrom || q.dateRange.to > c.dateTo || q.dateRange.from > q.dateRange.to) return { code: "ABDM-1063", message: "The dates are outside the consent" };
      const made = await tx.abdmTransfer.createMany({ skipDuplicates: true, data: [{ tenantId: h.tenantId, role: "HIP", consentArtifactId: c.id, transactionId, dateFrom: q.dateRange.from, dateTo: q.dateRange.to, pushUrl: q.dataPushUrl, peerKey: { keyValue: q.keyMaterial.dhPublicKey.keyValue, nonce: q.keyMaterial.nonce }, deadline: new Date(Date.now() + TIMING.transferMinutes * 60_000) }] });
      return made.count ? { id: (await tx.abdmTransfer.findUniqueOrThrow({ where: { tenantId_role_transactionId: { tenantId: h.tenantId, role: "HIP", transactionId } } })).id } : null; // asked before: it is already on its way
    });
    if (out && "code" in out) error = out; else transferId = out?.id ?? null;
  }
  await back(x, h, "answer to a request for records", PATH.hipOnRequest, { ...(error ? { error } : { hiRequest: { transactionId, sessionStatus: "ACKNOWLEDGED" } }), ...reply(requestId) });
  if (transferId) { const id = transferId; x.work.run("transfer", () => sendRecords(x, h, id)); }
}

type Sent = { careContextReference: string; hiStatus: "DELIVERED" | "ERRORED"; description: string };
const IST = 5.5 * 3600_000;
/** Whether a record's day, which is an Indian calendar day, touches the period asked for. */
const inRange = (d: Date | null, from: Date, to: Date) => !!d && d.getTime() - IST + 86_400_000 > from.getTime() && d.getTime() - IST <= to.getTime();
/** Sends what the consent covers: linked to that ABHA, named in the consent, of a kind and a date it allows. The consent is looked at again before every record. */
export async function sendRecords(x: Abdm, h: Live, transferId: string) {
  const start = await withTenant(x.db, h.tenantId, async (tx) => {
    const { count } = await tx.abdmTransfer.updateMany({ where: { id: transferId, role: "HIP", status: "WAITING", deadline: { gt: new Date() } }, data: { status: "RUNNING" } });
    if (!count) return null;
    const t = await tx.abdmTransfer.findUniqueOrThrow({ where: { id: transferId }, include: { consent: true } });
    const mine = await tx.abdmCareContext.findMany({ where: { careContextRef: { in: t.consent.careContexts }, linkedAbhaAddress: t.consent.abhaAddress, status: "LINKED", hiType: { in: t.consent.hiTypes } }, orderBy: { recordDate: "asc" } });
    return { t, contexts: mine.filter((c) => inRange(c.recordDate, t.dateFrom, t.dateTo)), known: new Set(mine.map((c) => c.careContextRef)) };
  });
  if (!start) return;
  const { t, contexts, known } = start, peer = t.peerKey as { keyValue: string; nonce: string }, results: Sent[] = [];
  const facility = await facilityOf(x, h.tenantId, h.hipId, h.name);
  for (const ref of t.consent.careContexts) if (!known.has(ref)) results.push({ careContextReference: ref, hiStatus: "ERRORED", description: "This record is not available" });
  let stopped: string | null = null;
  for (const [i, c] of contexts.entries()) {
    let problem: string | null = stopped;
    if (!problem) try {
      const doc = await withTenant(x.db, h.tenantId, async (tx) => {
        const now = new Date(), still = await tx.abdmConsentArtifact.count({ where: { id: t.consentArtifactId, status: "GRANTED", expiry: { gt: now } } });
        if (!still) stopped = "The consent ended"; else if (t.deadline <= now) stopped = "The time for this transfer is over";
        return stopped ? null : documentFor(x, tx, h.tenantId, facility, c, t.consent.abhaAddress!);
      });
      if (!doc) problem = stopped ?? "This record is no longer available";
      else {
        const plain = JSON.stringify(doc), key = newKey();
        const body = { pageNumber: FIRST_PAGE + i, pageCount: contexts.length, transactionId: t.transactionId, entries: [{ content: encryptRecord(plain, key, peer), media: "application/fhir+json", checksum: recordChecksum(plain), careContextReference: c.careContextRef }], keyMaterial: keyMaterial(key, t.deadline) satisfies KeyMaterial };
        for (let n = 0; ; n++) {
          const r = await postJson(t.pushUrl!, body, { authorization: `Bearer ${await accessToken(x, h)}` }, { allowPrivate: x.platform.allowPrivateHosts }).catch((e: Error) => ({ status: 0, why: e.message }));
          if (r.status >= 200 && r.status < 300) break;
          if (n >= 2 || (r.status >= 400 && r.status < 500 && r.status !== 429)) { problem = r.status ? `The receiving system answered ${r.status}` : `The receiving system could not be reached`; break; }
          await new Promise((done) => setTimeout(done, 300 * 2 ** n));
        }
      }
    } catch (e) { problem = "This record could not be prepared"; console.error(`abdm document ${c.careContextType}: ${safeText((e as Error).message)}`); }
    results.push({ careContextReference: c.careContextRef, hiStatus: problem ? "ERRORED" : "DELIVERED", description: problem ?? "Sent" });
  }
  const sent = results.filter((r) => r.hiStatus === "DELIVERED").length;
  const none = !contexts.length ? "No linked record falls inside the consent and the dates asked for" : null;
  await withTenant(x.db, h.tenantId, async (tx) => {
    await tx.abdmTransfer.update({ where: { id: t.id }, data: { status: sent === 0 ? "FAILED" : sent < results.length ? "PARTLY" : "DONE", results, error: none ?? stopped, pagesExpected: contexts.length, finishedAt: new Date(), pushUrl: null, peerKey: Prisma.DbNull } });
    await tx.auditLog.create({ data: { tenantId: h.tenantId, action: "abdm.records_sent", entity: "patient", entityId: t.consent.patientId, meta: { consentId: t.consent.consentId, transactionId: t.transactionId, to: t.consent.hiuName ?? t.consent.hiuId, sent, notSent: results.length - sent } } });
  });
  await call(x, h, { name: "end of a transfer", path: PATH.transferDone, repeatable: true, body: { notification: { consentId: t.consent.consentId, transactionId: t.transactionId, doneAt: new Date().toISOString(), notifier: { type: "HIP", id: h.hipId }, statusNotification: { sessionStatus: sent ? "TRANSFERRED" : "FAILED", hipId: h.hipId, statusResponses: results } } } });
}

// ── scan and share: a person at the counter scans the hospital's QR code and sends their profile ──
export async function onShare(x: Abdm, h: Live, requestId: string, input: z.infer<typeof share>) {
  const p = input.profile.patient, counter = (input.metaData.context ?? input.metaData.counterId ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 20) || null;
  const tokenNo = input.metaData.hipId !== h.hipId ? null : await withTenant(x.db, h.tenantId, async (tx) => {
    const address = p.abhaAddress.toLowerCase(), profileEnc = seal(x.secret, "abdm-profile", JSON.stringify({ ...p, abhaAddress: address }));
    // Someone who scans again while they wait keeps their place and their number.
    const today = await tx.abdmProfileShare.findMany({ where: { status: "WAITING", profileEnc: { not: null }, createdAt: { gte: new Date(`${todayIst()}T00:00:00+05:30`) } }, select: { id: true, tokenNo: true, profileEnc: true } });
    const same = today.find((s) => JSON.parse(unseal(x.secret, "abdm-profile", s.profileEnc!)).abhaAddress === address);
    if (same) { await tx.abdmProfileShare.update({ where: { id: same.id }, data: { counter, profileEnc } }); return same.tokenNo; }
    const n = await nextSeq(tx, h.tenantId, `abdm-share:${todayIst()}`);
    await tx.abdmProfileShare.create({ data: { tenantId: h.tenantId, requestId, tokenNo: n, counter, profileEnc } });
    return n;
  });
  await back(x, h, "answer to a shared profile", PATH.onShare, tokenNo === null ? { error: { code: "ABDM-1035", message: "This QR code belongs to another facility" }, ...reply(requestId) } : { acknowledgement: { status: "SUCCESS", abhaAddress: p.abhaAddress, profile: { context: input.metaData.context ?? "", tokenNumber: String(tokenNo), expiry: SHARE_TOKEN_EXPIRY } }, ...reply(requestId) });
}
