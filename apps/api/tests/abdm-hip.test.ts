import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { PATH } from "../src/abdm/config";
import { documentFor, facilityOf, linkPatient, syncContexts } from "../src/abdm/contexts";
import { newKey } from "../src/abdm/crypto";
import { abdmWork } from "../src/abdm/jobs";
import { checkDocument } from "../src/abdm/validate";
import { addStaff, provider, staffToken } from "./helpers";
import type { Person } from "./stand-in/gateway";
import { standUp, type Hospital, type World } from "./stand-in/kit";

const DAY = 86_400_000, iso = (ms: number) => new Date(ms).toISOString();
const contexts = (h: Hospital, patientId: string) => h.db((tx) => tx.abdmCareContext.findMany({ where: { patientId }, orderBy: { careContextRef: "asc" } }));

describe("linking visits to an ABHA from the hospital", () => {
  let w: World, h: Hospital;
  before(async () => { w = await standUp(); h = await w.hospital("link"); });
  after(() => w.down());

  it("links nothing until the patient agrees, then every signed document once", async () => {
    const p = w.person("Anita Desai", { gender: "F" }), here = await h.patient(p), visit = await h.visit(here.id);
    await h.confirm(here.id, p, false);
    await abdmWork(w.x, h.f.tenantId); await w.settle();
    assert.equal(w.gw.count(PATH.linkToken), 0);
    const no = await w.call(h.desk, "POST", `/patients/${here.id}/abdm/link`, {});
    assert.equal(no.status, 409); assert.equal(no.body.code, "NOT_AGREED");
    assert.equal((await w.call(h.desk, "POST", `/patients/${here.id}/abdm/link`, { agreed: true })).status, 200); await w.settle();
    const token = w.gw.last(PATH.linkToken)!, link = w.gw.last(PATH.link)!;
    assert.deepEqual(token.body, { abhaNumber: Number(p.number), abhaAddress: p.address, name: "Anita Desai", gender: "F", yearOfBirth: 1990 }); assert.equal(token.headers["x-hip-id"], h.hip);
    assert.equal(link.headers["x-link-token"], `lt-${p.address}`); assert.deepEqual(link.body.patient.map((g: any) => [g.hiType, g.count, g.careContexts[0].referenceNumber]).sort(), [["OPConsultation", 1, `OP-${visit}`], ["Prescription", 1, `RX-${visit}`], ["WellnessRecord", 1, `WELL-${visit}`]]);
    assert.equal(link.body.patient[0].display, "A*** D***");
    assert.ok(!/bronchitis|cough|mg|Dr /i.test(JSON.stringify(link.body)), "the list says what kind and when, never what about");
    const st = (await w.call(h.desk, "GET", `/patients/${here.id}/abdm`)).body;
    assert.deepEqual(st.counts, { linked: 3, waiting: 0, failed: 0 }); assert.ok(st.records.every((r: any) => r.linkedVia === "HOSPITAL"));
    // Later visits follow by themselves, with the same token.
    await h.visit(here.id, { vitals: undefined, items: [] }); await abdmWork(w.x, h.f.tenantId); await w.settle(); await abdmWork(w.x, h.f.tenantId); await w.settle();
    assert.equal(w.gw.count(PATH.linkToken), 1); assert.equal(w.gw.count(PATH.link), 2); assert.deepEqual(w.gw.last(PATH.link)!.body.patient.map((g: any) => g.hiType), ["OPConsultation"]);
    assert.ok(!JSON.stringify(await h.db((tx) => tx.abdmLinkToken.findMany())).includes("lt-"), "the token is sealed");
    // The patient changes their mind.
    await w.call(h.desk, "POST", `/patients/${here.id}/abdm/stop`); await h.visit(here.id); await abdmWork(w.x, h.f.tenantId); await w.settle();
    assert.equal(w.gw.count(PATH.link), 2);
  });

  it("offers a released scan report as a record of its own, and tells ABDM when it was corrected", async () => {
    const p = w.person("Scanned Person"), here = await h.patient(p);
    const order = await h.db(async (tx) => {
      const branch = await tx.branch.findFirstOrThrow(), study = await tx.imagingStudy.create({ data: { tenantId: h.f.tenantId, code: "XCHEST", name: "X-ray chest PA", modality: "CR", pricePaise: 50000 } });
      const o = await tx.imagingOrder.create({ data: { tenantId: h.f.tenantId, branchId: branch.id, accessionNo: `RAD-${here.patientNo}`, patientId: here.id, studyId: study.id, studyName: study.name, modality: "CR", pricePaise: 50000, orderedBy: h.f.doctor.id, clinicalQuestion: "Cough", studyUid: `2.25.${Date.now()}`, status: "RELEASED", performedAt: new Date(), performedBy: h.f.doctor.id, verification: "SECOND_PERSON", releasedAt: new Date(), releasedBy: h.f.doctor.id, revision: 1, reportVersion: 1 } });
      await tx.imagingReport.create({ data: { tenantId: h.f.tenantId, orderId: o.id, revision: 1, kind: "FINAL", reportVersion: 1, findings: "Lungs are clear", impression: "Normal study", writtenBy: h.f.doctor.id, issuedBy: h.f.doctor.id, verification: "SECOND_PERSON" } });
      return o;
    });
    await h.confirm(here.id, p); await w.settle();
    const [c] = await contexts(h, here.id); assert.deepEqual([c!.careContextRef, c!.hiType, c!.status, c!.version], [`SCAN-${order.id}`, "DiagnosticReport", "LINKED", 1]); assert.match(c!.display, /^Scan report of \d{4}/);
    const bundle = async () => JSON.stringify(await h.db(async (tx) => documentFor(w.x, tx, h.f.tenantId, await facilityOf(w.x, h.f.tenantId, h.hip, "Test"), c!, p.address)));
    assert.match(await bundle(), /Normal study/);
    await h.db(async (tx) => { await tx.imagingReport.create({ data: { tenantId: h.f.tenantId, orderId: order.id, revision: 2, kind: "AMENDMENT", reportVersion: 2, findings: "Small shadow, right upper zone", impression: "Needs a CT", reason: "Read again", writtenBy: h.f.doctor.id, issuedBy: h.f.doctor.id, verification: "SECOND_PERSON" } }); await tx.imagingOrder.update({ where: { id: order.id }, data: { revision: 2, reportVersion: 2 } }); });
    const n = w.gw.count(PATH.contextChanged); await abdmWork(w.x, h.f.tenantId); await w.settle(); await abdmWork(w.x, h.f.tenantId); await w.settle();
    assert.equal(w.gw.count(PATH.contextChanged), n + 1); assert.match(await bundle(), /"amended".*Needs a CT/);
  });

  it("does not ask again for a day when ABDM turns a token down, and says why", async () => {
    const p = w.person("Mohan Lal"), here = await h.patient(p); await h.visit(here.id);
    const n = w.gw.count(PATH.linkToken);
    w.gw.next.set(PATH.linkToken, [{ status: 400, body: { error: { code: "ABDM-1092", message: "Duplicate link token request" } } }]);
    await h.confirm(here.id, p); await linkPatient(w.x, h.f.tenantId, here.id, { now: true }); await abdmWork(w.x, h.f.tenantId); await w.settle();
    assert.equal(w.gw.count(PATH.linkToken), n + 1);
    const st = (await w.call(h.desk, "GET", `/patients/${here.id}/abdm`)).body;
    assert.equal(st.problem, "Duplicate link token request"); assert.ok(Date.parse(st.retryAfter) > Date.now() + 23 * 3600_000);
    // Two clicks at once ask once.
    await h.db((tx) => tx.abdmLinkToken.deleteMany({ where: { patientId: here.id } }));
    await Promise.all([1, 2, 3].map(() => linkPatient(w.x, h.f.tenantId, here.id, { now: true }))); await w.settle();
    assert.equal(w.gw.count(PATH.linkToken), n + 2); assert.equal((await contexts(h, here.id)).filter((c) => c.status === "LINKED").length, 3);
  });

  it("tries a failed one again on its own, takes 'already linked' as linked, and renews a token that is no longer good", async () => {
    const p = w.person("Leela Nair", { gender: "F" }), here = await h.patient(p); await h.visit(here.id);
    w.gw.next.set(PATH.link, [{ status: 400, body: { error: { code: "ABDM-1056", message: "Care contexts are already linked" } } }, { status: 400, body: { error: { code: "ABDM-1056", message: "Care contexts are already linked" } } }]);
    const n = w.gw.count(PATH.link);
    await h.confirm(here.id, p);
    for (let i = 0; i < 4; i++) { await abdmWork(w.x, h.f.tenantId); await w.settle(); }
    assert.equal(w.gw.count(PATH.link), n + 4, "together, then one by one"); assert.ok((await contexts(h, here.id)).every((c) => c.status === "LINKED"));
    const next = await h.visit(here.id, { items: [], vitals: undefined }), tokens = w.gw.count(PATH.linkToken);
    w.gw.next.set(PATH.link, [{ status: 400, body: { error: { code: "ABDM-1026", message: "Invalid link token" } } }]);
    await abdmWork(w.x, h.f.tenantId); await w.settle();
    const failed = (await contexts(h, here.id)).find((c) => c.careContextRef === `OP-${next}`)!;
    assert.deepEqual([failed.status, failed.linkError], ["FAILED", "Invalid link token"]);
    await w.call(h.desk, "POST", `/patients/${here.id}/abdm/link`, {}); await w.settle();
    assert.equal(w.gw.count(PATH.linkToken), tokens + 1); assert.equal((await contexts(h, here.id)).find((c) => c.careContextRef === `OP-${next}`)!.status, "LINKED");
  });

  it("counts an answer once, only from the gateway, and only for its own question", async () => {
    const p = w.person("Quiet Gateway"), here = await h.patient(p); await h.visit(here.id);
    w.gw.silent = true; await h.confirm(here.id, p);
    const q = w.gw.last(PATH.linkToken)!.headers["request-id"]!, ok = { abhaAddress: p.address, linkToken: `lt-${p.address}`, response: { requestId: q } };
    assert.equal((await w.gw.tell("/hip/token/on-generate-token", { hip: h.hip }, ok, { authorization: null })).status, 401);
    await w.gw.tell("/hip/token/on-generate-token", { hip: h.hip }, { ...ok, response: { requestId: randomUUID() } }); await w.gw.tell("/hip/token/on-generate-token", { hip: h.hip }, { ...ok, abhaAddress: "someone.else@sbx" }); await w.settle();
    const row = () => h.db((tx) => tx.abdmLinkToken.findFirstOrThrow({ where: { patientId: here.id } }));
    assert.equal((await row()).tokenEnc, null);
    // The question was used up by the answer for another address, so it is asked again, and the gateway takes its time.
    await h.db((tx) => tx.abdmLinkToken.updateMany({ where: { patientId: here.id }, data: { requestedAt: new Date(Date.now() - 11 * 60_000) } }));
    await linkPatient(w.x, h.f.tenantId, here.id, { now: true });
    const q2 = w.gw.last(PATH.linkToken)!.headers["request-id"]!; assert.notEqual(q2, q);
    const n = w.gw.count(PATH.link);
    await Promise.all([1, 2, 3].map(() => w.gw.tell("/hip/token/on-generate-token", { hip: h.hip }, { ...ok, response: { requestId: q2 } }))); await w.settle();
    assert.equal(w.gw.count(PATH.link), n + 1, "three copies of one answer are one answer");
    w.gw.silent = false;
    const lq = w.gw.last(PATH.link)!.headers["request-id"]!;
    await w.gw.tell("/link/on_carecontext", { hip: h.hip }, { status: "Failed to link care context", response: { requestId: lq } }); await w.gw.tell("/link/on_carecontext", { hip: h.hip }, { status: "Successfully Linked care context", response: { requestId: lq } }); await w.settle();
    assert.ok((await contexts(h, here.id)).every((c) => c.status === "FAILED"), "a second answer does not overturn the first");
  });
});

