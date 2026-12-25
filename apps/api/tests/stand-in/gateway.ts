import { constants, createHash, createPublicKey, generateKeyPairSync, privateDecrypt, randomUUID, sign, type JsonWebKey } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ABHA_PATH, PATH, type AbdmPlatform } from "../../src/abdm/config";
import { decryptRecord, encryptRecord, keyMaterial, newKey, recordChecksum, type OwnKey } from "../../src/abdm/crypto";

/**
 * STAND-IN for the national gateway, for tests and for trying the screens on a developer's machine. It is written from the published V3 contract
 * (src/abdm/SPEC.md) and is not the National Health Authority's software: passing against it proves our side of the contract as we read it, nothing more.
 * It cannot be chosen by configuration, buildApp refuses it in production, and whatever it confirms is called TEST.
 */
export interface Person { aadhaar?: string; number: string; address: string; name: string; gender: "M" | "F" | "O"; dob: [day: number, month: number, year: number]; mobile: string; status?: string }
export interface Seen { method: string; path: string; headers: Record<string, string>; body: any; at: number }
type Reply = { status?: number; body?: unknown; text?: string; delayMs?: number; headers?: Record<string, string>; bytes?: Buffer; type?: string };
const json = (v: unknown) => JSON.stringify(v);
const b64 = (v: unknown) => Buffer.from(json(v)).toString("base64url");
export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

export class StandIn {
  private server!: Server;
  url = "";
  /** Where the hospital system under test can be reached. Set once it listens. */
  hospitalUrl: string | null = null;
  readonly signing = generateKeyPairSync("rsa", { modulusLength: 2048 });
  readonly abhaKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
  readonly kid = "stand-in-1";
  readonly accounts = new Map<string, { secret: string; facilities: { id: string; types: string[] }[]; bridge: string | null }>();
  readonly people: Person[] = [];
  /** Every code the stand-in "sends" is this one. */
  code = "123456";
  seen: Seen[] = [];
  readonly tokens = new Map<string, { clientId: string; until: number }>();
  private readonly requestIds = new Set<string>();
  /** One-off answers for a path, used up in order, before the normal behaviour. */
  readonly next = new Map<string, Reply[]>();
  /** Leaves callbacks unsent, for tests of a gateway that never answers. */
  silent = false;
  tokenTtl = 1200;
  clockAheadMs = 0;
  consentSignature: "REQUIRED" | "RECORD_ONLY" = "REQUIRED";
  /** Consent requests by the id given to the hospital. */
  readonly requests = new Map<string, { hiu: string; consent: any; status: string; artefacts: string[] }>();
  readonly artefacts = new Map<string, { detail: any; status: string }>();
  /** What a data request under an artefact is answered with: documents by care context, sent one a page. */
  readonly holdings = new Map<string, { ref: string; doc: unknown }[]>();
  readonly transfers: { transactionId: string; consentId: string; url: string; peer: { keyValue: string; nonce: string } }[] = [];
  /** Records a hospital pushed to us as the receiving side. */
  readonly inbox: { transactionId: string; page: any; authorization: string }[] = [];
  inboxStatus: number[] = [];

