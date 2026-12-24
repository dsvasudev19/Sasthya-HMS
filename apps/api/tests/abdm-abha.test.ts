import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { withTenant } from "@hms/db";
import { ADDRESS_RULE } from "../src/abdm/abhaService";
import { ABHA_PATH, PATH } from "../src/abdm/config";
import { AADHAAR_CONSENT, AADHAAR_CONSENT_SHA256 } from "../src/abdm/consentText";
import { abdmRound } from "../src/abdm/jobs";
import { addStaff, admin, appDb, staffToken } from "./helpers";
import { PNG, sha256 } from "./stand-in/gateway";
import { standUp, type Hospital, type World } from "./stand-in/kit";

describe("ABHA at the desk", () => {
  let w: World, h: Hospital, other: Hospital;
  before(async () => { w = await standUp(); [h, other] = [await w.hospital("abha3"), await w.hospital("abha4", false)]; });
  after(() => w.down());
  const start = (body: object, token = h.desk) => w.call(token, "POST", "/abdm/abha/sessions", body);
  const step = (id: string, what: string, body: object, token = h.desk) => w.call(token, "POST", `/abdm/abha/sessions/${id}/${what}`, body);
  const create = (p: { aadhaar?: string; mobile: string }, more: object = {}) => start({ method: "AADHAAR", value: p.aadhaar, mobile: p.mobile, agreed: true, consentVersion: "1.4", ...more });

  it("shows the official consent text and does not start without it", async () => {
    const c = (await w.call(h.desk, "GET", "/abdm/abha/consent")).body;
    assert.deepEqual([c.code, c.version], ["abha-enrollment", "1.4"]); assert.ok(c.text.startsWith("I, hereby declare that I am voluntarily sharing my Aadhaar number") && c.text.endsWith("as per provisions of Aadhaar Act and Regulations."));
    const p = w.person("Asha Rao", { gender: "F" }), n = w.gw.count(`/abha${ABHA_PATH.enrolOtp}`);
    for (const x of [{ agreed: undefined }, { consentVersion: "1.3" }, { mobile: undefined }]) assert.equal((await create(p, x)).status, 400);
    assert.equal(w.gw.count(`/abha${ABHA_PATH.enrolOtp}`), n, "nothing was sent");
  });

  it("creates an ABHA with an Aadhaar code: mobile confirmed, address chosen, linked, card downloaded", async () => {
    const p = w.person("Meena Kulkarni", { gender: "F" }), here = await h.patient(p), own = p.mobile;
    const asked = { ...p, mobile: "9811100022" }; // another number than the one behind their Aadhaar
    const s = await create(asked, { patientId: here.id });
    assert.equal(s.status, 200); assert.equal(s.body.step, "CODE"); assert.match(s.body.message, new RegExp(`${own.slice(-4)}$`));
    const wrong = await step(s.body.id, "code", { code: "000000" });
    assert.equal(wrong.status, 422); assert.match(wrong.body.error, /Invalid Aadhaar OTP/);
    const b = (await step(s.body.id, "code", { code: "123456" })).body;
    assert.equal(b.step, "MOBILE_CODE"); assert.equal(b.profile, null, "nothing is shown as settled yet");
    const failed = await step(s.body.id, "code", { code: "999999" });
    assert.equal(failed.status, 422); assert.match(failed.body.error, /OTP is incorrect/);
    const c = (await step(s.body.id, "code", { code: "123456" })).body;
    assert.equal(c.step, "ADDRESS"); assert.deepEqual(c.suggestions, ["test.person1", "test.person2"]);
    assert.equal((await step(s.body.id, "address", { address: "9meena" })).status, 400);
    assert.match((await step(s.body.id, "address", { address: "taken.name" })).body.error, /already exists/);
    const d = (await step(s.body.id, "address", { address: "meena.k" })).body;
    assert.equal(d.step, "READY"); assert.equal(d.profile.number, p.number); assert.equal(d.profile.address, "meena.k@sbx"); assert.deepEqual(d.profile.birth, { day: 4, month: 5, year: 1990 });
    const linked = await step(s.body.id, "link", { patientId: here.id, agreedToShare: true });
    assert.equal(linked.status, 200); assert.equal(linked.body.abhaStatus, "TEST", "confirmed by the stand-in, and called so"); assert.equal(linked.body.abhaVerifiedVia, "Created with Aadhaar");
    const card = await w.call(h.desk, "GET", `/abdm/abha/sessions/${s.body.id}/card`);
    assert.equal(card.headers["content-type"], "image/png"); assert.deepEqual(card.bytes, PNG); assert.match(String(card.headers["cache-control"]), /no-store/);
    assert.equal((await w.call(h.desk, "DELETE", `/abdm/abha/sessions/${s.body.id}`)).status, 204);
    assert.equal((await w.call(h.desk, "GET", `/abdm/abha/sessions/${s.body.id}/card`)).status, 409);
    const row = await h.db((tx) => tx.patient.findUniqueOrThrow({ where: { id: here.id } })), session = await h.db((tx) => tx.abdmAbhaSession.findUniqueOrThrow({ where: { id: s.body.id } }));
    assert.equal(row.abhaVerificationRef, session.txnId); assert.ok(row.abhaVerifiedAt && row.abhaSharingAgreedAt); assert.equal(row.abhaCapturedBy, h.f.receptionist.id);
    assert.deepEqual([session.consentCode, session.consentVersion, session.consentSha256], ["abha-enrollment", "1.4", AADHAAR_CONSENT_SHA256]); assert.ok(session.consentAt); assert.equal(sha256(AADHAAR_CONSENT.text), AADHAAR_CONSENT_SHA256);
    assert.equal(session.stateEnc, null);
  });

  it("encrypts Aadhaar numbers, mobiles and codes on the way out, and keeps them nowhere", async () => {
    const p = w.person("Ravi Secret"), lines: string[] = [], real = { log: console.log, error: console.error, warn: console.warn }, out = process.stdout.write.bind(process.stdout);
    w.gw.code = "734159";
    try {
      for (const k of ["log", "error", "warn"] as const) console[k] = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
      const s = await create(p), bad = await create({ aadhaar: "123412341234", mobile: p.mobile });
      await step(s.body.id, "code", { code: "734158" });
      const done = await step(s.body.id, "code", { code: "734159" });
      const from = w.gw.seen.filter((x) => x.path.startsWith("/abha"));
      for (const secret of [p.aadhaar!, "734159", "734158", "123412341234"]) {
        assert.ok(!JSON.stringify(from.map((x) => [x.path, x.headers, x.body])).includes(secret), "sent only encrypted");
        assert.ok(!lines.join("\n").includes(secret), "not in the log");
        for (const r of [s, bad, done]) assert.ok(!r.raw.includes(secret), "not in an answer");
        const everything = await admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${h.f.tenantId}, true)`; return JSON.stringify([await tx.abdmAbhaSession.findMany(), await tx.auditLog.findMany(), await tx.abdmExchange.findMany(), await tx.abdmFacilityConfig.findMany(), await tx.patient.findMany()]); });
        assert.ok(!everything.includes(secret), "not in the database");
      }
      assert.equal(bad.status, 400);
      await w.call(h.desk, "DELETE", `/abdm/abha/sessions/${s.body.id}`);
    } finally { Object.assign(console, real); process.stdout.write = out; w.gw.code = "123456"; }
  });

  it("checks an ABHA by mobile number, ABHA number and address, with a code to the mobile or from Aadhaar", async () => {
    const p = w.person("Kiran Joshi"), sister = w.person("Sunita Joshi", { gender: "F", mobile: p.mobile });
    const s = await start({ method: "MOBILE", value: `+91 ${p.mobile}`.replace("+91 ", "") });
    const many = (await step(s.body.id, "code", { code: "123456" })).body;
    assert.equal(many.step, "CHOOSE"); assert.deepEqual(many.accounts.map((a: any) => a.name), ["Kiran Joshi", "Sunita Joshi"]);
    assert.equal((await step(s.body.id, "choose", { abhaNumber: "91000000000000" })).status, 400);
    const picked = (await step(s.body.id, "choose", { abhaNumber: sister.number })).body;
    assert.equal(picked.step, "READY"); assert.equal(picked.profile.name, "Sunita Joshi"); assert.equal(picked.profile.gender, "FEMALE");
    for (const [method, value] of [["ABHA_NUMBER_MOBILE", p.number], ["ABHA_NUMBER_AADHAAR", p.number.replace(/^(..)(....)/, "$1-$2-")], ["ABHA_ADDRESS_MOBILE", p.address], ["ABHA_ADDRESS_AADHAAR", p.address.toUpperCase()]]) {
      const a = await start({ method, value }); assert.equal(a.status, 200, method);
      const r = (await step(a.body.id, "code", { code: "123456" })).body;
      assert.equal(r.step, "READY", method); assert.deepEqual([r.profile.number, r.profile.address, r.profile.birth.year], [p.number, p.address, 1990], method);
    }
    assert.match((await start({ method: "ABHA_ADDRESS_MOBILE", value: "nobody.here@sbx" })).body.error, /User not found/);
    w.person("Closed Account", { mobile: "9811100033", status: "DEACTIVATED" });
    const closed = await start({ method: "MOBILE", value: "9811100033" });
    assert.match((await step(closed.body.id, "code", { code: "123456" })).body.error, /not in use/);
  });

  it("stops at a patient whose details differ, and goes on only with a reason, which is kept", async () => {
    const p = w.person("Imran Shaikh"), wrong = await h.patient({ ...p, name: "Imtiaz Pathan", gender: "M", dob: [1, 1, 1971], mobile: "9811100044" });
    const s = await start({ method: "ABHA_NUMBER_MOBILE", value: p.number }); await step(s.body.id, "code", { code: "123456" });
    const r = await step(s.body.id, "link", { patientId: wrong.id });
    assert.equal(r.status, 409); assert.equal(r.body.code, "ABHA_DIFFERS"); assert.deepEqual(r.body.differences.map((d: string) => d.split(":")[0]), ["Name", "Date of birth"]);
    assert.equal((await h.db((tx) => tx.patient.findUniqueOrThrow({ where: { id: wrong.id } }))).abhaNumber, null);
    assert.equal((await step(s.body.id, "link", { patientId: wrong.id, reason: "x" })).status, 400);
    assert.equal((await step(s.body.id, "link", { patientId: wrong.id, reason: "Changed his name, seen the gazette" })).status, 200);
    assert.match(String((await h.audits("abha.confirm")).at(-1)!.meta && ((await h.audits("abha.confirm")).at(-1)!.meta as any).note), /^Differs in name, date of birth: Changed his name/);
    // The same ABHA cannot belong to two people here.
    const again = await h.patient({ ...p, mobile: "9811100045" }), s2 = await start({ method: "ABHA_NUMBER_MOBILE", value: p.number }); await step(s2.body.id, "code", { code: "123456" });
    assert.match((await step(s2.body.id, "link", { patientId: again.id })).body.error, /already belongs to another patient/);
  });

  it("gives five tries, lasts half an hour, and belongs to the person who started it", async () => {
    const p = w.person("Five Tries"), s = (await start({ method: "ABHA_NUMBER_MOBILE", value: p.number })).body;
    const colleague = await staffToken(w.app, (await addStaff(h.f, "RECEPTIONIST", "Desk two")).phone);
    assert.equal((await step(s.id, "code", { code: "123456" }, colleague)).status, 404); assert.equal((await w.call(other.desk, "GET", `/abdm/abha/sessions/${s.id}`)).status, 404);
    const all = await Promise.all(Array.from({ length: 8 }, () => step(s.id, "code", { code: "111111" })));
    assert.equal(all.filter((r) => r.status === 422).length, 5); assert.equal(all.filter((r) => /Too many/.test(r.body.error)).length, 3);
    assert.equal((await step(s.id, "code", { code: "123456" })).status, 409, "the right code comes too late");
    const late = (await start({ method: "ABHA_NUMBER_MOBILE", value: p.number })).body;
    await h.db((tx) => tx.abdmAbhaSession.update({ where: { id: late.id }, data: { expiresAt: new Date(Date.now() - 1000) } }));
    assert.equal((await step(late.id, "code", { code: "123456" })).status, 409);
    await abdmRound(w.x, [h.f.tenantId]);
    assert.equal((await h.db((tx) => tx.abdmAbhaSession.findUniqueOrThrow({ where: { id: late.id } }))).stateEnc, null);
  });

  it("is for the desk and administrators, and needs the hospital's own credentials", async () => {
    for (const t of [h.doc, null]) assert.equal((await w.call(t, "POST", "/abdm/abha/sessions", { method: "MOBILE", value: "9811100033" })).status, t ? 403 : 401);
    await w.call(other.owner, "PUT", "/abdm/facility-config", { clientSecret: null });
    const r = await start({ method: "MOBILE", value: "9811100033" }, other.desk);
    assert.equal(r.status, 409); assert.equal(r.body.code, "ABDM_OFF"); assert.match(r.body.error, /not set up/);
  });

  it("the database keeps a confirmed ABHA and its proof together", async () => {
    const p = w.person("Proof Needed"), here = await h.patient(p); await h.confirm(here.id, p, false);
    const set = (data: object) => withTenant(appDb, h.f.tenantId, (tx) => tx.patient.update({ where: { id: here.id }, data }));
    await assert.rejects(set({ abhaVerificationRef: null })); await assert.rejects(set({ abhaVerifiedAt: null })); await assert.rejects(set({ abhaStatus: "SOMETHING" }));
    // Typing over it makes it a claim again, and withdraws what was agreed for the old one.
    const typed = (await w.call(h.desk, "PUT", `/patients/${here.id}/abha`, { abhaNumber: "91000000099999" })).body;
    assert.deepEqual([typed.abhaStatus, typed.abhaVerifiedAt, typed.abhaVerifiedVia, typed.abhaSharingAgreedAt], ["UNVERIFIED", null, null, null]);
  });

  it("knows the published rules for an ABHA address", () => {
    for (const a of ["asha", "asha.rao", "a1b2", "asha.rao.pune"]) assert.ok(ADDRESS_RULE.test(a), a);
    for (const a of ["abc", "9asha", ".asha", "asha.", "asha rao", "9876543210", "asha@sbx", "asha_rao"]) assert.ok(!ADDRESS_RULE.test(a), a);
  });
});

describe("scan and share", () => {
  let w: World, h: Hospital, far: Hospital;
  before(async () => { w = await standUp(); [h, far] = [await w.hospital("share1"), await w.hospital("share2")]; });
  after(() => w.down());
  const share = (p: { number: string; address: string; name: string; mobile: string }, o: { hip?: string; to?: string; requestId?: string } = {}) => w.gw.tell("/hip/patient/share", { hip: o.hip ?? h.hip }, { intent: "PROFILE_SHARE", metaData: { hipId: o.to ?? o.hip ?? h.hip, context: "12345", latitude: "18.5", longitude: "73.8" }, profile: { patient: { abhaNumber: p.number, abhaAddress: p.address, name: p.name, gender: "M", dayOfBirth: "4", monthOfBirth: "5", yearOfBirth: "1990", address: { line: "2 Test Lane", district: "PUNE", state: "MAHARASHTRA", pincode: "411001" }, phoneNumber: p.mobile } } }, { requestId: o.requestId });

  it("gives a token, shows the profile to the desk, and links it to the right patient", async () => {
    const p = w.person("Farhan Mistry"), here = await h.patient(p), r = await share(p);
    assert.equal(r.status, 200); await w.settle();
    const ack = w.gw.answerTo(PATH.onShare, r.requestId)!;
    assert.deepEqual(ack.acknowledgement, { status: "SUCCESS", abhaAddress: p.address, profile: { context: "12345", tokenNumber: "1", expiry: "1800" } });
    const [s] = (await w.call(h.desk, "GET", "/abdm/shares")).body;
    assert.deepEqual([s.tokenNo, s.counter, s.profile.name, s.profile.phone, s.matches[0].id, s.matches[0].differences], [1, "12345", "Farhan Mistry", p.mobile, here.id, []]);
    assert.deepEqual((await w.call(far.desk, "GET", "/abdm/shares")).body, []);
    assert.ok(!JSON.stringify(await h.db((tx) => tx.abdmProfileShare.findMany())).includes("Farhan"), "sealed in the database");
    assert.equal((await w.call(far.desk, "POST", `/abdm/shares/${s.id}/link`, { patientId: here.id })).status, 404);
    const two = await Promise.all([1, 2].map(() => w.call(h.desk, "POST", `/abdm/shares/${s.id}/link`, { patientId: here.id, agreedToShare: true })));
    assert.deepEqual(two.map((x) => x.status).sort(), [200, 409]);
    const row = await h.db((tx) => tx.patient.findUniqueOrThrow({ where: { id: here.id } }));
    assert.deepEqual([row.abhaNumber, row.abhaAddress, row.abhaStatus, row.abhaVerificationRef], [p.number, p.address, "TEST", r.requestId]);
    const kept = await h.db((tx) => tx.abdmProfileShare.findUniqueOrThrow({ where: { id: s.id } }));
    assert.equal(kept.profileEnc, null); assert.equal(kept.patientId, here.id);
  });
  it("counts tokens day by day, ignores a repeat, and clears what nobody took", async () => {
    const p = w.person("Second Person"), a = await share(p); await w.settle(); await share(p, { requestId: a.requestId }); const again = await share(p); await w.settle();
    assert.equal(w.gw.answerTo(PATH.onShare, again.requestId)!.acknowledgement.profile.tokenNumber, "2", "scanning again keeps the number"); await share(w.person("Third Person")); await w.settle();
    const list = (await w.call(h.desk, "GET", "/abdm/shares")).body;
    assert.deepEqual(list.map((s: any) => s.tokenNo), [2, 3]);
    assert.equal((await w.call(h.desk, "POST", `/abdm/shares/${list[0].id}/dismiss`)).status, 200); assert.equal((await w.call(h.desk, "POST", `/abdm/shares/${list[0].id}/dismiss`)).status, 409); assert.equal((await w.call(h.desk, "POST", `/abdm/shares/${randomUUID()}/dismiss`)).status, 404);
    await h.db((tx) => tx.abdmProfileShare.updateMany({ where: { id: list[1].id }, data: { createdAt: new Date(Date.now() - 25 * 3600_000) } }));
    assert.deepEqual((await w.call(h.desk, "GET", "/abdm/shares")).body, []);
    await abdmRound(w.x, [h.f.tenantId]);
    const row = await h.db((tx) => tx.abdmProfileShare.findUniqueOrThrow({ where: { id: list[1].id } }));
    assert.deepEqual([row.status, row.profileEnc], ["EXPIRED", null]);
  });
  it("refuses a code that names another hospital", async () => {
    const r = await share(w.person("Wrong Counter"), { to: far.hip }); await w.settle();
    assert.equal(w.gw.answerTo(PATH.onShare, r.requestId)!.error.message, "This QR code belongs to another facility"); assert.deepEqual((await w.call(h.desk, "GET", "/abdm/shares")).body, []);
  });
});