describe("a patient linking from their own app", () => {
  let w: World, h: Hospital, far: Hospital;
  before(async () => { w = await standUp(); [h, far] = [await w.hospital("find1"), await w.hospital("find2")]; });
  after(() => w.down());
  const search = async (p: Person, o: { hip?: string; change?: object; ids?: { type: string; value: string }[]; more?: { type: string; value: string }[]; opt?: object } = {}) => {
    const transactionId = randomUUID(), r = await w.gw.tell("/hip/patient/care-context/discover", { hip: o.hip ?? h.hip }, { transactionId, patient: { id: p.address, verifiedIdentifiers: o.ids ?? [{ type: "MOBILE", value: `+91${p.mobile}` }, { type: "ABHA_NUMBER", value: p.number }], unverifiedIdentifiers: o.more ?? [], name: p.name, gender: p.gender, yearOfBirth: p.dob[2], ...o.change } }, o.opt);
    await w.settle();
    return { transactionId, status: r.status, text: r.text, requestId: r.requestId, answer: w.gw.answerTo(PATH.onDiscover, r.requestId) };
  };
  const init = async (transactionId: string, p: Person, patientId: string, refs: string[]) => { const r = await w.gw.tell("/hip/link/care-context/init", { hip: h.hip }, { transactionId, abhaAddress: p.address, patient: [{ referenceNumber: patientId, careContexts: refs.map((referenceNumber) => ({ referenceNumber })) }] }); await w.settle(); return w.gw.answerTo(PATH.onLinkInit, r.requestId); };
  const confirm = async (linkRefNumber: string, token: string | number) => { const r = await w.gw.tell("/hip/link/care-context/confirm", { hip: h.hip }, { confirmation: { token, linkRefNumber } }); await w.settle(); return w.gw.answerTo(PATH.onLinkConfirm, r.requestId); };
  const codeSent = () => /(\d{6})/.exec((provider as any).sent.at(-1).body)![1]!;

  it("finds the one patient, sends a code to the number on file, and links what was chosen", async () => {
    const p = w.person("Rohan Sharma"), here = await h.patient(p), visit = await h.visit(here.id);
    const s = await search(p);
    assert.equal(s.status, 202); assert.equal(s.text, '{"accepted":true}');
    assert.deepEqual(s.answer.matchedBy, ["MOBILE"]); assert.equal(s.answer.patient[0].referenceNumber, here.id); assert.equal(s.answer.patient[0].display, "R*** S***"); assert.equal(s.answer.patient.length, 3);
    assert.ok(!/bronchitis|Rohan|\dmg/i.test(JSON.stringify(s.answer)));
    assert.match((await init(s.transactionId, p, here.id, [`OP-${randomUUID()}`])).error.message, /not offered/);
    const link = (await init(s.transactionId, p, here.id, [`OP-${visit}`, `RX-${visit}`])).link;
    assert.equal(link.meta.communicationHint, `code sent to ••••••${p.mobile.slice(-4)}`); assert.equal(link.authenticationType, "DIRECT");
    const code = codeSent(); assert.ok(!JSON.stringify(await h.db((tx) => tx.abdmLinkSession.findMany())).includes(code), "only a hash of the code is kept");
    assert.equal((await confirm(link.referenceNumber, code === "000000" ? "111111" : "000000")).error.message, "Incorrect OTP");
    const done = await confirm(link.referenceNumber, Number(code)); // some send it as a number
    if (code.startsWith("0")) assert.ok(done.error); else assert.deepEqual(done.patient.map((g: any) => g.hiType).sort(), ["OPConsultation", "Prescription"]);
    if (!code.startsWith("0")) {
      assert.ok((await confirm(link.referenceNumber, code)).error, "a code works once");
      const rows = await contexts(h, here.id); assert.deepEqual(rows.map((c) => [c.careContextType, c.status, c.linkedVia]), [["OP", "LINKED", "PATIENT"], ["RX", "LINKED", "PATIENT"], ["WELL", "WAITING", null]]);
      const row = await h.db((tx) => tx.patient.findUniqueOrThrow({ where: { id: here.id } })); assert.deepEqual([row.abhaAddress, row.abhaStatus, row.abhaVerificationRef], [p.address, "TEST", s.transactionId]);
      assert.deepEqual((await search(p)).answer.patient.map((g: any) => g.hiType), ["WellnessRecord"], "what is linked is not offered again");
    }
  });

  it("gives five tries for a code, also when they come together", async () => {
    const p = w.person("Guess Work"), here = await h.patient(p), visit = await h.visit(here.id), s = await search(p), link = (await init(s.transactionId, p, here.id, [`OP-${visit}`])).link, code = codeSent(), bad = code === "123123" ? "321321" : "123123";
    await Promise.all(Array.from({ length: 7 }, () => confirm(link.referenceNumber, bad)));
    assert.equal((await confirm(link.referenceNumber, code)).error.message, "Incorrect OTP"); assert.equal((await contexts(h, here.id)).filter((c) => c.status === "LINKED").length, 0);
  });

  it("needs an identifier and every other detail to agree, and refuses to choose between two", async () => {
    const p = w.person("Shared Phone"), here = await h.patient(p); await h.visit(here.id);
    const nobody = async (o: Parameters<typeof search>[1]) => assert.deepEqual((await search(p, o)).answer.error, { code: "ABDM-1010", message: "Patient not found" }, JSON.stringify(o));
    for (const change of [{ name: "Someone Else" }, { gender: "F" }, { yearOfBirth: 1980 }]) await nobody({ change });
    await nobody({ ids: [{ type: "MOBILE", value: "+919000000009" }] }); await nobody({ ids: [{ type: "EMAIL", value: "a@example.test" }] }); await nobody({ more: [{ type: "MR", value: "OTHER-1" }] });
    assert.ok((await search(p, { ids: [{ type: "MR", value: here.patientNo }], change: { yearOfBirth: 1991 } })).answer.patient);
    // An ABHA typed at the desk is a claim: it finds nobody.
    await w.call(h.desk, "PUT", `/patients/${here.id}/abha`, { abhaNumber: p.number }); await nobody({ ids: [{ type: "ABHA_NUMBER", value: p.number }] });
    await h.db((tx) => tx.patient.create({ data: { tenantId: h.f.tenantId, patientNo: `TWIN-${randomUUID().slice(0, 8)}`, fullName: "Shared R Phone", phone: p.mobile, gender: "MALE", dateOfBirth: new Date("1990-05-04") } }));
    assert.equal((await search(p)).answer.error.message, "More than one patient fits these details");
    // Someone here who confirmed another ABHA is someone else.
    const q = w.person("Other Abha"), r = await h.patient(q); await h.visit(r.id); await h.confirm(r.id, q, false);
    assert.ok((await search(q)).answer.patient); assert.ok((await search({ ...q, address: "imposter@sbx" })).answer.error);
  });

  it("answers for its own hospital only, once for each message, and only a fresh one", async () => {
    const p = w.person("Two Hospitals"), a = await h.patient(p), b = await far.patient(p); await h.visit(a.id); await far.visit(b.id);
    const x = await search(p), y = await search(p, { hip: far.hip });
    assert.equal(x.answer.patient[0].referenceNumber, a.id); assert.equal(y.answer.patient[0].referenceNumber, b.id);
    assert.equal((await search(p, { hip: "IN9999999999" })).status, 404);
    const requestId = randomUUID(), n = w.gw.count(PATH.onDiscover);
    const many = await Promise.all([h.hip, h.hip, far.hip].map((hip) => search(p, { hip, opt: { requestId } })));
    assert.deepEqual(many.map((m) => m.status).sort(), [202, 409, 409], "the same message counts once, whichever hospital it names"); assert.equal(w.gw.count(PATH.onDiscover), n + 1);
    for (const off of [-6, 6]) assert.equal((await search(p, { opt: { timestamp: iso(Date.now() + off * 60_000) } })).status, 400);
    for (const authorization of [null, "Bearer x.y.z", w.gw.bearer({ client_id: "some-hospital" }), w.gw.bearer({ exp: 1 }), w.gw.bearer({}, { kid: "other" })]) assert.equal((await search(p, { opt: { authorization } })).status, 401);
    await w.call(far.owner, "POST", "/abdm/live", { on: false }); assert.equal((await search(p, { hip: far.hip })).status, 404); await w.call(far.owner, "POST", "/abdm/live", { on: true });
  });

  it("does not promise a code that cannot be sent", async () => {
    const p = w.person("No Phone"), here = await h.patient(p), visit = await h.visit(here.id), s = await search(p);
    const send = provider.send; provider.send = async () => { throw new Error("network down"); };
    try { assert.match((await init(s.transactionId, p, here.id, [`OP-${visit}`])).error.message, /could not be sent/); } finally { provider.send = send; }
  });
});

