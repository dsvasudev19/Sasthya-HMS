import { withTenant, type AbdmAbhaSession, type TenantTx } from "@hms/db";
import { confirmAbha } from "../abha";
import { seal, unseal } from "../sealed";
import { httpError } from "../util";
import { AbdmError, asHttp, call, hospitalOf, NOT_SET_UP, toAbha, type Abdm, type Answer, type Hospital } from "./client";
import { ABHA_PATH } from "./config";
import { AADHAAR_CONSENT, AADHAAR_CONSENT_SHA256 } from "./consentText";
import { sameName } from "./hip";

/**
 * Creating and checking an ABHA at the desk (milestone 1). The Aadhaar number and every one-time code are encrypted to the ABHA service's key in the same
 * step that receives them, and are not kept, logged, returned or put in an error message. What stays, sealed and for half an hour at most, is what ABDM answered.
 */
export const METHODS = ["AADHAAR", "MOBILE", "ABHA_NUMBER_MOBILE", "ABHA_NUMBER_AADHAAR", "ABHA_ADDRESS_MOBILE", "ABHA_ADDRESS_AADHAAR"] as const;
export type Method = (typeof METHODS)[number];
/** CODE: a one-time code is due. MOBILE_CODE: the mobile number is not the one in Aadhaar and needs a code of its own. CHOOSE: this mobile has several ABHAs. ADDRESS: pick an ABHA address. READY: compare and save. */
type Step = "CODE" | "MOBILE_CODE" | "CHOOSE" | "ADDRESS" | "READY" | "LINKED";
export interface AbhaProfile { number: string | null; address: string | null; name: string; gender: "MALE" | "FEMALE" | "OTHER" | null; birth: { year: number | null; month: number | null; day: number | null }; mobile: string | null; state: string | null; district: string | null; pincode: string | null }
interface State { profile?: AbhaProfile; xToken?: string; tToken?: string; viaAddress?: boolean; accounts?: { number: string; name: string; address: string | null }[]; suggestions?: string[]; isNew?: boolean; mobile?: string }

const TTL_MS = 25 * 60_000; // the access token ABDM gives for a profile lasts 30 minutes
const MAX_CODES = 5;
type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);
const digits = (v: unknown) => str(v)?.replace(/\D/g, "") || null;
const LOGIN: Record<Exclude<Method, "AADHAAR">, { scope: string[]; hint: string; system: "abdm" | "aadhaar"; address: boolean }> = {
  MOBILE: { scope: ["abha-login", "mobile-verify"], hint: "mobile", system: "abdm", address: false },
  ABHA_NUMBER_MOBILE: { scope: ["abha-login", "mobile-verify"], hint: "abha-number", system: "abdm", address: false },
  ABHA_NUMBER_AADHAAR: { scope: ["abha-login", "aadhaar-verify"], hint: "abha-number", system: "aadhaar", address: false },
  ABHA_ADDRESS_MOBILE: { scope: ["abha-address-login", "mobile-verify"], hint: "abha-address", system: "abdm", address: true },
  ABHA_ADDRESS_AADHAAR: { scope: ["abha-address-login", "aadhaar-verify"], hint: "abha-address", system: "aadhaar", address: true },
};

/** Creating or checking an ABHA works as soon as the credentials do; only exchanging records waits for the hospital to go live. */
async function ready(x: Abdm, tenantId: string): Promise<Hospital> { const h = await hospitalOf(x, tenantId); if (!h) throw httpError(409, NOT_SET_UP, { code: "ABDM_OFF" }); return h; }
const abha = (x: Abdm, h: Hospital, name: string, path: string, body?: unknown, headers?: Record<string, string>, o: { binary?: boolean } = {}) => call(x, h, { name, base: "abha", method: body === undefined ? "GET" : "POST", path, body, headers, ...o }).catch(asHttp) as Promise<Answer>;
const read = (x: Abdm, s: AbdmAbhaSession): State => (s.stateEnc ? (JSON.parse(unseal(x.secret, "abdm-session", s.stateEnc)) as State) : {});
const sealed = (x: Abdm, s: State) => seal(x.secret, "abdm-session", JSON.stringify(s));
const txnOf = (body: Json): string => { const t = str(body["txnId"]); if (!t) throw httpError(502, "ABDM gave no transaction number"); return t.slice(0, 200); };
/** ABDM masks the number it wrote to ("mobile ending with ******9127"). Its sentence is shown as it is, without anything longer than four digits. */
const said = (body: Json) => (str(body["message"]) ?? "").replace(/\d{5,}/g, (d) => `••••${d.slice(-4)}`).slice(0, 200) || null;

