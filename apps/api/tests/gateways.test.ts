import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { after, before, describe, it } from "node:test";
import { createProvider, deliverDue, deliverPush, checkReceipts, ExpoPush, GupshupProvider, ProviderError, readDltTemplates, SmtpProvider, TEMPLATES, dltText } from "@hms/notifications";
import { buildApp } from "../src/app";
import { addStaff, admin, appDb, APP_SECRET, auth, cleanupIdentities, cleanupTenant, makeTenant, newPhone, noKnownAllergies, patientToken, provider as consoleProvider, staffToken, testStore, type Fixture } from "./helpers";
import { freePort } from "./servers";
import { CHANNELS, place } from "../../../packages/mobile-core/src/notice";

type App = Awaited<ReturnType<typeof buildApp>>;
let app: App, T: Fixture, desk: string, owner: string; const phones: string[] = [];
const REPORTS = "reports-key-0123456789abcdef", HOOK = "hook-token-0123456789";
const listen = (s: http.Server | net.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as net.AddressInfo).port)));
const inTenant = <R>(fn: (tx: Parameters<Parameters<typeof admin.$transaction>[0]>[0]) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });

/** Behaves as Gupshup's documentation says: a form in, "success | phone | id" or "error | code | words" out. */
const asked: URLSearchParams[] = []; let answer: (f: URLSearchParams) => string | { status: number } | null = () => "";
const gateway = http.createServer((req, res) => { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => { const f = new URLSearchParams(b); asked.push(f); assert.equal(req.url, "/GatewayAPI/rest", "nothing in the address"); const a = answer(f); if (a === null) return; if (typeof a === "object") { res.writeHead(a.status); res.end(); } else res.end(a); }); });
let sms: GupshupProvider;
const APPROVED = { APPOINTMENT_CONFIRMED: { en: { id: "1107160000000000001" }, hi: { id: "1107160000000000002" } }, OTP: { en: { id: "1107160000000000003" } }, REPORT_READY: { en: { id: "1107160000000000004", text: "{hospital}: Dear {name}, report {orderNo} is ready at the counter." } } };

