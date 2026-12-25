import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { PATH } from "../src/abdm/config";
import { buildHealthDocument, buildVisit, type VisitDoc } from "../src/abdm/documents";
import { abdmWork } from "../src/abdm/jobs";
import { plainText, readable } from "../src/abdm/reading";
import { clearTenantCache } from "../src/gates";
import { addStaff, admin, staffToken } from "./helpers";
import { PNG, type Person } from "./stand-in/gateway";
import { standUp, type Hospital, type World } from "./stand-in/kit";

const DAY = 86_400_000, day = (n: number) => new Date(Date.now() + 5.5 * 3600_000 + n * DAY).toISOString().slice(0, 10);
/** A visit written by another hospital, for the person given. */
const outside = (p: { name: string; number: string; address: string }, o: Partial<VisitDoc> = {}) => buildVisit({
  facility: { id: randomUUID(), name: "Far Away Hospital", hfrId: "IN0000000002" }, patient: { id: randomUUID(), patientNo: "FAR-1", fullName: p.name, gender: "MALE", abhaNumber: p.number, abhaAddress: p.address }, doctor: { id: randomUUID(), name: "Dr Outside", registrationNo: "TEST-OUT-1" },
  visit: { id: randomUUID(), channel: "IN_PERSON", startedAt: new Date(Date.now() - 40 * DAY), completedAt: new Date(Date.now() - 40 * DAY + 1200_000) }, complaints: "Chest pain", diagnosis: "Unstable angina", advice: null, followUpOn: null, vitals: { pulse: 92 }, medicines: [{ id: randomUUID(), name: "Aspirin 75", dose: "1 tab", frequency: "0-1-0" }], allergies: null, tests: [], ...o,
});