function profileFrom(raw: Json): AbhaProfile {
  const join = [raw["firstName"], raw["middleName"], raw["lastName"]].map(str).filter(Boolean).join(" "), g = str(raw["gender"])?.toUpperCase()[0];
  // Two forms are published: separate day, month and year, or one date written day first.
  const dob = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(str(raw["dob"]) ?? str(raw["dateOfBirth"]) ?? ""), num = (v: unknown) => { const n = Number(str(v)); return Number.isInteger(n) && n > 0 ? n : null; };
  const addresses = Array.isArray(raw["phrAddress"]) ? raw["phrAddress"].map(str).filter(Boolean) : [];
  return {
    number: digits(raw["ABHANumber"] ?? raw["abhaNumber"]), address: (str(raw["preferredAbhaAddress"]) ?? str(raw["abhaAddress"]) ?? addresses[0] ?? null)?.toLowerCase() ?? null, name: str(raw["name"]) ?? str(raw["fullName"]) ?? join,
    gender: g === "M" ? "MALE" : g === "F" ? "FEMALE" : g ? "OTHER" : null, birth: dob ? { day: Number(dob[1]), month: Number(dob[2]), year: Number(dob[3]) } : { day: num(raw["dayOfBirth"]), month: num(raw["monthOfBirth"]), year: num(raw["yearOfBirth"]) },
    mobile: str(raw["mobile"]), state: str(raw["stateName"]), district: str(raw["districtName"]), pincode: str(raw["pincode"]) ?? str(raw["pinCode"]),
  };
}

const view = (s: AbdmAbhaSession, st: State, message: string | null = null) => ({
  id: s.id, purpose: s.purpose, method: s.method, step: s.step as Step, message, expiresAt: s.expiresAt, triesLeft: Math.max(0, MAX_CODES - s.attempts), isNew: st.isNew ?? null,
  profile: ["READY", "LINKED", "ADDRESS"].includes(s.step) ? (st.profile ?? null) : null, accounts: s.step === "CHOOSE" ? st.accounts ?? [] : [], suggestions: s.step === "ADDRESS" ? st.suggestions ?? [] : [], hasCard: !!st.xToken,
});
export type SessionView = ReturnType<typeof view>;

/** A session belongs to the person who started it. */
async function mine(tx: TenantTx, staffId: string, id: string, steps?: Step[]): Promise<AbdmAbhaSession> {
  const s = await tx.abdmAbhaSession.findUnique({ where: { id } });
  if (!s || s.staffId !== staffId) throw httpError(404, "Not found");
  if (s.finishedAt || s.expiresAt <= new Date()) throw httpError(409, "This took too long, or was already finished. Start again");
  if (steps && !steps.includes(s.step as Step)) throw httpError(409, "That step is already done");
  return s;
}
const save = async (x: Abdm, tenantId: string, id: string, step: Step, st: State, txnId?: string) => withTenant(x.db, tenantId, (tx) => tx.abdmAbhaSession.update({ where: { id }, data: { step, stateEnc: sealed(x, st), attempts: 0, ...(txnId ? { txnId } : {}) } }));