  async start(port = 0) { this.server = createServer((q, r) => void this.handle(q, r)); await new Promise<void>((ok) => this.server.listen(port, "127.0.0.1", ok)); this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`; return this; }
  async stop() { this.server.closeAllConnections(); await new Promise((ok) => this.server.close(ok)); }

  platform(): AbdmPlatform {
    const self = this;
    const jwk = { ...(createPublicKey(this.signing.publicKey.export({ format: "pem", type: "spki" })).export({ format: "jwk" }) as JsonWebKey), kid: this.kid, use: "sig" };
    return {
      kind: "STAND-IN", endpoints: (sandbox) => ({ gateway: self.url, abha: `${self.url}/abha`, cmId: sandbox ? "sbx" : "abdm", shareQr: `${self.url}/share-profile` }),
      trust: () => ({ issuer: "https://stand-in.test/realm", caller: { claim: "client_id", value: "stand-in-gateway" }, signingKeys: async () => [jwk] }),
      get publicUrl() { return self.hospitalUrl; }, get consentSignature() { return self.consentSignature; }, fetch: (...a) => fetch(...a), allowPrivateHosts: true,
    };
  }

  // ── what the gateway signs ──
  bearer(claims: object = {}, o: { kid?: string } = {}) { const s = Math.floor(Date.now() / 1000), h = b64({ alg: "RS256", typ: "JWT", kid: o.kid ?? this.kid }), p = b64({ iss: "https://stand-in.test/realm", client_id: "stand-in-gateway", iat: s, exp: s + 300, ...claims }); return `Bearer ${h}.${p}.${sign("RSA-SHA256", Buffer.from(`${h}.${p}`), this.signing.privateKey).toString("base64url")}`; }
  signature(detail: unknown) { return sign("RSA-SHA256", Buffer.from(json(detail)), this.signing.privateKey).toString("base64"); }

  /** Sends a callback to the hospital, as the gateway would. */
  async tell(path: string, id: { hip?: string; hiu?: string }, body: unknown, o: { requestId?: string; timestamp?: string; authorization?: string | null } = {}) {
    const requestId = o.requestId ?? randomUUID();
    const r = await fetch(`${this.hospitalUrl}/abdm/api/v3${path}`, { method: "POST", headers: { "content-type": "application/json", "REQUEST-ID": requestId, TIMESTAMP: o.timestamp ?? new Date().toISOString(), ...(id.hip ? { "X-HIP-ID": id.hip } : {}), ...(id.hiu ? { "X-HIU-ID": id.hiu } : {}), ...(o.authorization === null ? {} : { authorization: o.authorization ?? this.bearer() }) }, body: json(body) });
    return { status: r.status, requestId, text: await r.text() };
  }
  last(path: string) { return this.seen.filter((s) => s.path === path).at(-1); }
  count(path: string) { return this.seen.filter((s) => s.path === path).length; }
  /** The answer a hospital gave to one of our messages. */
  answerTo(path: string, requestId: string) { return this.seen.find((s) => s.path === path && s.body?.response?.requestId === requestId)?.body; }

  // ── the patient's side: consents ──
  detail(o: { patient: string; contexts: { patientReference: string; careContextReference: string }[]; hip: string; hiu: string; hiTypes: string[]; from: string; to: string; eraseAt: string; consentId?: string; purpose?: string }) {
    return {
      schemaVersion: "v3", consentId: o.consentId ?? randomUUID(), createdAt: new Date().toISOString(), patient: { id: o.patient }, careContexts: o.contexts, purpose: { text: "Care Management", code: o.purpose ?? "CAREMGT", refUri: "http://terminology.hl7.org/ValueSet/v3-PurposeOfUse" },
      hip: { id: o.hip, name: `Hospital ${o.hip}` }, hiu: { id: o.hiu, name: `Hospital ${o.hiu}` }, consentManager: { id: "sbx" }, requester: { name: "Dr Outside", identifier: { type: "REGNO", value: "TEST-9", system: "https://www.mciindia.org" } }, hiTypes: o.hiTypes,
      permission: { accessMode: "VIEW", dateRange: { from: o.from, to: o.to }, dataEraseAt: o.eraseAt, frequency: { unit: "HOUR", value: 1, repeats: 0 } },
    };
  }
  /** The patient answers a request in their app. Every hospital that holds something gets an artefact of its own. */
  async grant(requestId: string, hospitals: { hip: string; docs: { ref: string; doc: unknown }[] }[], change: (detail: any) => any = (d) => d) {
    const q = this.requests.get(requestId)!, c = q.consent;
    q.status = "GRANTED";
    for (const h of hospitals) {
      const d = change(this.detail({ patient: c.patient.id, contexts: h.docs.map((x) => ({ patientReference: "p1", careContextReference: x.ref })), hip: h.hip, hiu: q.hiu, hiTypes: c.hiTypes, from: c.permission.dateRange.from, to: c.permission.dateRange.to, eraseAt: c.permission.dataEraseAt }));
      this.artefacts.set(d.consentId, { detail: d, status: "GRANTED" }); this.holdings.set(d.consentId, h.docs); q.artefacts.push(d.consentId);
    }
    await this.tell("/hiu/consent/request/notify", { hiu: q.hiu }, { notification: { consentRequestId: requestId, status: "GRANTED", reason: "", consentArtefacts: q.artefacts.map((id) => ({ id })) } });
    return q.artefacts;
  }

  // ── the other hospital: asking the one under test for its records, and sending it ours ──
  async askForRecords(hip: string, consentId: string, o: { from: string; to: string; url?: string; key?: OwnKey; transactionId?: string; change?: (b: any) => void }) {
    const key = o.key ?? newKey(), transactionId = o.transactionId ?? randomUUID();
    const body = { transactionId, hiRequest: { consent: { id: consentId }, dateRange: { from: o.from, to: o.to }, dataPushUrl: o.url ?? `${this.url}/hiu/push`, keyMaterial: keyMaterial(key, new Date(Date.now() + 3600_000)) } };
    o.change?.(body);
    return { key, transactionId, ...(await this.tell("/hip/health-information/request", { hip }, body)) };
  }
  received(transactionId: string, key: OwnKey) { return this.inbox.filter((p) => p.transactionId === transactionId).flatMap((p) => p.page.entries.map((e: any) => { const plain = decryptRecord(e.content, key, { keyValue: p.page.keyMaterial.dhPublicKey.keyValue, nonce: p.page.keyMaterial.nonce }); return { ref: e.careContextReference as string, media: e.media, checksum: e.checksum === recordChecksum(plain), doc: JSON.parse(plain), page: [p.page.pageNumber, p.page.pageCount] }; })); }
  /** One page the way another hospital would send it. */
  page(transactionId: string, peer: { keyValue: string; nonce: string }, e: { ref: string; doc: unknown }, n = 0, of = 1) { const k = newKey(), plain = typeof e.doc === "string" ? e.doc : json(e.doc); return { pageNumber: n, pageCount: of, transactionId, entries: [{ content: encryptRecord(plain, k, peer), media: "application/fhir+json", checksum: recordChecksum(plain), careContextReference: e.ref }], keyMaterial: keyMaterial(k, new Date(Date.now() + 1200_000)) }; }
  push(url: string, page: unknown) { return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: json(page) }); }

  // ── the wire ──
  private async handle(q: IncomingMessage, r: ServerResponse) {
    const chunks: Buffer[] = []; for await (const c of q) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8"), path = (q.url ?? "").split("?")[0]!, headers = q.headers as Record<string, string>;
    const s: Seen = { method: q.method!, path, headers, body: raw ? JSON.parse(raw) : null, at: Date.now() };
    this.seen.push(s);
    const send = async (o: Reply) => { if (o.delayMs) await new Promise((ok) => setTimeout(ok, o.delayMs)); r.writeHead(o.status ?? 200, { "content-type": o.type ?? (o.text !== undefined ? "text/plain" : "application/json"), date: new Date(Date.now() + this.clockAheadMs).toUTCString(), ...o.headers }); r.end(o.bytes ?? o.text ?? json(o.body ?? {})); };
    const planned = this.next.get(path)?.shift();
    if (planned) return send(planned);
    try { await send((await this.answer(s)) ?? { status: 404, body: { error: { code: "ABDM-404", message: "No such address" } } }); } catch (e) { await send({ status: 500, text: `stand-in: ${(e as Error).message}` }); }
  }
  private refuse = (code: string, message: string, status = 400): Reply => ({ status, body: { error: { code, message } } });
  /** Calls back after the answer has gone out, as the real one does. */
  private later(go: () => Promise<unknown>) { if (this.silent) return; this.busy++; setTimeout(() => void go().catch(() => undefined).finally(() => { this.busy--; }), 5); }
  /** Callbacks that are still on their way. */
  busy = 0;

  private async answer(s: Seen): Promise<Reply | null> {
    const { path, body, headers } = s, id = headers["request-id"] ?? "";
    if (path === "/hiu/push") { const st = this.inboxStatus.shift() ?? 202; if (st < 300) this.inbox.push({ transactionId: body.transactionId, page: body, authorization: headers["authorization"] ?? "" }); return { status: st }; }
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || this.requestIds.has(id)) return this.refuse("ABDM-2404", "Invalid Request Id");
    this.requestIds.add(id);
    if (Math.abs(Date.parse(headers["timestamp"] ?? "") - (Date.now() + this.clockAheadMs)) > 60_000) return this.refuse("ABDM-1016", "Invalid Timestamp");
    const abha = path.startsWith("/abha");
    if (!abha && !["sbx", "abdm"].includes(headers["x-cm-id"] ?? "")) return this.refuse("ABDM-2403", "Invalid X-CM-ID");
    if (path === PATH.session) {
      if (this.accounts.get(body.clientId)?.secret !== body.clientSecret || body.grantType !== "client_credentials") return { status: 401, body: { code: "900901", message: "Invalid Credentials", description: "Invalid Credentials. Make sure you have provided the correct security credentials" } };
      const accessToken = `at-${randomUUID()}`; this.tokens.set(accessToken, { clientId: body.clientId, until: Date.now() + this.tokenTtl * 1000 });
      return { status: 202, body: { accessToken, expiresIn: this.tokenTtl, refreshExpiresIn: 1800, refreshToken: "r", tokenType: "bearer" } };
    }
    const token = this.tokens.get((headers["authorization"] ?? "").replace("Bearer ", ""));
    if (!token || token.until < Date.now()) return { status: 401, body: { code: "900901", message: "Invalid Credentials" } };
    const account = this.accounts.get(token.clientId)!;
    if (abha) return this.abha(path.slice(5), s);
    const hip = headers["x-hip-id"], hiu = headers["x-hiu-id"], ok: Reply = { status: 202 }, response = { requestId: id };
    switch (path) {
      case PATH.services: return { body: { bridge: { id: token.clientId, name: "Test bridge", url: account.bridge, active: true, blocklisted: false }, services: account.facilities.map((f) => ({ ...f, name: `Hospital ${f.id}`, active: true })) } };
      case PATH.bridgeUrl: account.bridge = body.url; return ok;
      case PATH.linkToken: {
        const p = this.people.find((x) => x.address === body.abhaAddress);
        const wrong = !p ? "ABDM-1088" : p.gender !== body.gender || p.dob[2] !== body.yearOfBirth || p.name.toLowerCase() !== body.name.toLowerCase() ? "ABDM-1090" : null;
        this.later(() => this.tell("/hip/token/on-generate-token", { hip }, wrong ? { error: { code: wrong, message: "The patient's details do not match" }, response } : { abhaAddress: p!.address, linkToken: `lt-${p!.address}`, response }));
        return ok;
      }
      case PATH.link: {
        const bad = headers["x-link-token"] !== `lt-${body.abhaAddress}` ? { code: "ABDM-1038", message: "Link token does not match" } : body.patient.some((g: any) => g.count !== g.careContexts.length) ? { code: "ABDM-1037", message: "Count does not match" } : null;
        this.later(() => this.tell("/link/on_carecontext", { hip }, bad ? { abhaAddress: body.abhaAddress, status: "Failed to link care context", error: bad, response } : { abhaAddress: body.abhaAddress, status: "Successfully Linked care context", response }));
        return ok;
      }
      case PATH.contextChanged: this.later(() => this.tell("/links/context/on-notify", { hip }, { acknowledgement: { status: "SUCCESS" }, response })); return ok;
      case PATH.consentInit: {
        const rid = randomUUID(); this.requests.set(rid, { hiu: hiu!, consent: body.consent, status: "REQUESTED", artefacts: [] });
        this.later(() => this.tell("/hiu/consent/request/on-init", { hiu }, { consentRequest: { id: rid }, response })); return ok;
      }
      case PATH.consentStatus: { const q = this.requests.get(body.consentRequestId)!; this.later(() => this.tell("/hiu/consent/request/on-status", { hiu }, { consentRequest: { id: body.consentRequestId, status: q.status, consentArtefacts: q.artefacts.map((a) => ({ id: a })) }, response })); return ok; }
      case PATH.consentFetch: { const a = this.artefacts.get(body.consentId)!; this.later(() => this.tell("/hiu/consent/on-fetch", { hiu }, { consent: { status: a.status, consentDetail: a.detail, signature: this.signature(a.detail) }, response })); return ok; }
      case PATH.dataRequest: {
        const t = { transactionId: randomUUID(), consentId: body.hiRequest.consent.id, url: body.hiRequest.dataPushUrl, peer: { keyValue: body.hiRequest.keyMaterial.dhPublicKey.keyValue, nonce: body.hiRequest.keyMaterial.nonce } };
        this.transfers.push(t);
        this.later(async () => { await this.tell("/hiu/health-information/on-request", { hiu }, { hiRequest: { transactionId: t.transactionId, sessionStatus: "REQUESTED" }, response }); const docs = this.holdings.get(t.consentId) ?? []; for (const [i, d] of docs.entries()) await this.push(t.url, this.page(t.transactionId, t.peer, d, i, docs.length)); });
        return ok;
      }
      case PATH.onDiscover: case PATH.onLinkInit: case PATH.onLinkConfirm: case PATH.onShare: case PATH.hipOnConsent: case PATH.hipOnRequest: case PATH.transferDone: case PATH.hiuOnConsent: return ok;
      default: return null;
    }
  }

  // ── the ABHA service ──
  private readonly txns = new Map<string, { person: Person; kind: string; all?: Person[] }>();
  private open = (v: string) => privateDecrypt({ key: this.abhaKey.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" }, Buffer.from(v, "base64")).toString();
  private dashed = (n: string) => n.replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, "$1-$2-$3-$4");
  private abha(path: string, s: Seen): Reply | null {
    const { body, headers } = s, scope: string[] = body?.scope ?? [];
    const begin = (person: Person | undefined, kind: string, all?: Person[]): Reply => { if (!person) return this.refuse("ABDM-1114", "User not found."); const txnId = randomUUID(); this.txns.set(txnId, { person, kind, all }); return { body: { txnId, message: `OTP sent to mobile number ending with ******${person.mobile.slice(-4)}` } }; };
    const check = () => { const o = body.authData.otp, t = this.txns.get(o.txnId); return t && this.open(o.otpValue) === this.code ? t : null; };
    const who = (h: string) => this.people.find((p) => `Bearer x-${p.number}` === headers[h]);
    switch (path) {
      case ABHA_PATH.certificate: return { body: { publicKey: (this.abhaKey.publicKey.export({ format: "der", type: "spki" }) as Buffer).toString("base64"), encryptionAlgorithm: "RSA/ECB/OAEPWithSHA-1AndMGF1Padding" } };
      case ABHA_PATH.enrolOtp: {
        const v = this.open(body.loginId);
        if (scope.includes("mobile-verify")) { const t = this.txns.get(body.txnId)!; return begin({ ...t.person, mobile: v }, "enrol-mobile"); }
        return begin(this.people.find((p) => p.aadhaar === v), "enrol");
      }
      case ABHA_PATH.enrolByAadhaar: {
        const t = check(); if (!t) return this.refuse("ABDM-1204", "UIDAI Error code : 400 : Invalid Aadhaar OTP value."); if (body.consent?.code !== "abha-enrollment" || body.consent?.version !== "1.4") return this.refuse("ABDM-1207", "Consent is missing");
        const p = t.person, [first, ...rest] = p.name.split(" ");
        return { body: { message: "Account created successfully", txnId: body.authData.otp.txnId, tokens: { token: `x-${p.number}`, expiresIn: 1800 }, isNew: true, ABHAProfile: { preferredAddress: p.address, firstName: first, middleName: "", lastName: rest.join(" "), dob: p.dob.map((n) => String(n).padStart(2, "0")).join("-"), gender: p.gender, mobile: p.mobile, phrAddress: [`${p.number}@sbx`], ABHANumber: this.dashed(p.number), abhaStatus: "ACTIVE" } } };
      }
      case ABHA_PATH.enrolMobile: { const t = check(); return { body: t ? { txnId: body.authData.otp.txnId, authResult: "success", message: "Mobile number is now successfully linked to your Account", accounts: [] } : { authResult: "failed", message: "Entered OTP is incorrect. Kindly re-enter valid OTP." } }; }
      case ABHA_PATH.suggestions: return { body: { txnId: headers["transaction_id"], abhaAddressList: ["test.person1", "test.person2"] } };
      case ABHA_PATH.enrolAddress: { if (body.abhaAddress === "taken.name") return this.refuse("ABDM-1100", "ABHA address already exists"); const t = this.txns.get(body.txnId)!, real = this.people.find((p) => p.number === t.person.number)!; real.address = `${body.abhaAddress}@sbx`; return { body: { txnId: body.txnId, healthIdNumber: this.dashed(real.number), preferredAbhaAddress: real.address } }; }
      case ABHA_PATH.loginOtp: { const v = this.open(body.loginId), all = this.people.filter((p) => (body.loginHint === "mobile" ? p.mobile === v : body.loginHint === "abha-number" ? p.number === v.replace(/\D/g, "") : p.aadhaar === v)); return begin(all[0], body.loginHint, all); }
      case ABHA_PATH.loginVerify: { const t = check(); if (!t) return { body: { txnId: body.authData.otp.txnId, authResult: "failed", message: "Please enter a valid OTP.", accounts: [] } }; return { body: { txnId: body.authData.otp.txnId, authResult: "success", message: "OTP verified successfully", token: t.kind === "mobile" ? "t-token" : `x-${t.person.number}`, expiresIn: 300, accounts: (t.all ?? [t.person]).map((p) => ({ ABHANumber: this.dashed(p.number), preferredAbhaAddress: p.address, name: p.name, status: p.status ?? "ACTIVE" })) } }; }
      case ABHA_PATH.loginUser: return headers["t-token"] === "Bearer t-token" ? { body: { token: `x-${String(body.ABHANumber).replace(/\D/g, "")}`, expiresIn: 1800 } } : this.refuse("ABDM-1094", "T-token expired", 401);
      case ABHA_PATH.addressOtp: return begin(this.people.find((p) => p.address === this.open(body.loginId)), "address");
      case ABHA_PATH.addressVerify: { const t = check(); return t ? { body: { message: "OTP verified successfully", authResult: "success", users: [{ abhaAddress: t.person.address, fullName: t.person.name, abhaNumber: this.dashed(t.person.number), status: "ACTIVE", kycStatus: "VERIFIED" }], tokens: { token: `x-${t.person.number}`, expiresIn: 1800 } } } : { body: { authResult: "failed", message: "Invalid OTP" } }; }
      case ABHA_PATH.account: { const p = who("x-token"); return p ? { body: { ABHANumber: this.dashed(p.number), preferredAbhaAddress: p.address, mobile: p.mobile, name: p.name, yearOfBirth: String(p.dob[2]), dayOfBirth: String(p.dob[0]), monthOfBirth: String(p.dob[1]), gender: p.gender, status: p.status ?? "ACTIVE", kycVerified: true, stateName: "MAHARASHTRA", districtName: "PUNE" } } : this.refuse("ABDM-1094", "X-token expired", 401); }
      case ABHA_PATH.addressProfile: { const p = who("x-token"); return p ? { body: { abhaAddress: p.address, fullName: p.name, abhaNumber: this.dashed(p.number), dateOfBirth: p.dob.join("-"), gender: p.gender, mobile: p.mobile, status: "ACTIVE" } } : this.refuse("ABDM-1094", "X-token expired", 401); }
      case ABHA_PATH.card: case ABHA_PATH.addressCard: return who("x-token") ? { bytes: PNG, type: "image/png" } : this.refuse("ABDM-1094", "X-token expired", 401);
      default: return null;
    }
  }
}
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