describe("asking a patient for records from elsewhere", () => {
  let w: World, h: Hospital, far: Hospital, p: Person, patientId: string;
  before(async () => { w = await standUp(); [h, far] = [await w.hospital("ask1"), await w.hospital("ask2")]; p = w.person("Suresh Iyer"); patientId = (await h.patient(p)).id; await h.confirm(patientId, p, false); });
  after(() => w.down());
  const want = (o: object = {}) => ({ purpose: "CAREMGT", hiTypes: ["OPConsultation", "HealthDocumentRecord"], from: day(-365), to: day(0), eraseOn: day(30), ...o });
  const ask = async (o: object = {}, token = h.doc, id = patientId) => { const r = await w.call(token, "POST", `/patients/${id}/consent-requests`, want(o)); await w.settle(); return r; };
  const gatewayId = async (id: string) => (await h.db((tx) => tx.abdmConsentRequest.findUniqueOrThrow({ where: { id } }))).gatewayRequestId!;
  const view = async (id: string) => (await w.call(h.doc, "GET", `/patients/${patientId}/consent-requests`)).body.items.find((r: any) => r.id === id);
  const records = async (token = h.doc, id = patientId) => (await w.call(token, "GET", `/patients/${id}/external-records`)).body;
  /** Asked, granted by the patient, fetched and received. */
  const granted = async (docs: { ref: string; doc: unknown }[], o: object = {}) => { const r = (await ask(o)).body, g = await gatewayId(r.id), before = new Set((await records()).map((x: any) => x.id)); const artefacts = await w.gw.grant(g, [{ hip: "IN0000000002", docs }]); await w.settle(); return { id: r.id as string, gateway: g, artefacts, fresh: (await records()).filter((x: any) => !before.has(x.id)) as any[] }; };

  it("asks in the doctor's name, for what was chosen, and receives it encrypted", async () => {
    const r = await ask(); assert.equal(r.status, 201); assert.equal(r.body.status === "SENDING" || r.body.status === "REQUESTED", true);
    const c = w.gw.last(PATH.consentInit)!.body.consent;
    assert.deepEqual([c.purpose.code, c.patient.id, c.hiu.id, c.requester, c.hiTypes], ["CAREMGT", p.address, h.hip, { name: "Dr ask1", identifier: { type: "REGNO", value: "TEST-REG-1", system: "https://www.mciindia.org" } }, ["OPConsultation", "HealthDocumentRecord"]]);
    assert.equal(c.permission.dataEraseAt.slice(0, 10), day(30)); assert.ok(Date.parse(c.permission.dateRange.to) <= Date.now());
    assert.equal((await view(r.body.id)).status, "REQUESTED");
    const g = await gatewayId(r.body.id), file = buildHealthDocument({ facility: { id: randomUUID(), name: "Far Away Hospital", hfrId: "IN0000000002" }, patient: { id: randomUUID(), patientNo: "F", fullName: p.name, abhaNumber: p.number }, doctor: null, file: { id: randomUUID(), title: "ECG", mimeType: "image/png", addedAt: new Date(), bytes: PNG } });
    // Two hospitals hold something; each gets a consent of its own.
    await w.gw.grant(g, [{ hip: "IN0000000002", docs: [{ ref: "V-1", doc: outside(p) }, { ref: "E-1", doc: file }] }, { hip: "IN0000000003", docs: [{ ref: "V-9", doc: outside(p, { diagnosis: "Hypertension" }) }] }]); await w.settle();
    const v = await view(r.body.id); assert.equal(v.status, "GRANTED"); assert.deepEqual(v.hospitals.map((x: any) => [x.name, x.held, x.transfer.status]).sort(), [["Hospital IN0000000002", 2, "DONE"], ["Hospital IN0000000003", 1, "DONE"]]);
    const list = await records(); assert.equal(list.length, 3); assert.ok(list.every((x: any) => x.source.startsWith("Hospital IN") && x.eraseAt.slice(0, 10) === day(30)));
    const raw = JSON.stringify(await h.db((tx) => tx.abdmExternalRecord.findMany())); assert.ok(!/angina|Hypertension|Suresh/.test(raw), "sealed in the database");
    const t = await h.db((tx) => tx.abdmTransfer.findMany()); assert.ok(t.every((x) => x.ownKeyEnc === null && x.pushTokenHash === null));
    assert.deepEqual(w.gw.seen.filter((s) => s.path === PATH.transferDone).map((s) => [s.body.notification.notifier.type, s.body.notification.statusNotification.sessionStatus]), [["HIU", "RECEIVED"], ["HIU", "RECEIVED"]]);
    const visit = list.find((x: any) => x.hiType === "OPConsultation" && x.source.endsWith("2")), open = (await w.call(h.doc, "GET", `/abdm/external-records/${visit.id}`)).body;
    assert.deepEqual(open.sections.find((s: any) => s.title === "Diagnosis").lines, ["Unstable angina"]); assert.deepEqual(open.sections.find((s: any) => s.title === "Medicines prescribed").lines, ["Aspirin 75: 1 tab, 0-1-0"]); assert.equal(open.hospital, "Far Away Hospital"); assert.deepEqual(open.authors, ["Dr Outside"]); assert.equal(open.patientId, patientId);
    const ecg = list.find((x: any) => x.hiType === "HealthDocumentRecord"), f = await w.call(h.doc, "GET", `/abdm/external-records/${ecg.id}/files/0`);
    assert.deepEqual([f.headers["content-type"], f.headers["x-content-type-options"], f.headers["content-security-policy"]], ["image/png", "nosniff", "default-src 'none'; sandbox"]); assert.deepEqual(f.bytes, PNG); assert.equal((await w.call(h.doc, "GET", `/abdm/external-records/${ecg.id}/files/1`)).status, 404);
    const hist = (await w.call(h.doc, "GET", `/patients/${patientId}/history`)).body.events.filter((e: any) => e.type === "EXTERNAL"); assert.equal(hist.length, 3); assert.ok(!JSON.stringify(hist).includes("angina"), "in the history it is a line that says where from");
    const [log] = await h.audits("abdm.external_view"); assert.equal(log!.entityId, visit.id); assert.equal(log!.actorIdentityId, h.f.doctor.id); assert.equal((log!.meta as any).patientId, patientId);
  });

  it("erases everything at once when the patient takes the consent back", async () => {
    const g = await granted([{ ref: "V-2", doc: outside(p) }]); assert.equal(g.fresh.length, 1);
    await w.gw.tell("/hiu/consent/request/notify", { hiu: h.hip }, { notification: { status: "REVOKED", consentArtefacts: g.artefacts.map((id) => ({ id })) } }); await w.settle();
    assert.equal((await view(g.id)).status, "REVOKED");
    const gone = await w.call(h.doc, "GET", `/abdm/external-records/${g.fresh[0].id}`); assert.equal(gone.status, 410); assert.match(gone.body.error, /withdrew their consent/);
    const row = await h.db((tx) => tx.abdmExternalRecord.findUniqueOrThrow({ where: { id: g.fresh[0].id } })); assert.deepEqual([row.contentEnc, row.erasedWhy], [null, "REVOKED"]);
    assert.equal((await h.audits("abdm.records_erased")).length, 1);
    const a = await h.db((tx) => tx.abdmConsentArtifact.findFirstOrThrow({ where: { consentId: g.artefacts[0]! } })); assert.equal((await w.call(h.doc, "POST", `/abdm/consents/${a.id}/fetch`)).status, 409);
  });

  it("erases them on the day agreed, also when ABDM says nothing and the connection is off", async () => {
    const g = await granted([{ ref: "V-3", doc: outside(p) }]), past = new Date(Date.now() - 1000);
    await h.db(async (tx) => { const a = await tx.abdmConsentArtifact.findFirstOrThrow({ where: { consentId: g.artefacts[0]! } }); await tx.abdmConsentArtifact.update({ where: { id: a.id }, data: { expiry: past } }); await tx.abdmExternalRecord.updateMany({ where: { consentArtifactId: a.id }, data: { eraseAt: past } }); });
    assert.equal((await w.call(h.doc, "GET", `/abdm/external-records/${g.fresh[0].id}`)).status, 410, "closed the moment it ends, before anything is cleaned up");
    await w.call(h.owner, "POST", "/abdm/live", { on: false }); await abdmWork(w.x, h.f.tenantId); await w.call(h.owner, "POST", "/abdm/live", { on: true });
    const row = await h.db((tx) => tx.abdmExternalRecord.findUniqueOrThrow({ where: { id: g.fresh[0].id } })); assert.deepEqual([row.contentEnc, row.erasedWhy], [null, "EXPIRED"]); assert.equal((await view(g.id)).status, "EXPIRED");
  });

  it("takes no consent that is unsigned, changed, from another person or for another hospital", async () => {
    const bad = async (spoil: (id: string) => void, why: RegExp) => {
      const r = (await ask()).body, g = await gatewayId(r.id), n = w.gw.count(PATH.dataRequest);
      w.gw.silent = true; const [id] = await w.gw.grant(g, [{ hip: "IN0000000002", docs: [{ ref: "V-4", doc: outside(p) }] }]); await w.settle(); w.gw.silent = false;
      const q = w.gw.last(PATH.consentFetch)!; assert.equal(q.body.consentId, id);
      const a = w.gw.artefacts.get(id!)!, body: any = { consent: { status: "GRANTED", consentDetail: structuredClone(a.detail), signature: w.gw.signature(a.detail) }, response: { requestId: q.headers["request-id"] } };
      spoil.call(null, body as never); await w.gw.tell("/hiu/consent/on-fetch", { hiu: h.hip }, body); await w.settle();
      assert.match((await view(r.id)).error, why); assert.equal(w.gw.count(PATH.dataRequest), n, "nothing was asked for"); assert.equal(await h.db((tx) => tx.abdmConsentArtifact.count({ where: { consentId: id! } })), 0);
    };
    const resign = (b: any) => { b.consent.signature = w.gw.signature(b.consent.consentDetail); };
    await bad((b: any) => { b.consent.signature = "AAAA"; }, /signature/); await bad((b: any) => { b.consent.consentDetail.permission.dataEraseAt = "2099-01-01T00:00:00Z"; }, /signature/);
    await bad((b: any) => { b.consent.consentDetail.patient.id = "someone.else@sbx"; resign(b); }, /another person/); await bad((b: any) => { b.consent.consentDetail.hiu.id = far.hip; resign(b); }, /another facility/);
    await bad((b: any) => { b.consent.consentDetail.permission.dataEraseAt = "2020-01-01T00:00:00Z"; resign(b); }, /already expired/); await bad((b: any) => { delete b.consent.consentDetail.permission; resign(b); }, /incomplete/);
  });

  it("opens the receiving address for one transfer only, and takes each page once", async () => {
    const r = (await ask()).body, g = await gatewayId(r.id), docs = [1, 2, 3].map((n) => ({ ref: `P-${n}`, doc: outside(p, { complaints: `Page ${n}` }) }));
    w.gw.silent = true; const [id] = await w.gw.grant(g, [{ hip: "IN0000000002", docs }]); await w.settle();
    const q = w.gw.last(PATH.consentFetch)!, a = w.gw.artefacts.get(id!)!; await w.gw.tell("/hiu/consent/on-fetch", { hiu: h.hip }, { consent: { status: "GRANTED", consentDetail: a.detail, signature: w.gw.signature(a.detail) }, response: { requestId: q.headers["request-id"] } }); await w.settle();
    const t = w.gw.transfers.at(-1)!, push = async (page: unknown, url = t.url) => (await w.gw.push(url, page)).status;
    const [one, two, three] = docs.map((d, i) => w.gw.page(t.transactionId, t.peer, d, i, 3)) as [any, any, any];
    for (const url of [t.url.slice(0, -1) + (t.url.endsWith("A") ? "B" : "A"), t.url.replace(h.f.tenantId, far.f.tenantId), `${w.gw.hospitalUrl}/abdm/push/x`]) assert.equal(await push(one, url), 404);
    assert.equal(await push({ nonsense: true }), 404);
    // Before ABDM named the transaction; then a page of another transaction is not ours.
    assert.equal(await push(one), 202); assert.equal(await push(one), 202); assert.equal(await push({ ...two, transactionId: randomUUID() }), 404);
    const spoiled = structuredClone(two); const c = Buffer.from(spoiled.entries[0].content, "base64"); c[5]! ^= 1; spoiled.entries[0].content = c.toString("base64");
    assert.deepEqual(await Promise.all([push(spoiled), push(three)]), [202, 202]); await w.settle();
    assert.equal(await push(two), 404, "closed after the last page"); w.gw.silent = false;
    const done = w.gw.last(PATH.transferDone)!.body.notification.statusNotification.statusResponses; assert.deepEqual(done.map((x: any) => [x.careContextReference, x.hiStatus]).sort(), [["P-1", "OK"], ["P-2", "ERRORED"], ["P-3", "OK"]]);
    assert.equal((await view(r.id)).hospitals[0].transfer.status, "PARTLY"); assert.equal((await view(r.id)).hospitals[0].held, 2);
    // What is missing can be asked for again, under the same consent.
    const art = await h.db((tx) => tx.abdmConsentArtifact.findFirstOrThrow({ where: { consentId: id! } })); assert.equal((await w.call(h.doc, "POST", `/abdm/consents/${art.id}/fetch`)).status, 200); await w.settle();
    assert.equal((await view(r.id)).hospitals[0].held, 3, "and what was already here is not stored twice");
  });

  it("refuses what is not a record, not part of the consent, or damaged, and marks what looks wrong", async () => {
    const stranger = outside({ ...p, number: "91000000000999" }), odd = JSON.parse(JSON.stringify(outside(p, { complaints: "Odd one" }))); odd.entry[0].resource.nickname = "x";
    const g = await granted([{ ref: "A", doc: "not json" }, { ref: "B", doc: { hello: 1 } }, { ref: "C", doc: stranger }, { ref: "D", doc: odd }]);
    assert.equal(g.fresh.length, 2); const by = Object.fromEntries(await Promise.all(g.fresh.map(async (r) => { const x = (await w.call(h.doc, "GET", `/abdm/external-records/${r.id}`)).body; return [x.problems.length && /another ABHA/.test(x.problems[0]) ? "stranger" : "odd", x]; })));
    assert.ok(by["stranger"]); assert.ok(by["odd"].problems.some((i: string) => /nickname/.test(i)));
    w.gw.silent = true; const r = (await ask()).body; void r; w.gw.silent = false;
  });

  it("closes a transfer nobody finishes after twenty minutes, and keeps what came", async () => {
    const r = (await ask()).body, g = await gatewayId(r.id); w.gw.holdings.clear();
    await w.gw.grant(g, [{ hip: "IN0000000002", docs: [] }]); await w.settle();
    await h.db((tx) => tx.abdmTransfer.updateMany({ where: { finishedAt: null }, data: { deadline: new Date(Date.now() - 1000) } })); await abdmWork(w.x, h.f.tenantId); await w.settle();
    const t = (await view(r.id)).hospitals[0].transfer; assert.deepEqual([t.status, t.error], ["FAILED", "No records arrived in time"]); assert.equal(w.gw.last(PATH.transferDone)!.body.notification.statusNotification.sessionStatus, "FAILED");
  });

  it("shows a refusal, a failure and a request nobody answered as what they are", async () => {
    const no = (await ask()).body; await w.gw.tell("/hiu/consent/request/notify", { hiu: h.hip }, { notification: { consentRequestId: await gatewayId(no.id), status: "DENIED", reason: "No", consentArtefacts: [] } }); await w.settle(); assert.equal((await view(no.id)).status, "DENIED");
    await w.gw.tell("/hiu/consent/request/notify", { hiu: h.hip }, { notification: { consentRequestId: await gatewayId(no.id), status: "GRANTED", consentArtefacts: [{ id: randomUUID() }] } }); await w.settle(); assert.equal((await view(no.id)).status, "DENIED", "a refusal stands");
    w.gw.next.set(PATH.consentInit, [{ status: 400, body: { error: { code: "ABDM-1099", message: "Patient does not exist" } } }]); const f = await ask(); assert.equal(f.status, 422); assert.equal(f.body.error, "ABDM answered: Patient does not exist");
    // The word about it got lost: the doctor asks where it stands.
    const lost = (await ask()).body, g = await gatewayId(lost.id), q = w.gw.requests.get(g)!; q.status = "EXPIRED"; assert.equal((await w.call(h.doc, "POST", `/abdm/consent-requests/${lost.id}/refresh`)).status, 200); await w.settle(); assert.equal((await view(lost.id)).status, "EXPIRED");
    assert.equal((await w.call(h.doc, "POST", `/abdm/consent-requests/${lost.id}/refresh`)).status, 409);
  });

  it("is for doctors with a registration number, about patients with a confirmed address, within reason", async () => {
    for (const o of [{ hiTypes: [] }, { hiTypes: ["Everything"] }, { purpose: "DSRCH" }, { from: day(0), to: day(-1) }, { to: day(1) }, { eraseOn: day(0) }, { eraseOn: day(400) }]) assert.equal((await ask(o)).status, 400, JSON.stringify(o));
    const nurse = await staffToken(w.app, (await addStaff(h.f, "NURSE", "Nurse")).phone), other = await staffToken(w.app, (await addStaff(h.f, "DOCTOR", "Dr New")).phone);
    assert.equal((await ask({}, h.desk)).status, 403); assert.equal((await ask({}, nurse)).status, 403); assert.match((await ask({}, other)).body.error, /registration number/); assert.equal((await ask({}, far.doc)).status, 404);
    const q = await h.patient(w.person("Unconfirmed Person")); assert.match((await ask({}, h.doc, q.id)).body.error, /Confirm the patient's ABHA address/);
    const [rec] = await records(); assert.equal((await w.call(h.desk, "GET", `/abdm/external-records/${rec.id}`)).status, 403); assert.equal((await w.call(far.doc, "GET", `/abdm/external-records/${rec.id}`)).status, 404); assert.equal((await w.call(nurse, "GET", `/patients/${patientId}/external-records`)).status, 200);
    assert.equal((await w.call(h.doc, "GET", "/abdm/consent-requests")).body.length > 0, true); assert.deepEqual((await w.call(other, "GET", "/abdm/consent-requests")).body, []); assert.ok((await w.call(other, "GET", "/abdm/consent-requests?mine=false")).body.length > 0);
  });
});

describe("another hospital's requests, consents and records", () => {
  it("are not there, whichever address is tried", async () => {
    const w = await standUp();
    try {
      const h = await w.hospital("mine"), away = await w.hospital("theirs"), p = w.person("Only Mine"), id = (await h.patient(p)).id; await h.confirm(id, p);
      const r = (await w.call(h.doc, "POST", `/patients/${id}/consent-requests`, { hiTypes: ["OPConsultation"], from: day(-9), to: day(0), eraseOn: day(9) })).body; await w.settle();
      const g = (await h.db((tx) => tx.abdmConsentRequest.findUniqueOrThrow({ where: { id: r.id } }))).gatewayRequestId!; await w.gw.grant(g, [{ hip: "IN0000000002", docs: [{ ref: "V", doc: outside(p) }] }]); await w.settle();
      const rec = (await w.call(h.doc, "GET", `/patients/${id}/external-records`)).body[0], art = await h.db((tx) => tx.abdmConsentArtifact.findFirstOrThrow({ where: { role: "HIU" } }));
      for (const [t, m, u, b] of [[away.doc, "POST", `/patients/${id}/consent-requests`, { hiTypes: ["OPConsultation"], from: day(-9), to: day(0), eraseOn: day(9) }], [away.doc, "POST", `/abdm/consent-requests/${r.id}/refresh`], [away.doc, "POST", `/abdm/consents/${art.id}/fetch`], [away.doc, "GET", `/abdm/external-records/${rec.id}`], [away.doc, "GET", `/abdm/external-records/${rec.id}/files/0`], [away.desk, "POST", `/patients/${id}/abdm/link`, { agreed: true }]] as const) assert.equal((await w.call(t, m, u, b)).status, 404, u);
      // Word about our consent, sent under the other hospital's id, changes nothing here.
      await w.gw.tell("/hiu/consent/request/notify", { hiu: away.hip }, { notification: { consentRequestId: g, status: "REVOKED", consentArtefacts: [{ id: art.consentId }] } }); await w.settle();
      assert.equal((await w.call(h.doc, "GET", `/abdm/external-records/${rec.id}`)).status, 200);
    } finally { await w.down(); }
  });
});

describe("a hospital the module is taken from", () => {
  it("is not reached any more and asks for nothing, keeps what it holds readable, and still erases it on time", async () => {
    const w = await standUp();
    try {
      const h = await w.hospital("leaves"), p = w.person("Stays Readable"), id = (await h.patient(p)).id; await h.confirm(id, p); await h.visit(id);
      const ask = () => w.call(h.doc, "POST", `/patients/${id}/consent-requests`, { hiTypes: ["OPConsultation"], from: day(-9), to: day(0), eraseOn: day(9) });
      const r = (await ask()).body; await w.settle();
      const g = (await h.db((tx) => tx.abdmConsentRequest.findUniqueOrThrow({ where: { id: r.id } }))).gatewayRequestId!; await w.gw.grant(g, [{ hip: "IN0000000002", docs: [{ ref: "V", doc: outside(p) }] }]); await w.settle();
      await admin.tenantFeatureOverride.updateMany({ where: { tenantId: h.f.tenantId, feature: "abdm" }, data: { enabled: false } }); clearTenantCache(h.f.tenantId);
      const me = (await w.call(h.doc, "GET", "/me")).body.tenant; assert.ok(!me.features.includes("abdm") && me.readOnlyFeatures.includes("abdm"));
      const no = await ask(); assert.deepEqual([no.status, no.body.code], [403, "DISABLED"]);
      const n = w.gw.count(PATH.link); await abdmWork(w.x, h.f.tenantId); await w.settle(); assert.equal(w.gw.count(PATH.link), n, "nothing more is linked");
      const [rec] = (await w.call(h.doc, "GET", `/patients/${id}/external-records`)).body; assert.equal((await w.call(h.doc, "GET", `/abdm/external-records/${rec.id}`)).status, 200);
      await h.db((tx) => tx.$executeRaw`UPDATE hms.abdm_consent_artifacts SET expiry = now() - interval '1 minute' WHERE role = 'HIU'`); await abdmWork(w.x, h.f.tenantId);
      assert.equal((await h.db((tx) => tx.abdmExternalRecord.findUniqueOrThrow({ where: { id: rec.id } }))).contentEnc, null);
    } finally { await w.down(); }
  });
});

describe("reading a document from outside", () => {
  it("takes the words and leaves the markup", () => {
    assert.deepEqual(plainText(`<div onclick="x()"><script>alert(1)</script><p>Rest &amp; fluids</p><ul><li>One</li><li>Two<img src=x onerror=alert(1)></li></ul><table><tr><td>BP</td><td>120/80</td></tr></table>&#x3c;b&gt;</div>`), ["Rest & fluids", "One", "Two", "BP 120/80", "&#x3c;b>"]);
  });
  it("survives anything", () => {
    for (const x of [null, {}, { entry: 5 }, { entry: [{ resource: { resourceType: "Composition", section: [{ entry: [{ reference: "x" }], section: [{ text: { div: 5 } }] }], type: "x", author: 1, subject: "x" } }] }, { entry: [{ resource: { resourceType: "DocumentReference", content: [{ attachment: { data: "PGh0bWw+", contentType: "text/html", title: "<b>" } }] } }] }]) assert.ok(readable(x));
    assert.equal(readable({ entry: [{ resource: { resourceType: "DocumentReference", content: [{ attachment: { data: "PGh0bWw+", contentType: "image/png" } }] } }] }).files[0]!.type, null, "a file is what it starts with, not what it says it is");
  });
});