export async function startSession(x: Abdm, who: { tenantId: string; staffId: string }, i: { method: Method; value: string; mobile?: string | undefined; patientId?: string | undefined }): Promise<SessionView> {
  const h = await ready(x, who.tenantId), create = i.method === "AADHAAR";
  if (i.patientId && !(await withTenant(x.db, who.tenantId, (tx) => tx.patient.count({ where: { id: i.patientId, mergedIntoId: null } })))) throw httpError(404, "Patient not found");
  const loginId = await toAbha(x, h, i.value).catch(asHttp) as string;
  const login = create ? null : LOGIN[i.method as Exclude<Method, "AADHAAR">];
  const { body } = login
    ? await abha(x, h, "code to check an ABHA", login.address ? ABHA_PATH.addressOtp : ABHA_PATH.loginOtp, { scope: login.scope, loginHint: login.hint, loginId, otpSystem: login.system })
    : await abha(x, h, "code to create an ABHA", ABHA_PATH.enrolOtp, { txnId: "", scope: ["abha-enrol"], loginHint: "aadhaar", loginId, otpSystem: "aadhaar" });
  const st: State = i.mobile ? { mobile: i.mobile } : {};
  const s = await withTenant(x.db, who.tenantId, async (tx) => {
    const row = await tx.abdmAbhaSession.create({ data: { tenantId: who.tenantId, staffId: who.staffId, patientId: i.patientId ?? null, purpose: create ? "CREATE" : "VERIFY", method: i.method, step: "CODE", txnId: txnOf(body), stateEnc: sealed(x, st), expiresAt: new Date(Date.now() + TTL_MS), ...(create ? { consentCode: AADHAAR_CONSENT.code, consentVersion: AADHAAR_CONSENT.version, consentSha256: AADHAAR_CONSENT_SHA256, consentAt: new Date() } : {}) } });
    await tx.auditLog.create({ data: { tenantId: who.tenantId, actorIdentityId: who.staffId, action: "abha.start", entity: i.patientId ? "patient" : "abdm_abha_session", entityId: i.patientId ?? row.id, meta: { method: i.method, ...(create ? { consent: `${AADHAAR_CONSENT.code} ${AADHAAR_CONSENT.version}` } : {}) } } });
    return row;
  });
  return view(s, st, said(body));
}

const passed = (body: Json, bad = "The code is not right") => { if ((str(body["authResult"]) ?? "").toLowerCase() !== "success") throw httpError(422, str(body["message"]) ?? bad); };
/** Every code tried is counted before it is sent, so nobody can keep guessing from here. */
async function countTry(x: Abdm, tenantId: string, id: string) {
  const { count } = await withTenant(x.db, tenantId, (tx) => tx.abdmAbhaSession.updateMany({ where: { id, attempts: { lt: MAX_CODES } }, data: { attempts: { increment: 1 } } }));
  if (!count) throw httpError(409, "Too many wrong codes. Start again");
}

