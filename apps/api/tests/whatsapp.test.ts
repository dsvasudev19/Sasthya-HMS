import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createProvider, deliverDue, ProviderError, TEMPLATES, WHATSAPP_TEMPLATES, whatsappText, WhatsappProvider, type MessageProvider, type OutgoingMessage, type WhatsappTemplate } from "@hms/notifications";
import { buildApp } from "../src/app";
import { paperOf } from "../src/paperFiles";
import { APP_SECRET, appDb, cleanupTenant, makeTenant, staffToken, testStore } from "./helpers";
import { hospital, type Hospital } from "./moneyKit";
import { freePort } from "./servers";

/** Behaves as Meta's documentation says: a PDF up, a number for it back; a template message in, a wamid back; errors with their code. */
interface Asked { path: string; auth: string; type: string; raw: Buffer; json: any } // eslint-disable-line @typescript-eslint/no-explicit-any
const asked: Asked[] = []; let answer: () => { status: number; body: object } | null = () => null;
const meta = http.createServer((req, res) => { const parts: Buffer[] = []; req.on("data", (d: Buffer) => parts.push(d)); req.on("end", () => {
  const raw = Buffer.concat(parts), type = String(req.headers["content-type"]); asked.push({ path: req.url!, auth: String(req.headers.authorization), type, raw, json: type.includes("json") ? JSON.parse(raw.toString()) : null });
  const a = answer() ?? { status: 200, body: req.url!.endsWith("/media") ? { id: "9988" } : { messaging_product: "whatsapp", messages: [{ id: `wamid.${randomUUID()}`, message_status: "accepted" }] } };
  res.writeHead(a.status, { "content-type": "application/json" }); res.end(JSON.stringify(a.body));
}); });
const refuse = (status: number, code: number, title = "no") => () => ({ status, body: { error: { code, message: title } } });

let h: Hospital, app: Awaited<ReturnType<typeof buildApp>>, off: typeof app, wa: WhatsappProvider, both: MessageProvider; const texts: OutgoingMessage[] = [];
const SECRET = "app-secret-of-the-stand-in", WORD = "a-word-of-our-own-1234", NUMBER = "10987654321";
const go = (token: string, method: "GET" | "POST" | "PUT", url: string, payload?: object, on = app) => on.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
const messages = () => h.raw((tx) => tx.message.findMany({ orderBy: { createdAt: "desc" } }));
const deliver = () => deliverDue(appDb, both, new Date(), 40, [h.T.tenantId], undefined, (t, m) => paperOf(appDb, t, m));
const settings = { appointmentConfirmed: true, appointmentReminder: true, followUpReminder: true, cardExpiry: true, reportReady: true };
const agree = (id: string, agreed = true) => go(h.rec, "PUT", `/patients/${id}/whatsapp`, { agreed, how: "COUNTER" });

before(async () => {
  await new Promise<void>((r) => meta.listen(0, "127.0.0.1", r));
  h = await hospital("wa");
  wa = new WhatsappProvider({ phoneNumberId: NUMBER, token: "tok", url: `http://127.0.0.1:${(meta.address() as AddressInfo).port}`, version: "v24.0", timeoutMs: 2_000 });
  both = { name: "sms+whatsapp", email: false, whatsapp: true, idempotent: false, freeText: true, async send(m) { if (m.channel === "WHATSAPP") return { provider: "whatsapp", ...(await wa.send(m)) }; texts.push(m); return { provider: "sms", providerRef: `sms-${m.reference}` }; } };
  const o = { jwtSecret: APP_SECRET, store: testStore, rateLimit: false as const, systemLog: false as const, logger: false as const };
  app = await buildApp(appDb, { ...o, provider: both, messagingLive: true, reportTokens: { whatsapp: { appSecret: SECRET, verifyToken: WORD, phoneNumberId: NUMBER } } });
  off = await buildApp(appDb, { ...o, provider: { name: "sms", send: async () => ({ providerRef: "x" }) } });
});
after(async () => { await app.close(); await off.close(); await h.done(); meta.closeAllConnections(); meta.close(); });