before(async () => {
  T = await makeTenant("gate");
  const port = await listen(gateway);
  sms = new GupshupProvider({ userId: "2000123456", password: "pw", sender: "SWASTH", entityId: "1101160000000000009", templates: readDltTemplates(JSON.stringify(APPROVED)), url: `http://127.0.0.1:${port}/GatewayAPI/rest`, timeoutMs: 400 });
  app = await buildApp(appDb, { jwtSecret: APP_SECRET, provider: consoleProvider, store: testStore, rateLimit: false, systemLog: false, logger: false, devCodes: true, reportTokens: { gupshup: REPORTS, webhook: HOOK } });
  desk = await staffToken(app, T.receptionist.phone); owner = await staffToken(app, (await addStaff(T, "OWNER", "Owner")).phone);
});
after(async () => { gateway.closeAllConnections(); gateway.close(); await cleanupTenant(T); await cleanupIdentities(phones); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

const refused = async (p: Promise<unknown>) => { try { await p; } catch (e) { assert.ok(e instanceof ProviderError, String(e)); return { kind: e.kind, retryable: e.retryable, message: e.message }; } return assert.fail("it should have been refused"); };
const out = (o: object = {}) => ({ to: "+919876512340", channel: "SMS" as const, template: "OTP", body: "ignored", vars: { code: "123456" }, language: "en", reference: randomUUID(), ...o });

describe("Gupshup SMS", () => {
  it("sends the approved text word for word, with the registered business, header and template", async () => {
    answer = (f) => `success | ${f.get("send_to")} | 4231-${f.get("msg_id")}`;
    const m = out(); const r = await sms.send(m);
    const f = asked.at(-1)!;
    assert.equal(f.get("msg"), "Your Swasthya code is 123456. It is valid for 5 minutes. Do not share it with anyone."); assert.equal(f.get("send_to"), "919876512340");
    assert.deepEqual([f.get("principalEntityId"), f.get("dltTemplateId"), f.get("mask"), f.get("msg_type"), f.get("method"), f.get("v"), f.get("auth_scheme")], ["1101160000000000009", "1107160000000000003", "SWASTH", "Text", "sendMessage", "1.1", "Plain"]);
    assert.equal(r.providerRef, `4231-${m.reference.replace(/-/g, "")}`);
    await sms.send(out({ template: "APPOINTMENT_CONFIRMED", language: "hi", vars: { hospital: "Sunrise", name: "रवि", date: "x", time: "y", token: 4 } }));
    assert.equal(asked.at(-1)!.get("msg_type"), "Unicode_text"); assert.match(asked.at(-1)!.get("msg")!, /^Sunrise: नमस्ते रवि/);
    await sms.send(out({ template: "REPORT_READY", vars: { hospital: "A hospital with a name that is far longer than operators allow", name: "Ria\nKumar", orderNo: "L-1" } }));
    assert.equal(asked.at(-1)!.get("msg"), "A hospital with a name that is far longe: Dear Ria Kumar, report L-1 is ready at the counter.", "the hospital's own approved words, one line, blanks cut to forty characters");
  });

  it("refuses what has no approved template before it leaves, and sorts the gateway's refusals", async () => {
    const n = asked.length;
    assert.match((await refused(sms.send(out({ template: "MANUAL" })))).message, /written by hand/); assert.match((await refused(sms.send(out({ template: "OTP", language: "hi" })))).message, /no approved SMS template for OTP \(hi\)/); assert.equal(asked.length, n);
    const kinds: Record<string, string> = {};
    for (const [a, say] of [["error | 102 | Authentication failed", "wrong password"], ["error | 123 | no balance", "balance"], ["error | 105 | The phone number is invalid", "number"], ["error | 125 | maintenance", "maintenance"], ["<html>", "nonsense"]] as const) { answer = () => a; kinds[say] = (await refused(sms.send(out()))).kind; }
    answer = () => ({ status: 503 }); kinds["503"] = (await refused(sms.send(out()))).kind; answer = () => null; kinds["silence"] = (await refused(sms.send(out()))).kind;
    assert.deepEqual(kinds, { "wrong password": "account", balance: "account", number: "message", maintenance: "temporary", nonsense: "uncertain", 503: "temporary", silence: "uncertain" });
    assert.equal((await refused(new GupshupProvider({ userId: "1", password: "x", sender: "SWASTH", entityId: "1", templates: APPROVED, url: `http://127.0.0.1:${await freePort()}/x` }).send(out()))).kind, "temporary", "nobody there: it certainly did not go");
  });

  it("checks the template file at the start, and prints texts ready for the DLT portal", () => {
    assert.throws(() => readDltTemplates('{"OTP":{"en":{"id":"12"}},"NOPE":{},"INVITE":{"fr":{"id":""},"en":{"id":"1107160000000000001","text":"{hospital} {link} {phone}"}}}'), /OTP \(en\): the template number(.|\n)*NOPE is not one(.|\n)*fr is not a language(.|\n)*\{phone\} is not one/);
    assert.equal(dltText(TEMPLATES.OTP.en), "Your Swasthya code is {#numeric#}. It is valid for 5 minutes. Do not share it with anyone."); assert.match(dltText(TEMPLATES.INVITE.en), /\{#alphanumeric#\} has invited(.*)Open \{#url#\}/);
    assert.throws(() => createProvider({ MESSAGING_PROVIDER: "gupshup" }), /GUPSHUP_USER_ID/); assert.throws(() => createProvider({ NODE_ENV: "production" }), /required in production/);
  });

  it("delivery reports find their message, only with the key, and never undo a delivery", async () => {
    answer = (f) => `success | ${f.get("send_to")} | 77-${f.get("msg_id")!.slice(-12)}`;
    const send = async (n: number) => { await inTenant((tx) => tx.message.createMany({ data: Array.from({ length: n }, () => ({ tenantId: T.tenantId, toPhone: newPhone(), template: "OTP", body: "x", vars: { code: "1" }, dedupeKey: randomUUID() })) })); await deliverDue(appDb, sms, new Date(), 40, [T.tenantId]); };
    const all = () => inTenant((tx) => tx.message.findMany({ where: { provider: "gupshup" }, orderBy: { createdAt: "asc" } }));
    await send(3); const [a, b, c] = await all(); assert.deepEqual([a!.status, b!.status], ["SENT", "SENT"]);
    const get = (q: Record<string, string>, key = REPORTS) => app.inject({ method: "GET", url: "/webhooks/messages/gupshup", query: { key, ...q } });
    assert.equal((await get({ externalId: a!.providerRef!, status: "SUCCESS" }, "wrong")).statusCode, 401);
    assert.deepEqual((await get({ externalId: a!.providerRef!, status: "SUCCESS", deliveredTS: String(Date.now()), cause: "SUCCESS", phoneNo: "91" })).json(), { applied: 1 });
    assert.deepEqual((await get({ externalId: a!.providerRef!, status: "FAILURE", cause: "ABSENT_SUBSCRIBER" })).json(), { applied: 0 }, "a later 'failed' does not take it back");
    const batch = await app.inject({ method: "POST", url: "/webhooks/messages/gupshup", query: { key: REPORTS }, payload: [{ externalId: b!.providerRef, eventType: "FAILED", eventTs: Date.now(), cause: "ABSENT_SUBSCRIBER" }, { extra: c!.id.replace(/-/g, ""), eventType: "DELIVERED" }, { externalId: "somebody-elses", eventType: "DELIVERED" }, { eventType: "??" }] });
    assert.deepEqual(batch.json(), { applied: 2 });
    const after3 = await all(); assert.deepEqual(after3.map((m) => m.status), ["DELIVERED", "FAILED", "DELIVERED"]); assert.ok(after3[0]!.deliveredAt); assert.equal(after3[1]!.error, "Not delivered: the phone was off or out of reach");
    const list = (await app.inject({ method: "GET", url: "/messages?status=DELIVERED", headers: auth(desk) })).json() as { id: string; vars?: unknown }[]; assert.equal(list.length, 2); assert.equal(list[0]!.vars, undefined);
    assert.equal((await app.inject({ method: "GET", url: "/messages/usage", headers: auth(desk) })).json().delivered, 2);
    // A gateway of your own signs its reports.
    await inTenant((tx) => tx.message.update({ where: { id: b!.id }, data: { status: "SENT" } })); await admin.messageRef.create({ data: { provider: "webhook", providerRef: b!.id.replace(/-/g, ""), tenantId: T.tenantId, messageId: b!.id } });
    const raw = JSON.stringify({ reports: [{ reference: b!.id, status: "DELIVERED" }] }); const post = (sig: string) => app.inject({ method: "POST", url: "/webhooks/messages/webhook", headers: { "content-type": "application/json", "x-signature": sig }, payload: raw });
    assert.equal((await post("0".repeat(64))).statusCode, 401); assert.deepEqual((await post(createHmac("sha256", HOOK).update(raw).digest("hex"))).json(), { applied: 1 });
  });

  it("staff cannot write a message by hand when only approved texts can go, and quiet hours can be changed", async () => {
    const strict = await buildApp(appDb, { jwtSecret: APP_SECRET, provider: { ...sms, name: "gupshup", freeText: false, send: (m) => sms.send(m) }, store: testStore, rateLimit: false, systemLog: false, logger: false });
    const phone = newPhone(), p = (await app.inject({ method: "POST", url: "/patients", headers: auth(desk), payload: { fullName: "By Hand", phone } })).json() as { id: string };
    const r = await strict.inject({ method: "POST", url: "/messages", headers: auth(desk), payload: { patientId: p.id, text: "Please call us" } });
    assert.equal(r.statusCode, 409); assert.equal(r.json().code, "APPROVED_TEXT_ONLY"); await strict.close();
    const old = { appointmentConfirmed: true, appointmentReminder: true, followUpReminder: true, cardExpiry: true, reportReady: true };
    const put = (b: object) => app.inject({ method: "PUT", url: "/settings/messaging", headers: auth(owner), payload: { ...old, ...b } });
    assert.equal((await put({ quietFrom: "25:00" })).statusCode, 400); assert.equal((await put({ quietFrom: "22:00", quietTo: "07:30" })).json().quietFrom, "22:00");
    assert.equal((await put({})).json().quietFrom, "22:00", "an older screen that does not know the hours leaves them alone");
  });
});

describe("email", () => {
  it("goes over SMTP as plain text, and the server's refusals are told apart", async () => {
    let mode = "ok"; const mails: string[] = [];
    const server = net.createServer((s) => {
      let data = false, buf = ""; s.write("220 stand-in ESMTP\r\n"); s.on("error", () => undefined);
      s.on("data", (d) => { buf += d; for (let i = buf.indexOf("\r\n"); i >= 0; i = buf.indexOf("\r\n")) { const l = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) { if (l === ".") { data = false; s.write("250 queued\r\n"); } else mails[mails.length - 1] += `${l}\n`; continue; }
        const c = l.toUpperCase(); if (c.startsWith("EHLO")) s.write("250-stand-in\r\n250 AUTH PLAIN\r\n"); else if (c.startsWith("AUTH")) s.write(mode === "auth" ? "535 no\r\n" : "235 ok\r\n"); else if (c.startsWith("RCPT")) s.write(mode === "nobody" ? "550 no such user\r\n" : mode === "later" ? "451 later\r\n" : "250 ok\r\n"); else if (c === "DATA") { data = true; mails.push(""); s.write("354 go\r\n"); } else if (c === "QUIT") s.end("221 bye\r\n"); else s.write("250 ok\r\n"); } });
    });
    const port = await listen(server), url = `smtp://user:p%40ss@127.0.0.1:${port}`;
    const mail = { to: "asha@example.org", channel: "EMAIL" as const, subject: "Your code\r\nBcc: x@example.org", template: "RESET_CODE", body: "123456 is your code", reference: randomUUID() };
    const send = async (m: string) => { mode = m; const p = new SmtpProvider(url, "Swasthya <no-reply@hospital.example>", { timeoutMs: 1_000 }); try { return await p.send(mail); } finally { await p.close(); } };
    const r = await send("ok"); assert.equal(r.providerRef, `<${mail.reference}@hospital.example>`);
    assert.match(mails[0]!, /To: asha@example\.org/); assert.match(mails[0]!, /Subject: Your code Bcc: x@example\.org/); assert.match(mails[0]!, /text\/plain/); assert.match(mails[0]!, /123456 is your code/); assert.doesNotMatch(mails[0]!, /^Bcc:/m);
    assert.equal((await refused(send("nobody"))).kind, "message"); assert.equal((await refused(send("later"))).kind, "temporary"); assert.equal((await refused(send("auth"))).kind, "account");
    server.close(); assert.equal((await refused(new SmtpProvider("smtp://127.0.0.1:9", "a@b.example").send(mail))).kind, "temporary");
  });
});

describe("notifications on phones", () => {
  const sent: { to: string; title: string; body: string; data?: unknown; priority: string }[][] = []; let tickets: (m: { to: string }) => object = () => ({ status: "ok", id: randomUUID() }), receipts: (id: string) => object | null = () => ({ status: "ok" });
  const expo = http.createServer((req, res) => { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => { const j = JSON.parse(b); res.setHeader("content-type", "application/json"); if (req.url === "/--/api/v2/push/send") { sent.push(j); res.end(JSON.stringify({ data: j.map(tickets) })); } else res.end(JSON.stringify({ data: Object.fromEntries(j.ids.map((id: string) => [id, receipts(id)]).filter(([, r]: [string, unknown]) => r)) })); }); });
  let push: ExpoPush, doctor: string;
  before(async () => { push = new ExpoPush({ url: `http://127.0.0.1:${await listen(expo)}` }); doctor = await staffToken(app, T.doctor.phone); });
  after(() => { expo.closeAllConnections(); expo.close(); });
  const tok = () => `ExponentPushToken[${randomUUID().slice(0, 22)}]`;
  const register = (t: string, token: string, o: object = {}) => app.inject({ method: "POST", url: "/push-tokens", headers: auth(t), payload: { token, app: "staff", deviceId: `dev-${token.slice(18, 26)}`, ...o } });
  const rows = () => inTenant((tx) => tx.pushMessage.findMany({ orderBy: { createdAt: "asc" } }));
  const critical = async () => { // a very high potassium on an order the doctor made
    const p = await noKnownAllergies(T, (await app.inject({ method: "POST", url: "/patients", headers: auth(desk), payload: { fullName: "Kali Umesh", phone: newPhone() } })).json() as { id: string });
    const labTech = await staffToken(app, (await addStaff(T, "LAB_TECH", "Tech")).phone);
    const a = (await app.inject({ method: "POST", url: "/appointments", headers: auth(desk), payload: { patientId: p.id, doctorId: T.doctor.id, scheduledAt: new Date(Date.now() + 60_000).toISOString() } })).json() as { id: string };
    await app.inject({ method: "PATCH", url: `/appointments/${a.id}`, headers: auth(desk), payload: { status: "CHECKED_IN" } });
    await app.inject({ method: "PUT", url: `/appointments/${a.id}/consultation`, headers: auth(doctor), payload: { diagnosis: "Weak" } });
    const tests = (await app.inject({ method: "GET", url: "/lab/tests", headers: auth(labTech) })).json() as { id: string; critHigh: number | null; critLow: number | null; code: string }[]; const test = tests.find((t) => t.critHigh !== null)!;
    const order = (await app.inject({ method: "POST", url: `/appointments/${a.id}/lab-orders`, headers: auth(doctor), payload: { testIds: [test.id] } })).json() as { id: string; items: { id: string }[] };
    assert.ok(order.id, JSON.stringify(order));
    await app.inject({ method: "POST", url: `/lab/orders/${order.id}/collect`, headers: auth(labTech), payload: {} });
    const item = (await inTenant((tx) => tx.labOrderItem.findFirstOrThrow({ where: { orderId: order.id } }))).id;
    const r = await app.inject({ method: "PUT", url: `/lab/orders/${order.id}/results`, headers: auth(labTech), payload: { results: [{ itemId: item, resultValue: Number(test.critHigh) + 1 }] } }); assert.equal(r.statusCode, 200, r.body);
  };

  it("a critical result rings the doctor's phone, and says nothing about the patient", async () => {
    const t = tok(); assert.equal((await register(doctor, t)).statusCode, 201);
    await critical();
    let list = await rows(); assert.equal(list.length, 1); assert.equal(list[0]!.kind, "LAB_CRITICAL"); assert.equal(list[0]!.token, t); assert.ok(list[0]!.urgent);
    assert.deepEqual(await deliverPush(appDb, push, T.tenantId), { sent: 1, failed: 0, retried: 0, more: false });
    const m = sent.at(-1)![0]!; assert.equal(m.priority, "high"); assert.equal(m.to, t); assert.equal((m as { channelId?: string }).channelId, CHANNELS.urgent, "a kind the app sets up on Android"); assert.equal(place(m.data), "lab-alerts", "what a tap opens"); assert.doesNotMatch(JSON.stringify(m), /Kali|Umesh|otassium|\d\.\d/);
    assert.equal((await checkReceipts(appDb, push, T.tenantId)).checked, 0, "not asked before a quarter of an hour"); await checkReceipts(appDb, push, T.tenantId, new Date(Date.now() + 16 * 60_000));
    list = await rows(); assert.equal(list[0]!.status, "DELIVERED");
  });

  it("nothing goes to a phone that was signed out, and a phone without the app is forgotten", async () => {
    await inTenant((tx) => tx.pushMessage.deleteMany());
    const leaving = await staffToken(app, T.doctor.phone), t = tok(); await register(leaving, t);
    await critical(); const n = sent.length; assert.equal((await rows()).length, 2, "one for each phone");
    await app.inject({ method: "POST", url: "/auth/logout", headers: { ...auth(leaving), "x-requested-with": "hms" }, payload: {} });
    await admin.session.updateMany({ where: { pushTokens: { some: { token: t } }, endedAt: null }, data: { endedAt: new Date(), endedReason: "signed_out" } });
    tickets = () => ({ status: "error", message: "not registered", details: { error: "DeviceNotRegistered" } });
    await deliverPush(appDb, push, T.tenantId); assert.equal(sent.length, n + 1); assert.equal(sent.at(-1)!.length, 1);
    assert.deepEqual((await rows()).map((r) => r.error).sort(), ["Signed out on that phone", "The app is no longer on that phone"]);
    assert.equal(await admin.pushToken.count({ where: { identityId: T.doctor.id, token: { not: t } } }), 0); tickets = () => ({ status: "ok", id: randomUUID() });
  });

  it("tries again when Expo is away, and rings once for each phone", async () => {
    await inTenant((tx) => tx.pushMessage.deleteMany()); await register(doctor, tok()); await critical();
    await assert.rejects(deliverPush(appDb, new ExpoPush({ url: `http://127.0.0.1:${await freePort()}` }), T.tenantId), /unreachable/);
    let [m] = await rows(); assert.equal(m!.status, "QUEUED"); assert.equal(m!.attempts, 1);
    await deliverPush(appDb, push, T.tenantId, new Date(Date.now() + 20_000)); [m] = await rows(); assert.equal(m!.status, "SENT");
    const n = sent.length; await deliverPush(appDb, push, T.tenantId, new Date(Date.now() + 3_600_000)); assert.equal(sent.length, n);
  });

  it("each app registers for its own kind of sign-in, and a shared phone follows whoever is signed in", async () => {
    const phone = newPhone(); phones.push(phone); const patient = await patientToken(app, phone), t = tok();
    assert.equal((await register(patient, t)).statusCode, 403); assert.equal((await register(doctor, t, { app: "patient" })).statusCode, 403); assert.equal((await register(patient, t, { app: "patient" })).statusCode, 201);
    assert.equal((await app.inject({ method: "POST", url: "/push-tokens", payload: { token: t, app: "staff", deviceId: "abcd" } })).statusCode, 401); assert.equal((await register(doctor, "https://evil.example")).statusCode, 400);
    const shared = tok(); await register(doctor, shared); const nurse = await addStaff(T, "NURSE", "Next Shift"), nt = await staffToken(app, nurse.phone); await register(nt, shared);
    assert.deepEqual((await admin.pushToken.findMany({ where: { token: shared } })).map((x) => x.identityId), [nurse.id]);
    assert.deepEqual((await app.inject({ method: "DELETE", url: "/push-tokens", headers: auth(doctor), payload: { token: shared } })).json(), { removed: 0 }, "not somebody else's"); assert.deepEqual((await app.inject({ method: "DELETE", url: "/push-tokens", headers: auth(nt), payload: { token: shared } })).json(), { removed: 1 });
  });
});