export async function submitCode(x: Abdm, who: { tenantId: string; staffId: string }, id: string, code: string): Promise<SessionView> {
  const h = await ready(x, who.tenantId), s = await withTenant(x.db, who.tenantId, (tx) => mine(tx, who.staffId, id, ["CODE", "MOBILE_CODE"])), st = read(x, s);
  await countTry(x, who.tenantId, id);
  const otp = { txnId: s.txnId, otpValue: await toAbha(x, h, code).catch(asHttp) as string };

  if (s.step === "MOBILE_CODE") {
    const { body } = await abha(x, h, "mobile number of a new ABHA", ABHA_PATH.enrolMobile, { scope: ["abha-enrol", "mobile-verify"], authData: { authMethods: ["otp"], otp } });
    passed(body);
    return toAddress(x, h, s, { ...st, profile: { ...st.profile!, mobile: st.mobile ?? st.profile!.mobile } }, str(body["txnId"]) ?? s.txnId!);
  }
  if (s.method === "AADHAAR") {
    const { body } = await abha(x, h, "create an ABHA", ABHA_PATH.enrolByAadhaar, { authData: { authMethods: ["otp"], otp: { ...otp, ...(st.mobile ? { mobile: st.mobile } : {}) } }, consent: { code: AADHAAR_CONSENT.code, version: AADHAAR_CONSENT.version } });
    const profile = profileFrom(obj(body["ABHAProfile"])), txnId = str(body["txnId"]) ?? s.txnId!, xToken = str(obj(body["tokens"])["token"]);
    if (!profile.number) throw httpError(502, "ABDM did not return an ABHA number");
    const next: State = { ...st, profile, isNew: body["isNew"] === true, ...(xToken ? { xToken } : {}) };
    // The mobile number the person gave is not the one behind their Aadhaar: ABDM wants a code sent to it as well.
    if (st.mobile && next.isNew && profile.mobile?.slice(-4) !== st.mobile.slice(-4)) {
      const r = await abha(x, h, "code for the mobile number", ABHA_PATH.enrolOtp, { txnId, scope: ["abha-enrol", "mobile-verify"], loginHint: "mobile", loginId: await toAbha(x, h, st.mobile).catch(asHttp), otpSystem: "abdm" });
      return view(await save(x, who.tenantId, id, "MOBILE_CODE", next, str(r.body["txnId"]) ?? txnId), next, said(r.body));
    }
    return toAddress(x, h, s, next, txnId);
  }

  const login = LOGIN[s.method as Exclude<Method, "AADHAAR">];
  const { body } = await abha(x, h, "check an ABHA", login.address ? ABHA_PATH.addressVerify : ABHA_PATH.loginVerify, { scope: login.scope, authData: { authMethods: ["otp"], otp } });
  passed(body);
  const txnId = str(body["txnId"]) ?? s.txnId!;
  if (login.address) {
    const xToken = str(obj(body["tokens"])["token"]);
    if (!xToken) throw httpError(502, "ABDM gave no access to the profile");
    return readyWith(x, h, s, { xToken, viaAddress: true }, txnId);
  }
  const token = str(body["token"]), accounts = (Array.isArray(body["accounts"]) ? body["accounts"] : []).map(obj).map((a) => ({ number: digits(a["ABHANumber"]) ?? "", name: str(a["name"]) ?? "", address: str(a["preferredAbhaAddress"])?.toLowerCase() ?? null })).filter((a) => a.number);
  if (!token) throw httpError(502, "ABDM gave no access to the profile");
  if (s.method !== "MOBILE") return readyWith(x, h, s, { xToken: token }, txnId);
  if (!accounts.length) throw httpError(422, "No ABHA is registered with this mobile number");
  const next: State = { tToken: token, accounts };
  await save(x, who.tenantId, id, "CHOOSE", next, txnId);
  return accounts.length === 1 ? choose(x, who, id, accounts[0]!.number) : view({ ...s, step: "CHOOSE", attempts: 0 }, next);
}

/** The full profile, read from ABDM with the token it gave: this answer, not anything typed here, is what a confirmed ABHA rests on. */
async function readyWith(x: Abdm, h: Hospital, s: AbdmAbhaSession, st: State, txnId: string): Promise<SessionView> {
  const { body } = await abha(x, h, "ABHA profile", st.viaAddress ? ABHA_PATH.addressProfile : ABHA_PATH.account, undefined, { "X-token": `Bearer ${st.xToken}` });
  const profile = profileFrom(body), status = (str(body["status"]) ?? str(body["abhaStatus"]) ?? "ACTIVE").toUpperCase();
  if (!profile.number && !profile.address) throw httpError(502, "ABDM returned an empty profile");
  if (status !== "ACTIVE") throw httpError(422, `This ABHA is not in use (ABDM says ${status.toLowerCase()})`);
  const next = { ...st, profile };
  return view(await save(x, s.tenantId, s.id, "READY", next, txnId), next);
}
export async function choose(x: Abdm, who: { tenantId: string; staffId: string }, id: string, number: string): Promise<SessionView> {
  const h = await ready(x, who.tenantId), s = await withTenant(x.db, who.tenantId, (tx) => mine(tx, who.staffId, id, ["CHOOSE"])), st = read(x, s);
  if (!st.accounts?.some((a) => a.number === number)) throw httpError(400, "Choose one of the ABHA numbers shown");
  const { body } = await abha(x, h, "choose an ABHA", ABHA_PATH.loginUser, { ABHANumber: number.replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, "$1-$2-$3-$4"), txnId: s.txnId }, { "T-token": `Bearer ${st.tToken}` });
  const xToken = str(body["token"]);
  if (!xToken) throw httpError(502, "ABDM gave no access to the profile");
  return readyWith(x, h, s, { xToken }, s.txnId!);
}