describe("the approved texts", () => {
  it("have the blanks the messages fill, in one order for every language, and follow Meta's rules", () => {
    for (const [key, t] of Object.entries(WHATSAPP_TEMPLATES)) for (const lang of ["en", "hi"] as const) {
      const text = whatsappText(key as WhatsappTemplate, lang), nos = [...text.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
      assert.deepEqual([...new Set(nos)].sort((a, b) => a - b), t.params.map((_, i) => i + 1), `${key} ${lang}: every blank is used`); assert.doesNotMatch(text, /(?<!\{)\{\w+\}/, `${key} ${lang}: none is left over`);
      assert.doesNotMatch(text, /^\s*\{\{|\}\}\s*$/, `${key} ${lang}: must not begin or end with a blank`); assert.match(t.name, /^[a-z_]+$/);
      const known = new Set([...TEMPLATES[key as WhatsappTemplate].en.matchAll(/\{(\w+)\}/g)].map((m) => m[1])); assert.ok(t.params.every((p) => known.has(p)), `${key}: the message fills every blank`);
    }
  });
  it("name no illness, test or medicine in a message that carries a paper", () => { for (const k of ["BILL_COPY", "PAYMENT_RECEIVED", "RX_COPY", "REPORT_COPY"] as const) for (const t of [TEMPLATES[k].en, WHATSAPP_TEMPLATES[k].text.en]) assert.ok([...t.matchAll(/\{(\w+)\}/g)].every((m) => ["hospital", "name", "billNo", "orderNo", "link"].includes(m[1]!)), t); });
});

describe("Meta's Cloud API", () => {
  const m = (o: object = {}): OutgoingMessage => ({ to: "+919876512340", channel: "WHATSAPP", template: "FOLLOWUP_REMINDER", body: "", vars: { name: "Asha", hospital: "Sunrise\n Care", date: "Mon" }, language: "hi", reference: randomUUID(), ...o });
  const kind = async (p: Promise<unknown>) => { try { await p; } catch (e) { assert.ok(e instanceof ProviderError, String(e)); return [e.kind, !!e.useSms]; } return assert.fail("it should have been refused"); };
  it("sends the template with its blanks in order, and a PDF as the header", async () => {
    const x = m(), r = await wa.send(x), a = asked.at(-1)!;
    assert.match(r.providerRef, /^wamid\./); assert.equal(a.path, `/v24.0/${NUMBER}/messages`); assert.equal(a.auth, "Bearer tok");
    assert.deepEqual(a.json, { messaging_product: "whatsapp", recipient_type: "individual", to: "919876512340", type: "template", biz_opaque_callback_data: x.reference, template: { name: "hms_followup_reminder", language: { code: "hi" }, components: [{ type: "body", parameters: [{ type: "text", text: "Asha" }, { type: "text", text: "Sunrise Care" }, { type: "text", text: "Mon" }] }] } });
    await wa.send(m({ template: "BILL_COPY", language: "en", vars: { name: "Asha", billNo: "B-1", hospital: "Sunrise" }, document: { filename: "B-1.pdf", bytes: Buffer.from("%PDF-1.4 test") } }));
    const up = asked.at(-2)!; assert.equal(up.path, `/v24.0/${NUMBER}/media`); assert.match(up.type, /multipart\/form-data/); for (const s of ["messaging_product", "whatsapp", "application/pdf", "%PDF-1.4 test", "B-1.pdf"]) assert.ok(up.raw.includes(s), s);
    assert.deepEqual(asked.at(-1)!.json.template.components[0], { type: "header", parameters: [{ type: "document", document: { id: "9988", filename: "B-1.pdf" } }] });
    await wa.send(m({ template: "BILL_COPY", vars: {}, document: { filename: "B.pdf", link: "https://files.example/b.pdf" } })); assert.deepEqual(asked.at(-1)!.json.template.components[0].parameters[0].document, { link: "https://files.example/b.pdf", filename: "B.pdf" });
  });
  it("sorts the refusals, and says when an SMS can still arrive", async () => {
    const got: Record<string, unknown> = {};
    for (const [what, a] of [["not on WhatsApp", refuse(400, 131026)], ["not approved", refuse(404, 132001)], ["token", refuse(401, 190)], ["too fast", refuse(429, 130429)], ["blanks", refuse(400, 132000)], ["unknown", refuse(500, 131000)], ["payment", refuse(400, 131042)], ["stopped", refuse(400, 131050)]] as const) { answer = a; got[what] = await kind(wa.send(m())); }
    answer = () => null;
    assert.deepEqual(got, { "not on WhatsApp": ["message", true], "not approved": ["message", true], token: ["account", true], "too fast": ["temporary", false], blanks: ["message", false], unknown: ["uncertain", false], payment: ["account", true], stopped: ["message", false] });
    assert.deepEqual(await kind(wa.send(m({ template: "OTP" }))), ["message", true], "codes never go this way");
    assert.deepEqual(await kind(new WhatsappProvider({ phoneNumberId: "1", token: "x", url: `http://127.0.0.1:${await freePort()}` }).send(m())), ["temporary", false]);
  });
  it("is connected by its settings alone", () => {
    assert.throws(() => createProvider({ WHATSAPP_PHONE_NUMBER_ID: "123456" }), /WHATSAPP_ACCESS_TOKEN/);
    const p = createProvider({ WHATSAPP_PHONE_NUMBER_ID: "123456", WHATSAPP_ACCESS_TOKEN: "t" }); assert.equal(p.whatsapp, true); assert.equal(p.repeatsSafely!("WHATSAPP"), false); assert.equal(p.repeatsSafely!("SMS"), true); assert.ok(!createProvider({}).whatsapp);
  });
});

describe("sending papers", () => {
  const open = (url: string, method: "GET" | "POST" = "POST") => { const [, t, k] = /\/d\/([^/]+)\/(\S+)/.exec(url)!; return app.inject({ method, url: `/public/papers/${t}/${k}` }); };
  it("is refused while nothing is connected, and WhatsApp cannot be chosen", async () => {
    const p = await h.patient("No Service"), b = await h.bill(p.id, 10_000);
    assert.equal((await go(h.rec, "POST", `/invoices/${b.id}/send`, {}, off)).json().code, "NO_MESSAGES");
    assert.equal((await go(h.owner, "PUT", "/settings/messaging", { ...settings, whatsapp: ["BILL_COPY"] }, off)).json().code, "NO_WHATSAPP"); assert.equal((await go(h.owner, "GET", "/settings/messaging", undefined, off)).json().whatsappConnected, false);
  });

  it("sends nothing of another hospital or another branch", async () => {
    const o = await makeTenant("wa2"); try {
      const p = await h.patient("Elsewhere"), b = await h.bill(p.id, 100), stranger = await staffToken(app, o.receptionist.phone), theirDoctor = await staffToken(app, o.doctor.phone);
      const far = (await h.ok(h.call(h.owner, "POST", "/branches", { code: "FAR", name: "Far" }))).id, there = await h.ok(h.app.inject({ method: "POST", url: "/invoices", headers: { authorization: `Bearer ${h.owner}`, "x-branch-id": far }, payload: { patientId: p.id, lines: [{ description: "X", unitPaise: 100 }] } }).then((r) => ({ status: r.statusCode, body: r.json(), headers: r.headers })));
      const lab = await h.raw(async (tx) => (await tx.labOrder.create({ data: { tenantId: h.T.tenantId, patientId: p.id, branchId: far, orderNo: "LAB-FAR-1", status: "RELEASED" } })).id);
      const visit = await h.raw(async (tx) => { const v = await tx.appointment.create({ data: { tenantId: h.T.tenantId, patientId: p.id, branchId: far, scheduledAt: new Date() } }); return (await tx.consultation.create({ data: { tenantId: h.T.tenantId, patientId: p.id, appointmentId: v.id } })).id; });
      for (const [t, url] of [[stranger, `/invoices/${b.id}/send`], [h.rec, `/invoices/${there.id}/send`], [stranger, `/lab/orders/${lab}/send`], [h.rec, `/lab/orders/${lab}/send`], [theirDoctor, `/consultations/${visit}/send`]] as const) assert.equal((await go(t, "POST", url)).statusCode, 404, url);
      assert.equal(await h.raw((tx) => tx.documentLink.count()), 0);
    } finally { await cleanupTenant(o); }
  });

  it("goes as a link by SMS: private, for this paper only, gone after a week, and not once the bill is cancelled", async () => {
    const p = await h.patient("Asha Link"), b = await h.bill(p.id, 10_000);
    const r = await go(h.rec, "POST", `/invoices/${b.id}/send`); assert.equal(r.statusCode, 202, r.body); assert.equal(r.json().channel, "SMS"); assert.equal((await go(h.rec, "POST", `/invoices/${b.id}/send`)).json().code, "JUST_SENT", "pressed twice, sent once");
    const m = (await messages())[0]!, link = (m.vars as { link: string }).link; assert.match(m.body, /your bill .* is here: http\S+\/d\//); assert.equal(await h.raw((tx) => tx.documentLink.count({ where: { tokenHash: { contains: link.split("/").at(-1)! } } })), 0, "the secret itself is not kept with the paper");
    const seen = (await go(h.rec, "GET", "/messages")).json()[0]; assert.match(seen.body, /\(private link\)/); assert.doesNotMatch(JSON.stringify(seen), /\/d\//);
    const peek = await open(link, "GET"); assert.deepEqual(Object.keys(peek.json()).sort(), ["expiresAt", "hospital", "paper"]); assert.doesNotMatch(peek.body, /Asha/);
    const pdf = await open(link); assert.equal(pdf.statusCode, 200); assert.equal(pdf.rawPayload.subarray(0, 4).toString(), "%PDF"); assert.match(String(pdf.headers["cache-control"]), /no-store/);
    assert.equal((await open(`${link.slice(0, -3)}abc`)).statusCode, 404); assert.equal((await open(link.replace(h.T.tenantId, randomUUID()))).statusCode, 404, "another hospital's address does not open it");
    await go(h.owner, "POST", `/invoices/${b.id}/void`, { reason: "Wrong patient" }); assert.equal((await open(link)).statusCode, 404, "a cancelled bill"); assert.equal((await go(h.rec, "POST", `/invoices/${b.id}/send`)).statusCode, 409);
    const c = await h.bill(p.id, 5_000); await go(h.rec, "POST", `/invoices/${c.id}/send`); const later = ((await messages())[0]!.vars as { link: string }).link;
    await h.raw((tx) => tx.documentLink.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } })); assert.equal((await open(later)).statusCode, 410);
  });

  it("goes as the PDF on WhatsApp to who agreed, and by SMS to everybody else", async () => {
    assert.equal((await go(h.owner, "PUT", "/settings/messaging", { ...settings, whatsapp: ["BILL_COPY", "APPOINTMENT_REMINDER"] })).statusCode, 200);
    const p = await h.patient("Wants WhatsApp"), b = await h.bill(p.id, 10_000);
    assert.equal((await go(h.doc, "PUT", `/patients/${p.id}/whatsapp`, { agreed: true, how: "COUNTER" })).statusCode, 403); assert.equal((await agree(p.id)).json().agreed, true); await agree(p.id);
    const st = (await go(h.rec, "GET", `/patients/${p.id}/whatsapp`)).json(); assert.equal(st.agreed, true); assert.equal(st.history.length, 1, "said twice, written once"); assert.equal(st.history[0].how, "COUNTER"); assert.ok(st.history[0].by && st.history[0].at);
    assert.equal((await go(h.rec, "POST", `/invoices/${b.id}/send`)).json().channel, "WHATSAPP"); const n = asked.length; assert.equal((await deliver()).failed, 0);
    const mine = asked.slice(n); assert.deepEqual(mine.map((a) => a.path.split("/").at(-1)), ["media", "messages"]); assert.ok(mine[0]!.raw.includes("%PDF")); assert.doesNotMatch(JSON.stringify(mine[1]!.json), /\/d\//, "no link beside the PDF");
    // Taken back between queueing and sending: it goes by SMS.
    const c = await h.bill(p.id, 6_000); await go(h.rec, "POST", `/invoices/${c.id}/send`); await agree(p.id, false); const t = texts.length; await deliver(); assert.equal(texts.length, t + 1); assert.match(texts.at(-1)!.body, /is here: http/); assert.equal((await messages())[0]!.channel, "SMS");
    // A new number has agreed to nothing.
    await agree(p.id); await h.raw((tx) => tx.patient.update({ where: { id: p.id }, data: { phone: "7999912345" } })); const again = (await go(h.rec, "GET", `/patients/${p.id}/whatsapp`)).json(); assert.equal(again.agreed, false); assert.equal(again.otherNumber, true);
    const d = await h.bill(p.id, 7_000); assert.equal((await go(h.rec, "POST", `/invoices/${d.id}/send`)).json().channel, "SMS"); await deliver();
  });

  it("falls back to SMS when WhatsApp says the number is not on it, at once or in a later report, and only once", async () => {
    const p = await h.patient("Not On It"); await agree(p.id); const send = async () => { const b = await h.bill(p.id, 9_000); await go(h.rec, "POST", `/invoices/${b.id}/send`); return b; };
    await send(); answer = refuse(400, 131026); let n = texts.length; assert.equal((await deliver()).retried, 1); answer = () => null; await deliver(); assert.equal(texts.length, n + 1); assert.match((await messages())[0]!.body, /is here/); assert.equal((await messages())[0]!.status, "SENT");
    await send(); await deliver(); const m = (await messages())[0]!; assert.equal(m.channel, "WHATSAPP"); assert.equal(m.status, "SENT");
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { metadata: { phone_number_id: NUMBER }, statuses: [{ id: m.providerRef, status: "failed", timestamp: String(Math.floor(Date.now() / 1000)), errors: [{ code: 131026, title: "Message undeliverable" }] }] } }] }] });
    const post = (b: string, key = SECRET) => app.inject({ method: "POST", url: "/webhooks/messages/whatsapp", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", key).update(b).digest("hex")}` }, payload: b });
    assert.equal((await post(body, "somebody else")).statusCode, 401); assert.deepEqual((await post(body)).json(), { applied: 1, stopped: 0 }); assert.deepEqual((await post(body)).json(), { applied: 0, stopped: 0 }, "Meta repeats its calls");
    n = texts.length; await deliver(); await deliver(); assert.equal(texts.length, n + 1); assert.deepEqual((await post(body)).json(), { applied: 0, stopped: 0 }, "nothing is taken from the SMS"); assert.equal((await messages())[0]!.status, "SENT");
    // STOP ends it, and is written down.
    const stop = JSON.stringify({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: NUMBER }, messages: [{ from: `91${p.phone}`, type: "text", text: { body: "Stop" } }] } }] }] });
    assert.deepEqual((await post(stop)).json(), { applied: 0, stopped: 1 }); const st = (await go(h.rec, "GET", `/patients/${p.id}/whatsapp`)).json(); assert.equal(st.agreed, false); assert.equal(st.history[0].how, "REPLY");
    const get = (q: Record<string, string>) => app.inject({ method: "GET", url: "/webhooks/messages/whatsapp", query: q }); assert.equal((await get({ "hub.mode": "subscribe", "hub.verify_token": WORD, "hub.challenge": "1158" })).body, "1158"); assert.equal((await get({ "hub.mode": "subscribe", "hub.verify_token": "no", "hub.challenge": "1" })).statusCode, 403);
    assert.equal((await off.inject({ method: "POST", url: "/webhooks/messages/whatsapp", payload: {} })).statusCode, 404);
  });

  it("sends a receipt after a payment only where the hospital asked for it, one for all that was paid together", async () => {
    const count = () => h.raw((tx) => tx.message.count({ where: { template: "PAYMENT_RECEIVED" } })), p = await h.patient("Pays Now"), a = await h.bill(p.id, 10_000);
    const pay = (id: string, payments: object[]) => go(h.rec, "POST", `/invoices/${id}/payments`, { payments });
    assert.equal((await pay(a.id, [{ amountPaise: 1_000, method: "CASH" }])).statusCode, 201); assert.equal(await count(), 0);
    await go(h.owner, "PUT", "/settings/messaging", { ...settings, receiptAfterPayment: true });
    assert.equal((await pay(a.id, [{ amountPaise: 2_000, method: "CASH" }, { amountPaise: 3_000, method: "UPI" }])).statusCode, 201); assert.equal(await count(), 1); assert.equal((await pay(a.id, [{ amountPaise: 1_000, method: "CASH" }])).statusCode, 201); assert.equal(await count(), 2);
  });

  it("opens a report only after its release and a prescription only once signed", async () => {
    const p = await h.patient("Has Papers"), ids = await h.raw(async (tx) => {
      const branchId = (await tx.branch.findFirstOrThrow({ where: { isMain: true } })).id, base = { tenantId: h.T.tenantId, patientId: p.id };
      const o = await tx.labOrder.create({ data: { ...base, branchId, orderNo: "LAB-TEST-1", status: "RESULTED" } }), v = await tx.appointment.create({ data: { ...base, branchId, scheduledAt: new Date() } });
      return { lab: o.id, rx: (await tx.consultation.create({ data: { ...base, appointmentId: v.id } })).id };
    });
    assert.equal((await go(h.rec, "POST", `/lab/orders/${ids.lab}/send`)).statusCode, 409); assert.equal((await go(h.doc, "POST", `/consultations/${ids.rx}/send`)).statusCode, 409); assert.equal((await go(h.rec, "POST", `/consultations/${ids.rx}/send`)).statusCode, 403);
    await h.raw(async (tx) => { await tx.$executeRaw`UPDATE hms.consultations SET completed_at = now() WHERE id = ${ids.rx}::uuid`; });
    const r = await go(h.doc, "POST", `/consultations/${ids.rx}/send`); assert.equal(r.statusCode, 202, r.body); assert.doesNotMatch((await messages())[0]!.body, /diagnos|mg|tablet/i);
    assert.equal((await open(((await messages())[0]!.vars as { link: string }).link)).rawPayload.subarray(0, 4).toString(), "%PDF");
  });
});