describe("giving records under a consent", () => {
  let w: World, h: Hospital, far: Hospital, p: Person, patientId: string, visit: string, refs: string[];
  const from = iso(Date.now() - 30 * DAY), to = iso(Date.now() + DAY);
  before(async () => {
    w = await standUp(); [h, far] = [await w.hospital("give1"), await w.hospital("give2")];
    p = w.person("Gita Patil", { gender: "F" }); patientId = (await h.patient(p)).id; visit = await h.visit(patientId); await h.confirm(patientId, p);
    refs = (await contexts(h, patientId)).map((c) => c.careContextRef);
  });
  after(() => w.down());
  const consent = async (o: { refs?: string[]; hiTypes?: string[]; eraseAt?: string; hip?: string; change?: (n: any) => void; address?: string } = {}) => {
    const d = w.gw.detail({ patient: o.address ?? p.address, contexts: (o.refs ?? refs).map((careContextReference) => ({ patientReference: patientId, careContextReference })), hip: o.hip ?? h.hip, hiu: "IN0000000099", hiTypes: o.hiTypes ?? ["OPConsultation", "Prescription", "WellnessRecord"], from, to, eraseAt: o.eraseAt ?? iso(Date.now() + 10 * DAY) });
    const n = { status: "GRANTED", consentId: d.consentId, consentDetail: d, signature: w.gw.signature(d), grantAcknowledgement: false }; o.change?.(n);
    const r = await w.gw.tell("/consent/request/hip/notify", { hip: o.hip ?? h.hip }, { notification: n }); await w.settle();
    return { id: d.consentId, detail: d, status: r.status, ack: w.gw.answerTo(PATH.hipOnConsent, r.requestId) };
  };
  const end = async (consentId: string, status: string) => { await w.gw.tell("/consent/request/hip/notify", { hip: h.hip }, { notification: { status, consentId } }); await w.settle(); };
  const ask = async (consentId: string, o: Partial<Parameters<World["gw"]["askForRecords"]>[2]> = {}, hip = h.hip) => { const r = await w.gw.askForRecords(hip, consentId, { from, to, ...o }); await w.settle(); return { ...r, answer: w.gw.answerTo(PATH.hipOnRequest, r.requestId), done: w.gw.seen.find((s) => s.path === PATH.transferDone && s.body.notification.transactionId === r.transactionId)?.body.notification }; };

  it("sends each record encrypted, complete and in the published form, and reports it", async () => {
    const c = await consent(); assert.deepEqual(c.ack.acknowledgement, { status: "OK", consentId: c.id });
    const r = await ask(c.id); assert.deepEqual(r.answer.hiRequest, { transactionId: r.transactionId, sessionStatus: "ACKNOWLEDGED" });
    const got = w.gw.received(r.transactionId, r.key);
    assert.deepEqual(got.map((g) => g.ref).sort(), [...refs].sort()); assert.ok(got.every((g) => g.checksum && g.media === "application/fhir+json" && g.page[1] === 3)); assert.deepEqual(got.map((g) => g.page[0]), [0, 1, 2]);
    for (const g of got) { assert.deepEqual(checkDocument(g.doc).issues, []); const pt = g.doc.entry.find((e: any) => e.resource.resourceType === "Patient").resource; assert.ok(pt.identifier.some((i: any) => i.value === p.number)); }
    assert.ok(JSON.stringify(got.find((g) => g.ref === `OP-${visit}`)!.doc).includes("Acute bronchitis"));
    assert.ok(!JSON.stringify(w.gw.inbox).includes("bronchitis"), "nothing readable on the way");
    const keys = w.gw.inbox.filter((i) => i.transactionId === r.transactionId).map((i) => i.page.keyMaterial.nonce); assert.equal(new Set(keys).size, 3, "a key for each page");
    assert.match(w.gw.inbox.at(-1)!.authorization, /^Bearer at-/);
    assert.deepEqual([r.done.notifier, r.done.statusNotification.sessionStatus, r.done.statusNotification.statusResponses.map((x: any) => x.hiStatus)], [{ type: "HIP", id: h.hip }, "TRANSFERRED", ["DELIVERED", "DELIVERED", "DELIVERED"]]);
    const row = await h.db((tx) => tx.abdmTransfer.findFirstOrThrow({ where: { transactionId: r.transactionId } })); assert.deepEqual([row.status, row.pushUrl, row.peerKey], ["DONE", null, null]);
    const [log] = (await h.audits("abdm.records_sent")).slice(-1); assert.equal(log!.entityId, patientId); assert.equal((log!.meta as any).sent, 3);
    const seen = (await w.call(h.owner, "GET", "/abdm/consents?role=HIP")).body.items.find((x: any) => x.consentId === c.id); assert.deepEqual([seen.other, seen.signature, seen.patient.id, seen.transfers[0].done], ["Hospital IN0000000099", "VALID", patientId, 3]);
  });

  it("sends only what the consent covers", async () => {
    const other = w.person("Not Included"), oid = (await h.patient(other)).id, ov = await h.visit(oid); await h.confirm(oid, other);
    const c = await consent({ refs: [`OP-${visit}`, `RX-${visit}`, `OP-${ov}`, `OP-${randomUUID()}`], hiTypes: ["OPConsultation"] }), r = await ask(c.id);
    assert.deepEqual(w.gw.received(r.transactionId, r.key).map((g) => g.ref), [`OP-${visit}`], "not another kind, not another patient, not something made up");
    assert.equal(r.done.statusNotification.statusResponses.filter((x: any) => x.hiStatus === "ERRORED").length, 3);
    const old = await ask(c.id, { from, to: iso(Date.now() - 20 * DAY) }); assert.equal(w.gw.received(old.transactionId, old.key).length, 0); assert.equal(old.done.statusNotification.sessionStatus, "FAILED");
    for (const [o, code] of [[{ from: iso(Date.now() - 31 * DAY), to }, "ABDM-1063"], [{ from, to: iso(Date.now() + 2 * DAY) }, "ABDM-1063"]] as const) assert.equal((await ask(c.id, o)).answer.error.code, code);
  });

  it("refuses a consent that is unsigned, changed, for someone else, or not finished", async () => {
    const refused = async (o: Parameters<typeof consent>[0], what: RegExp) => { const c = await consent(o); assert.match(c.ack.error.message, what); assert.equal((await ask(c.id)).answer.error.code, "ABDM-1062"); assert.equal(await h.db((tx) => tx.abdmConsentArtifact.count({ where: { consentId: c.id } })), 0); };
    await refused({ change: (n) => { n.signature = "AAAA"; } }, /signature/); await refused({ change: (n) => { delete n.signature; } }, /signature/);
    await refused({ change: (n) => { n.consentDetail = { ...n.consentDetail, hiTypes: ["DischargeSummary"] }; } }, /signature/);
    await refused({ change: (n) => { n.consentDetail = { ...n.consentDetail, hip: { id: far.hip } }; n.signature = w.gw.signature(n.consentDetail); } }, /another facility/);
    await refused({ change: (n) => { n.consentDetail = { ...n.consentDetail, permission: {} }; n.signature = w.gw.signature(n.consentDetail); } }, /not complete/);
    assert.ok((await h.audits("abdm.consent_refused")).length >= 5);
    w.gw.consentSignature = "RECORD_ONLY";
    try { const c = await consent({ change: (n) => { n.signature = "AAAA"; } }); assert.ok(c.ack.acknowledgement); assert.equal((await h.db((tx) => tx.abdmConsentArtifact.findFirstOrThrow({ where: { consentId: c.id } }))).signatureState, "NOT_CHECKED", "and the record says so"); } finally { w.gw.consentSignature = "REQUIRED"; }
  });

  it("stops at once when the consent is revoked, also half way, and never comes back to life", async () => {
    const c = await consent(); await end(c.id, "REVOKED");
    assert.equal((await ask(c.id)).answer.error.code, "ABDM-1062");
    await w.gw.tell("/consent/request/hip/notify", { hip: h.hip }, { notification: { status: "GRANTED", consentId: c.id, consentDetail: c.detail, signature: w.gw.signature(c.detail) } }); await w.settle(); assert.equal((await ask(c.id)).answer.error.code, "ABDM-1062");
    // The end can overtake the start.
    const early = randomUUID(); await end(early, "REVOKED"); const d = { ...c.detail, consentId: early };
    await w.gw.tell("/consent/request/hip/notify", { hip: h.hip }, { notification: { status: "GRANTED", consentId: early, consentDetail: d, signature: w.gw.signature(d) } }); await w.settle(); assert.equal((await ask(early)).answer.error.code, "ABDM-1062");
    // Revoked after the first of three records went out: the receiving side is slow, so there is time.
    const half = await consent(); w.gw.next.set("/hiu/push", [{ status: 202, delayMs: 250 }]);
    const r = await w.gw.askForRecords(h.hip, half.id, { from, to }); await new Promise((ok) => setTimeout(ok, 120)); await w.gw.tell("/consent/request/hip/notify", { hip: h.hip }, { notification: { status: "REVOKED", consentId: half.id } }); await w.settle();
    const done = w.gw.seen.find((s) => s.path === PATH.transferDone && s.body.notification.transactionId === r.transactionId)!.body.notification.statusNotification.statusResponses;
    assert.deepEqual(done.map((x: any) => x.hiStatus), ["DELIVERED", "ERRORED", "ERRORED"]); assert.equal(done[1].description, "The consent ended");
  });

  it("stops when the consent expires", async () => {
    const c = await consent({ eraseAt: iso(Date.now() + 400) }); await new Promise((ok) => setTimeout(ok, 450));
    assert.equal((await ask(c.id)).answer.error.code, "ABDM-1112");
    await abdmWork(w.x, h.f.tenantId); assert.equal((await h.db((tx) => tx.abdmConsentArtifact.findFirstOrThrow({ where: { consentId: c.id } }))).status, "EXPIRED");
  });

  it("answers a request once, under this hospital's consents only, and refuses bad keys and addresses", async () => {
    const c = await consent(), transactionId = randomUUID(), key = newKey(), n = w.gw.inbox.length;
    await Promise.all([1, 2, 3].map(() => ask(c.id, { transactionId, key }))); assert.equal(w.gw.inbox.length - n, 3, "three records, once each");
    assert.equal((await ask(c.id, {}, far.hip)).answer.error.code, "ABDM-1062");
    for (const change of [(b: any) => { b.hiRequest.keyMaterial.dhPublicKey.keyValue = "AAAA"; }, (b: any) => { b.hiRequest.keyMaterial.dhPublicKey.expiry = "2020-01-01T00:00:00Z"; }, (b: any) => { b.hiRequest.dataPushUrl = "ftp://x"; }]) assert.ok((await ask(c.id, { change })).answer.error);
  });

  it("tries a receiver that stumbles again, and says what did not arrive", async () => {
    const c = await consent(); w.gw.inboxStatus = [503, 202, 400, 202];
    const r = await ask(c.id), s = r.done.statusNotification; assert.deepEqual(s.statusResponses.map((x: any) => x.hiStatus), ["DELIVERED", "ERRORED", "DELIVERED"]); assert.match(s.statusResponses[1].description, /answered 400/); assert.equal(s.sessionStatus, "TRANSFERRED");
    assert.equal((await h.db((tx) => tx.abdmTransfer.findFirstOrThrow({ where: { transactionId: r.transactionId } }))).status, "PARTLY");
  });

  it("shares reports, summaries and files too, and never papers that are not care", async () => {
    const q = w.person("Many Records"), id = (await h.patient(q)).id, up = async (kind: string, title: string) => { const b = "x" + randomUUID(); const body = `--${b}\r\nContent-Disposition: form-data; name="kind"\r\n\r\n${kind}\r\n--${b}\r\nContent-Disposition: form-data; name="title"\r\n\r\n${title}\r\n--${b}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 made up\r\n--${b}--\r\n`; const r = await w.app.inject({ method: "POST", url: `/patients/${id}/documents`, payload: body, headers: { authorization: `Bearer ${h.desk}`, "content-type": `multipart/form-data; boundary=${b}` } }); assert.ok(r.statusCode < 300, r.body); };
    await up("LAB_REPORT", "Old report"); await up("ID_PROOF", "Voter card"); await up("OTHER", "Unsorted");
    const tech = await staffToken(w.app, (await addStaff(h.f, "LAB_TECH", "Tech")).phone), path = await staffToken(w.app, (await addStaff(h.f, "PATHOLOGIST", "Dr Path")).phone);
    const ok = async (t: string, method: "GET" | "POST" | "PUT", url: string, body?: object) => { const r = await w.call(t, method, url, body); assert.ok(r.status < 300, r.raw); return r.body; };
    const hb = (await ok(tech, "GET", "/lab/tests")).find((t: any) => t.code === "HB").id, order = await ok(tech, "POST", "/lab/orders", { patientId: id, testIds: [hb], payment: { method: "CASH" } }), orderId = order.id as string, itemId = (await ok(tech, "POST", `/lab/orders/${orderId}/collect`)).items[0].id;
    await ok(tech, "PUT", `/lab/orders/${orderId}/results`, { results: [{ itemId, resultValue: 14.1 }] }); await ok(path, "POST", `/lab/orders/${orderId}/release`, {});
    const stayId = (await h.db(async (tx) => tx.admission.create({ data: { tenantId: h.f.tenantId, branchId: (await tx.branch.findFirstOrThrow()).id, patientId: id, admissionNo: `A-${randomUUID().slice(0, 8)}`, doctorId: h.f.doctor.id, reason: "Fever", status: "DISCHARGED", dischargedAt: new Date(), dischargeType: "RECOVERED", dischargedBy: h.f.doctor.id, summary: { diagnosis: "Dengue fever", advice: "Rest" }, createdBy: h.f.doctor.id } }))).id;
    await h.confirm(id, q);
    const mine = await contexts(h, id); assert.deepEqual(mine.map((c) => c.hiType).sort(), ["DiagnosticReport", "DischargeSummary", "HealthDocumentRecord"]);
    const c = await consent({ address: q.address, refs: mine.map((m) => m.careContextRef), hiTypes: ["DiagnosticReport", "DischargeSummary", "HealthDocumentRecord"] }), r = await ask(c.id), got = w.gw.received(r.transactionId, r.key);
    assert.equal(got.length, 3); for (const g of got) assert.deepEqual(checkDocument(g.doc).issues, []);
    assert.ok(JSON.stringify(got.find((g) => g.ref === `LAB-${orderId}`)!.doc).includes("14.1")); assert.ok(JSON.stringify(got.find((g) => g.ref === `IP-${stayId}`)!.doc).includes("Dengue"));
    // An amended report: ABDM is told once.
    await ok(path, "POST", `/lab/orders/${orderId}/amend`, { results: [{ itemId, resultValue: 13.6, expectedRevision: 1 }], reason: "Wrong tube read" }); await abdmWork(w.x, h.f.tenantId); await w.settle(); await abdmWork(w.x, h.f.tenantId); await w.settle();
    const told = w.gw.seen.filter((s) => s.path === PATH.contextChanged); assert.equal(told.length, 1); assert.deepEqual(told[0]!.body.notification.careContext, { patientReference: id, careContextReference: `LAB-${orderId}` });
    // A file taken back from the patient is no longer there to send.
    await h.db((tx) => tx.patientDocument.updateMany({ where: { patientId: id }, data: { visibleToPatient: false } })); await h.db((tx) => syncContexts(tx, h.f.tenantId, id));
    const again = await ask(c.id); assert.equal(w.gw.received(again.transactionId, again.key).length, 2); assert.ok(again.done.statusNotification.statusResponses.some((x: any) => x.description === "This record is no longer available"));
  });

  it("shows consents to those who answer for them", async () => {
    const nurse = await staffToken(w.app, (await addStaff(h.f, "NURSE", "Nurse")).phone);
    assert.equal((await w.call(nurse, "GET", "/abdm/consents")).status, 403); assert.deepEqual((await w.call(far.owner, "GET", "/abdm/consents")).body.items, []);
  });
});