async function toAddress(x: Abdm, h: Hospital, s: AbdmAbhaSession, st: State, txnId: string): Promise<SessionView> {
  if (!st.isNew) { const done = { ...st }; return view(await save(x, s.tenantId, s.id, "READY", done, txnId), done); }
  const r = await call(x, h, { name: "suggested ABHA addresses", base: "abha", method: "GET", path: ABHA_PATH.suggestions, headers: { TRANSACTION_ID: txnId } }).catch((e) => { if (e instanceof AbdmError) return null; throw e; }); // the person can still type one
  const list = r?.body["abhaAddressList"], next = { ...st, suggestions: (Array.isArray(list) ? list : []).map(str).filter((v): v is string => !!v).slice(0, 10) };
  return view(await save(x, s.tenantId, s.id, "ADDRESS", next, r ? (str(r.body["txnId"]) ?? txnId) : txnId), next);
}
/** ABDM's published rules for the part before the @: letters, digits and dots, at least four, not starting with a digit and not starting or ending with a dot. */
export const ADDRESS_RULE = /^(?=.{4,60}$)[a-z][a-z0-9.]*[a-z0-9]$/;
export async function pickAddress(x: Abdm, who: { tenantId: string; staffId: string }, id: string, address: string): Promise<SessionView> {
  const h = await ready(x, who.tenantId), s = await withTenant(x.db, who.tenantId, (tx) => mine(tx, who.staffId, id, ["ADDRESS"])), st = read(x, s);
  const { body } = await abha(x, h, "ABHA address", ABHA_PATH.enrolAddress, { txnId: s.txnId, abhaAddress: address, preferred: 1 });
  const full = (str(body["preferredAbhaAddress"]) ?? str(body["abhaAddress"]) ?? `${address}@${h.endpoints.cmId}`).toLowerCase();
  const next = { ...st, profile: { ...st.profile!, address: full.includes("@") ? full : `${full}@${h.endpoints.cmId}` } };
  return view(await save(x, who.tenantId, id, "READY", next, str(body["txnId"]) ?? s.txnId!), next);
}

/** Where ABDM's profile and the hospital's record do not agree. An empty list: the same person as far as anyone can tell. */
export function differences(p: AbhaProfile, r: { fullName: string; gender: string | null; dateOfBirth: Date | null; dobEstimated: boolean; phone: string | null }): string[] {
  const out: string[] = [];
  if (!sameName(p.name, r.fullName)) out.push(`Name: ${p.name} at ABDM, ${r.fullName} here`);
  if (p.gender && r.gender && p.gender !== r.gender) out.push(`Gender: ${p.gender.toLowerCase()} at ABDM, ${r.gender.toLowerCase()} here`);
  if (p.birth.year && r.dateOfBirth) {
    const y = r.dateOfBirth.getUTCFullYear(), whole = p.birth.month && p.birth.day && !r.dobEstimated;
    if (r.dobEstimated ? Math.abs(y - p.birth.year) > 2 : y !== p.birth.year || (whole && (r.dateOfBirth.getUTCMonth() + 1 !== p.birth.month || r.dateOfBirth.getUTCDate() !== p.birth.day)))
      out.push(`Date of birth: ${[p.birth.day, p.birth.month, p.birth.year].filter(Boolean).join("/")} at ABDM, ${r.dobEstimated ? `about ${y}` : `${r.dateOfBirth.getUTCDate()}/${r.dateOfBirth.getUTCMonth() + 1}/${y}`} here`);
  }
  return out;
}
export async function linkToPatient(x: Abdm, who: { tenantId: string; staffId: string }, id: string, i: { patientId: string; agreedToShare: boolean; reason?: string | undefined }) {
  const h = await ready(x, who.tenantId);
  return withTenant(x.db, who.tenantId, async (tx) => {
    const s = await mine(tx, who.staffId, id, ["READY"]), st = read(x, s), p = st.profile!;
    if (s.patientId && s.patientId !== i.patientId) throw httpError(409, "This was started for another patient");
    const r = await tx.patient.findUnique({ where: { id: i.patientId } });
    if (!r) throw httpError(404, "Patient not found");
    const diff = differences(p, r);
    if (diff.length && !i.reason) throw httpError(409, "These details do not match the patient's record", { code: "ABHA_DIFFERS", differences: diff });
    const saved = await confirmAbha(tx, { tenantId: who.tenantId, actorId: who.staffId, patientId: i.patientId, abhaNumber: p.number, abhaAddress: p.address, status: h.confirmed, via: s.purpose === "CREATE" ? "Created with Aadhaar" : `Checked with ${{ MOBILE: "a mobile code", ABHA_NUMBER_MOBILE: "a mobile code", ABHA_ADDRESS_MOBILE: "a mobile code" }[s.method] ?? "an Aadhaar code"}`, ref: s.txnId!, agreedToShare: i.agreedToShare && !!p.address, ...(diff.length ? { note: `Differs in ${diff.map((d) => d.split(":")[0]!.toLowerCase()).join(", ")}: ${i.reason}` } : {}) });
    await tx.abdmAbhaSession.update({ where: { id }, data: { step: "LINKED", patientId: i.patientId } });
    // What the record was missing is filled in; what it has is never overwritten.
    const y = p.birth;
    if (!r.gender && p.gender) await tx.patient.update({ where: { id: r.id }, data: { gender: p.gender } });
    if (!r.dateOfBirth && y.year && y.month && y.day) await tx.patient.update({ where: { id: r.id }, data: { dateOfBirth: new Date(Date.UTC(y.year, y.month - 1, y.day)) } });
    return { patient: saved, live: h.active };
  });
}
export async function abhaCard(x: Abdm, who: { tenantId: string; staffId: string }, id: string): Promise<{ bytes: Buffer; type: string }> {
  const h = await ready(x, who.tenantId), s = await withTenant(x.db, who.tenantId, (tx) => mine(tx, who.staffId, id, ["READY", "LINKED"])), st = read(x, s);
  if (!st.xToken) throw httpError(409, "The card is not available here. The patient can download it from the ABHA app");
  const r = await abha(x, h, "ABHA card", st.viaAddress ? ABHA_PATH.addressCard : ABHA_PATH.card, undefined, { "X-token": `Bearer ${st.xToken}` }, { binary: true });
  const type = r.bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? "image/png" : r.bytes.subarray(0, 3).toString("hex") === "ffd8ff" ? "image/jpeg" : r.bytes.subarray(0, 5).toString("latin1") === "%PDF-" ? "application/pdf" : null;
  if (!type) throw httpError(502, "ABDM returned something that is not a card");
  return { bytes: r.bytes, type };
}
export const endSession = (x: Abdm, who: { tenantId: string; staffId: string }, id: string) => withTenant(x.db, who.tenantId, async (tx) => { const { count } = await tx.abdmAbhaSession.updateMany({ where: { id, staffId: who.staffId, finishedAt: null }, data: { finishedAt: new Date(), stateEnc: null } }); if (!count) throw httpError(404, "Not found"); });
export const sessionView = (x: Abdm, who: { tenantId: string; staffId: string }, id: string) => withTenant(x.db, who.tenantId, async (tx) => { const s = await mine(tx, who.staffId, id); return view(s, read(x, s)); });
