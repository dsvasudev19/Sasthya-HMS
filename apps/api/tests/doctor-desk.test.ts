import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { courseQuantity, frequencyWords, tidyFrequency } from "@hms/contracts";
import { withTenant, type TenantTx } from "@hms/db";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, patientToken, staffToken, type Fixture } from "./helpers";

/** The doctor's and the laboratory's screens: drafts that do not overwrite each other, signing what was seen, corrections that keep both versions, shortcuts, video and files. */
type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture;
let doc = "", doc2 = "", doc2Id = "", nurse = "", desk = "", owner = "", tech = "", path = "", pharm = "";
let paracetamol = "", amoxicillin = "";
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (token: string, method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as "GET", url, headers: auth(token), payload: payload as object | undefined });
  return { status: res.statusCode, body: String(res.headers["content-type"]).includes("json") ? res.json() : res.rawPayload };
};
const ok = async (token: string, method: string, url: string, payload?: unknown) => { const r = await call(token, method, url, payload); assert.ok(r.status < 300, `${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
let n = 0;
/** A patient checked in and waiting. */
async function waiting(o: { allergies?: string[]; patientId?: string; channel?: string } = {}) {
  const patientId = o.patientId ?? (await ok(desk, "POST", "/patients", { fullName: `Desk Patient ${++n}`, phone: newPhone() })).id as string;
  if (o.allergies) await ok(nurse, "PUT", `/patients/${patientId}/allergies`, { status: "RECORDED", allergies: o.allergies.map((text) => ({ text })), basedOn: [] });
  else if (!o.patientId) await noKnownAllergies(T, { id: patientId });
  const a = await ok(desk, "POST", "/appointments", { patientId, doctorId: T.doctor.id, scheduledAt: new Date(Date.now() + (o.channel === "TELE" ? 5 : ++n) * 60_000).toISOString(), ...(o.channel ? { channel: o.channel } : {}) });
  if (o.channel !== "TELE") await ok(desk, "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" });
  return { id: a.id as string, patientId, at: `/appointments/${a.id}` };
}
const signed = async (o: Parameters<typeof waiting>[0], note: object, overrides: object[] = []) => { const v = await waiting(o); await ok(doc, "PUT", `${v.at}/consultation`, note); const c = await ok(doc, "POST", `${v.at}/consultation/complete`, { overrides }); return { ...v, c }; };

before(async () => {
  app = await makeApp(); T = await makeTenant("deskdoc");
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  const second = await addStaff(T, "DOCTOR", "Second Doctor"); doc2Id = second.id;
  [doc, doc2, nurse, desk, owner, tech, path, pharm] = await Promise.all([staffToken(app, T.doctor.phone), staffToken(app, second.phone), ...(["NURSE", "RECEPTIONIST", "OWNER", "LAB_TECH", "PATHOLOGIST", "PHARMACIST"] as const).map(async (r) => staffToken(app, (await addStaff(T, r, `Desk ${r}`)).phone))]) as [string, string, string, string, string, string, string, string];
  paracetamol = (await ok(owner, "POST", "/medicines", { name: "Paracetamol", genericName: "Paracetamol", strength: "500 mg", form: "TABLET", pricePaise: 200, taxStatus: "EXEMPT" })).id;
  amoxicillin = (await ok(owner, "POST", "/medicines", { name: "Amoxicillin", genericName: "Amoxicillin", strength: "500 mg", form: "CAPSULE", pricePaise: 900, taxStatus: "EXEMPT" })).id;
});
after(async () => { await cleanupTenant(T); await app.close(); });

describe("reading a dose", () => {
  it("tidies shorthand and leaves the doctor's own words alone", () => {
    for (const [typed, is] of [["bd", "1-0-1"], ["TDS", "1-1-1"], ["q.i.d", "1-1-1-1"], ["101", "1-0-1"], ["1 - 0 - 1", "1-0-1"], ["½-0-½", "½-0-½"], ["sos", "SOS"], ["eod", "Alternate days"], ["weekly", "Once a week"], ["every 6 hours if needed", "every 6 hours if needed"]] as const) assert.equal(tidyFrequency(typed), is, typed);
    assert.equal(frequencyWords("1-1-1-1"), "four times a day"); assert.equal(frequencyWords("2-0-1"), "2 morning, 1 night"); assert.equal(frequencyWords("before each meal"), null);
  });
  it("counts tablets for the course, and says nothing when it cannot know", () => {
    const q = (dose: string, frequency: string, durationDays: number, form?: string) => courseQuantity({ dose, frequency, durationDays }, form);
    assert.equal(q("1 tab", "1-0-1", 5), 10); assert.equal(q("1 tab", "1-1-1-1", 3), 12); assert.equal(q("1 tab", "Alternate days", 10), 5); assert.equal(q("1 tab", "Once a week", 30), 5);
    assert.equal(q("½ tab", "1-0-1", 5), 5); assert.equal(q("1/2 tab", "1-0-0", 5), 3, "a cut tablet is rounded up"); assert.equal(q("2 tab", "1-0-1", 5), 20);
    assert.equal(q("2 tab", "2-0-2", 5), 20, "the pattern already says two"); assert.equal(q("500 mg", "1-0-1", 5, "TABLET"), 10, "a strength is not a number of tablets");
    assert.equal(q("5 ml", "1-1-1", 5, "SYRUP"), null, "a bottle is not fifteen bottles"); assert.equal(q("5 ml", "1-1-1", 5), null); assert.equal(q("1 tab", "SOS", 5), null); assert.equal(q("1 tab", "1-0-1", 0), null);
    assert.equal(q("1 tab", "when the pain comes", 5), null);
  });
});

describe("the draft", () => {
  it("saves only what was sent, counts its saves, and keeps the medicines in the order they were written", async () => {
    const v = await waiting();
    const one = await ok(doc, "PUT", `${v.at}/consultation`, { complaints: "Fever for 3 days", findings: "Throat red", items: [{ name: "Zinc", quantity: 1 }, { medicineId: paracetamol, name: "Paracetamol 500 mg", dose: "1 tab", frequency: "1-1-1-1", durationDays: 3, quantity: 12 }, { name: "Aqua drops", quantity: 1 }], expectedRev: 0 });
    assert.equal(one.draftRev, 1); assert.ok(one.savedAt); assert.equal(one.savedByName, "Dr deskdoc");
    const two = await ok(doc, "PUT", `${v.at}/consultation`, { diagnosis: "Viral fever", expectedRev: 1 });
    assert.deepEqual([two.complaints, two.findings, two.diagnosis, two.draftRev], ["Fever for 3 days", "Throat red", "Viral fever", 2]);
    const read = await ok(doc, "GET", `${v.at}/consultation`);
    assert.deepEqual(read.consultation.items.map((i: { name: string }) => i.name), ["Zinc", "Paracetamol 500 mg", "Aqua drops"]);
    assert.equal(read.consultation.items[1].form, "TABLET");
    assert.equal(read.appointment.status, "IN_PROGRESS");
  });

  it("refuses a save that started from an older draft, and hands back what is there", async () => {
    const v = await waiting();
    await ok(doc, "PUT", `${v.at}/consultation`, { diagnosis: "Cold", expectedRev: 0 });
    await ok(doc2, "PUT", `${v.at}/consultation`, { advice: "Rest", expectedRev: 1 });
    const late = await call(doc, "PUT", `${v.at}/consultation`, { diagnosis: "Flu", expectedRev: 1 });
    assert.equal(late.status, 409); assert.equal(late.body.code, "DRAFT_CHANGED"); assert.match(late.body.error, /Second Doctor/);
    assert.deepEqual([late.body.saved.draftRev, late.body.saved.advice, late.body.saved.diagnosis], [2, "Rest", "Cold"]);
    assert.equal((await ok(doc, "GET", `${v.at}/consultation`)).consultation.diagnosis, "Cold", "nothing was written over");
    await ok(doc, "PUT", `${v.at}/consultation`, { diagnosis: "Flu", expectedRev: 2 });
    // Two saves from the same draft at once: one is taken, the other is told.
    const both = await Promise.all([call(doc, "PUT", `${v.at}/consultation`, { complaints: "A", expectedRev: 3 }), call(doc2, "PUT", `${v.at}/consultation`, { complaints: "B", expectedRev: 3 })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  });

  it("does not count the nurse's vitals as someone else's draft", async () => {
    const v = await waiting();
    await ok(doc, "PUT", `${v.at}/consultation`, { complaints: "Tired", expectedRev: 0 });
    await ok(nurse, "PUT", `${v.at}/vitals`, { bpSystolic: 130, bpDiastolic: 84 });
    const c = await ok(doc, "PUT", `${v.at}/consultation`, { diagnosis: "Anaemia", vitals: { pulse: 88 }, expectedRev: 1 });
    assert.deepEqual(c.vitals, { bpSystolic: 130, bpDiastolic: 84, pulse: 88 });
    assert.deepEqual((await ok(doc, "PUT", `${v.at}/consultation`, { vitals: { pulse: null, tempC: 37.2 }, expectedRev: 2 })).vitals, { bpSystolic: 130, bpDiastolic: 84, tempC: 37.2 }, "an emptied box takes the reading out");
    assert.equal((await call(nurse, "PUT", `${v.at}/vitals`, { bpDiastolic: 140 })).status, 400, "the lower pressure cannot end up above the upper one");
  });

  it("signs only the draft that was on screen, under the name of whoever signs", async () => {
    const v = await waiting();
    await ok(doc2, "PUT", `${v.at}/consultation`, { diagnosis: "Cold", vitals: { bpSystolic: 80, bpDiastolic: 120 }, expectedRev: 0 });
    const stale = await call(doc, "POST", `${v.at}/consultation/complete`, { expectedRev: 0 });
    assert.equal(stale.status, 409); assert.equal(stale.body.code, "DRAFT_CHANGED");
    assert.equal((await call(doc, "POST", `${v.at}/consultation/complete`, { expectedRev: 1 })).body.code, "PRESSURE");
    await ok(nurse, "PUT", `${v.at}/vitals`, { bpSystolic: 120, bpDiastolic: 80 });
    const c = await ok(doc, "POST", `${v.at}/consultation/complete`, { expectedRev: 1 });
    assert.equal(c.doctorId, T.doctor.id, "the doctor of the visit is the one who signed");
  });

  it("shows what the patient is still taking and the next booked visit", async () => {
    const first = await signed({}, { diagnosis: "Fever", items: [{ medicineId: paracetamol, name: "Paracetamol 500 mg", dose: "1 tab", frequency: "1-0-1", durationDays: 5, quantity: 10 }, { name: "Cetirizine", quantity: 1 }] });
    const v = await waiting({ patientId: first.patientId });
    await ok(desk, "POST", "/appointments", { patientId: first.patientId, scheduledAt: new Date(Date.now() + 7 * 86_400_000).toISOString() });
    const r = await ok(doc, "GET", `${v.at}/consultation`);
    assert.deepEqual(r.running.map((x: { name: string; frequency: string }) => [x.name, x.frequency]), [["Paracetamol 500 mg", "1-0-1"]], "one without a length cannot be placed in time");
    assert.equal(r.history[0].items[0].medicineId, paracetamol); assert.ok(r.nextVisit.scheduledAt);
  });
});

describe("going ahead despite an alert", () => {
  it("takes a reason from the list, keeps it by code and in words, and wants words for any other reason", async () => {
    const v = await waiting({ allergies: ["Penicillin"] });
    await ok(doc, "PUT", `${v.at}/consultation`, { diagnosis: "Sore throat", items: [{ medicineId: amoxicillin, name: "Amoxicillin 500 mg", dose: "1 cap", frequency: "1-1-1", durationDays: 5, quantity: 15 }] });
    const no = await call(doc, "POST", `${v.at}/consultation/complete`); assert.equal(no.status, 409);
    const key = no.body.alerts.find((a: { level: string }) => a.level === "STOP").key as string, rest = (no.body.alerts as { key: string; level: string }[]).filter((a) => a.level === "CHECK").map((a) => ({ key: a.key }));
    assert.equal((await call(doc, "POST", `${v.at}/consultation/complete`, { overrides: [{ key, code: "OTHER" }, ...rest] })).status, 409, "another reason has to be written");
    assert.equal((await call(doc, "POST", `${v.at}/consultation/complete`, { overrides: [{ key, code: "BECAUSE" }, ...rest] })).status, 400);
    const c = await ok(doc, "POST", `${v.at}/consultation/complete`, { overrides: [{ key, code: "TOLERATED", reason: "In March" }, ...rest] });
    const kept = c.overrides.find((o: { alertKey: string }) => o.alertKey === key);
    assert.equal(kept.reasonCode, "TOLERATED"); assert.equal(kept.reason, "The patient has taken it before without a reaction: In March");
  });
});

describe("correcting a signed note", () => {
  let note: { items: object[] } & Record<string, unknown>;
  before(() => { note = { complaints: "Cough", diagnosis: "Bronchitis", advice: "Steam", items: [{ medicineId: paracetamol, name: "Paracetamol 500 mg", dose: "1 tab", frequency: "1-0-1", durationDays: 5, quantity: 10 }] }; });

  it("keeps the version before it whole, with who, when and why, and marks the printed copy", async () => {
    const v = await signed({}, note);
    assert.equal((await call(doc, "PUT", `${v.at}/consultation`, { diagnosis: "Asthma" })).status, 409, "a signed note is not a draft any more");
    assert.equal((await call(doc, "POST", `${v.at}/consultation/amend`, { diagnosis: "Asthma", expectedVersion: 1, reason: "x" })).status, 400, "a reason is needed");
    assert.equal((await call(doc, "POST", `${v.at}/consultation/amend`, { diagnosis: "Bronchitis", expectedVersion: 1, reason: "No real change" })).body.code, "NOTHING_CHANGED");
    const before = (await call(doc, "GET", `/consultations/${v.c.id}/prescription.pdf`)).body as Buffer;
    const c = await ok(doc, "POST", `${v.at}/consultation/amend`, { diagnosis: "Asthma", findings: "Wheeze on both sides", expectedVersion: 1, reason: "Wrong diagnosis picked from the list" });
    assert.deepEqual([c.diagnosis, c.findings, c.noteVersion, c.rxVersion, c.rxNo], ["Asthma", "Wheeze on both sides", 2, 1, v.c.rxNo]);
    assert.equal(c.amendments.length, 1);
    assert.deepEqual([c.amendments[0].version, c.amendments[0].reason, c.amendments[0].changed.sort(), c.amendments[0].amendedByName, c.amendments[0].before.diagnosis], [2, "Wrong diagnosis picked from the list", ["diagnosis", "findings"], "Dr deskdoc", "Bronchitis"]);
    const now = (await call(doc, "GET", `/consultations/${v.c.id}/prescription.pdf`)).body as Buffer, old = await call(doc, "GET", `/consultations/${v.c.id}/prescription.pdf?version=1`);
    assert.ok(now.length > before.length, "the paper says that it was corrected"); assert.equal(old.status, 200);
    assert.ok(!(old.body as Buffer).toString("latin1").includes("/XObject"), "a replaced version carries no code to verify it by");
    assert.equal((await call(doc, "GET", `/consultations/${v.c.id}/prescription.pdf?version=3`)).status, 404);
    const seen = (await app.inject({ method: "GET", url: `/public/rx/${T.tenantId}/${v.c.rxCode}` })).json();
    assert.equal(seen.version, 2); assert.ok(seen.correctedAt);
    const h = await ok(doc, "GET", `/patients/${v.patientId}/history`);
    assert.equal(h.events[0].version, 2); assert.equal(h.events[0].amendments[0].before.diagnosis, "Bronchitis");
    await assert.rejects(withTenant(appDb, T.tenantId, (tx) => tx.consultationAmendment.updateMany({ data: { reason: "rewritten" } })), /permission denied/, "what was replaced cannot be rewritten");
  });

  it("is only for the doctor who signed it, and only for the version they were looking at", async () => {
    const v = await signed({}, note), body = { advice: "Steam twice a day", expectedVersion: 1, reason: "Left out how often" };
    assert.equal((await call(doc2, "POST", `${v.at}/consultation/amend`, body)).status, 403);
    assert.equal((await call(nurse, "POST", `${v.at}/consultation/amend`, body)).status, 403);
    const two = await Promise.all([call(doc, "POST", `${v.at}/consultation/amend`, body), call(doc, "POST", `${v.at}/consultation/amend`, { ...body, advice: "Steam at night" })]);
    assert.deepEqual(two.map((r) => r.status).sort(), [200, 409]);
    const open = await waiting(); await ok(doc, "PUT", `${open.at}/consultation`, { diagnosis: "Cold" });
    assert.equal((await call(doc, "POST", `${open.at}/consultation/amend`, body)).body.code, "NOT_SIGNED");
  });

  it("checks changed medicines again, and leaves them alone once the pharmacy has given them", async () => {
    const v = await signed({ allergies: ["Penicillin"] }, note);
    const items = [{ medicineId: amoxicillin, name: "Amoxicillin 500 mg", dose: "1 cap", frequency: "1-1-1", durationDays: 5, quantity: 15 }], body = { items, expectedVersion: 1, reason: "Fever has not settled" };
    const stop = await call(doc, "POST", `${v.at}/consultation/amend`, body);
    assert.equal(stop.status, 409); assert.equal(stop.body.code, "SAFETY_ALERTS");
    assert.equal((await ok(doc, "GET", `${v.at}/consultation`)).consultation.noteVersion, 1, "nothing changes while an alert is open");
    const overrides = (stop.body.alerts as { key: string; level: string }[]).map((a) => ({ key: a.key, ...(a.level === "STOP" ? { code: "NOT_ALLERGY" } : {}) }));
    const c = await ok(doc, "POST", `${v.at}/consultation/amend`, { ...body, overrides });
    assert.deepEqual([c.noteVersion, c.rxVersion, c.items[0].name], [2, 2, "Amoxicillin 500 mg"]); assert.equal(c.overrides.length, 1);
    // Back to paracetamol: the answer given for amoxicillin no longer belongs to the prescription.
    const back = await ok(doc, "POST", `${v.at}/consultation/amend`, { items: note.items, expectedVersion: 2, reason: "Changed back to the first one" });
    assert.equal(back.overrides.length, 0);
    const queue = await ok(pharm, "GET", "/pharmacy/prescriptions"), mine = queue.find((q: { id: string }) => q.id === v.c.id);
    assert.deepEqual(mine.prescriber, []); assert.equal(mine.items[0].name, "Paracetamol 500 mg");
    await inTenant(async (tx) => { const branch = await tx.branch.findFirstOrThrow(); const inv = await tx.invoice.create({ data: { tenantId: T.tenantId, branchId: branch.id, invoiceNo: `X-${Date.now()}`, patientId: v.patientId, status: "PAID", subtotalPaise: 0, totalPaise: 0 } }); await tx.dispense.create({ data: { tenantId: T.tenantId, branchId: branch.id, patientId: v.patientId, consultationId: v.c.id, invoiceId: inv.id, createdBy: T.doctor.id } }); });
    const late = await call(doc, "POST", `${v.at}/consultation/amend`, { items, expectedVersion: 3, reason: "Fever has not settled", overrides });
    assert.equal(late.status, 409); assert.equal(late.body.code, "DISPENSED");
    assert.equal((await ok(doc, "POST", `${v.at}/consultation/amend`, { advice: "Drink water", expectedVersion: 3, reason: "Left out the advice" })).noteVersion, 4, "the note itself can still be corrected");
  });
});

describe("a doctor's own shortcuts", () => {
  it("keeps favourites, sets and templates for one person only", async () => {
    const fav = { kind: "MEDICINE", name: "Paracetamol for fever", body: { medicineId: paracetamol, name: "Paracetamol 500 mg", dose: "1 tab", frequency: "1-1-1", durationDays: 3, quantity: 9 } };
    const { id } = await ok(doc, "POST", "/clinical/shortcuts", fav);
    assert.equal((await call(doc, "POST", "/clinical/shortcuts", fav)).body.code, "NAME_TAKEN");
    await ok(doc, "POST", "/clinical/shortcuts", { kind: "SET", name: "Cold", body: { items: [fav.body, { name: "Steam capsules", quantity: 10 }] } });
    await ok(doc, "POST", "/clinical/shortcuts", { kind: "NOTE", name: "Fever", body: { complaints: "Fever since __ days", followUpDays: 3 } });
    assert.equal((await call(doc, "POST", "/clinical/shortcuts", { kind: "NOTE", name: "Empty", body: {} })).status, 400);
    assert.equal((await call(doc, "POST", "/clinical/shortcuts", { kind: "SET", name: "Nothing", body: { items: [] } })).status, 400);
    const mine = await ok(doc, "GET", "/clinical/shortcuts");
    assert.deepEqual(mine.shortcuts.map((s: { kind: string; name: string }) => `${s.kind} ${s.name}`), ["SET Cold", "NOTE Fever", "MEDICINE Paracetamol for fever"]);
    assert.equal(mine.shortcuts[2].body.form, "TABLET");
    assert.ok(mine.often.some((o: { times: number; item: { name: string } }) => o.item.name === "Paracetamol 500 mg" && o.times >= 1), "what they often write is offered without setting anything up");
    assert.deepEqual((await ok(doc2, "GET", "/clinical/shortcuts")).shortcuts, []);
    assert.equal((await call(doc2, "PUT", `/clinical/shortcuts/${id}`, fav)).status, 404); assert.equal((await call(doc2, "DELETE", `/clinical/shortcuts/${id}`)).status, 404);
    assert.equal((await call(nurse, "GET", "/clinical/shortcuts")).status, 403);
    await ok(doc, "PUT", `/clinical/shortcuts/${id}`, { ...fav, name: "PCM" }); await ok(doc, "DELETE", `/clinical/shortcuts/${id}`);
    assert.equal((await ok(doc, "GET", "/clinical/shortcuts")).shortcuts.length, 2);
  });

  it("still offers a medicine that has left the list, by its name", async () => {
    const m = (await ok(owner, "POST", "/medicines", { name: "Oldname", form: "TABLET", pricePaise: 100, taxStatus: "EXEMPT" })).id;
    await ok(doc2, "POST", "/clinical/shortcuts", { kind: "MEDICINE", name: "Old", body: { medicineId: m, name: "Oldname", quantity: 1 } });
    await inTenant((tx) => tx.medicine.update({ where: { id: m }, data: { active: false } }));
    assert.deepEqual((await ok(doc2, "GET", "/clinical/shortcuts")).shortcuts[0].body, { name: "Oldname", quantity: 1, medicineId: null, form: null, unitLabel: null });
  });
});

describe("video visits", () => {
  it("says so when there is no video server, and carries on by phone", async () => {
    const v = await waiting({ channel: "TELE" }), had = process.env["TELE_BASE_URL"];
    delete process.env["TELE_BASE_URL"];
    try {
      assert.deepEqual(await ok(doc, "GET", "/tele/service"), { video: "NONE" });
      assert.equal((await ok(doc, "GET", `${v.at}/tele`)).video, "NONE");
      const no = await call(doc, "POST", `${v.at}/tele/start`); assert.equal(no.status, 409); assert.equal(no.body.code, "VIDEO_NOT_SET_UP");
      assert.equal((await inTenant((tx) => tx.appointment.findUniqueOrThrow({ where: { id: v.id } }))).status, "SCHEDULED", "nothing has started");
      const { phone } = await inTenant((tx) => tx.patient.findUniqueOrThrow({ where: { id: v.patientId } })), tok = await patientToken(app, phone!);
      await app.inject({ method: "POST", url: `/patient/hospitals/${T.tenantId}/join`, headers: auth(tok), payload: {} });
      assert.equal((await app.inject({ method: "POST", url: `/patient/appointments/${T.tenantId}/${v.id}/tele/join`, headers: auth(tok) })).json().code, "VIDEO_NOT_SET_UP");
      const call1 = await ok(doc, "POST", `${v.at}/tele/start`, { by: "PHONE" });
      assert.equal(call1.url, null); assert.equal(call1.status, "LIVE");
      assert.equal(await inTenant((tx) => tx.message.count({ where: { patientId: v.patientId, template: "TELE_READY" } })), 0, "nobody is told to open a room that is not there");
      const s = await ok(doc, "GET", `${v.at}/tele`); assert.equal(s.session.mode, "PHONE"); assert.equal(s.phone, phone);
      await ok(doc, "PUT", `${v.at}/consultation`, { diagnosis: "Cold" });
      await ok(doc, "POST", `${v.at}/consultation/complete`);
      assert.equal((await ok(doc, "GET", `${v.at}/tele`)).session.status, "ENDED", "a signed visit has no call left open");
    } finally { process.env["TELE_BASE_URL"] = had; }
  });
});

describe("files taken out of a record", () => {
  it("are listed with who and why for the people who answer for the records, and can be put back", async () => {
    const p = (await waiting()).patientId, b = "----t";
    const send = async () => app.inject({ method: "POST", url: `/patients/${p}/documents`, headers: { ...auth(nurse), "content-type": `multipart/form-data; boundary=${b}` }, payload: Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 made up\r\n--${b}--\r\n`) });
    const id = (await send()).json().id as string;
    await ok(nurse, "DELETE", `/documents/${id}`, { reason: "Belongs to another patient" });
    assert.equal((await call(nurse, "GET", "/documents/removed")).status, 403); assert.equal((await call(nurse, "GET", `/documents/${id}/file`)).status, 404); assert.equal((await call(nurse, "POST", `/documents/${id}/restore`)).status, 403);
    const row = (await ok(owner, "GET", "/documents/removed")).find((d: { id: string }) => d.id === id);
    assert.deepEqual([row.removedReason, row.removedByName], ["Belongs to another patient", "Desk NURSE"]);
    assert.equal((await call(owner, "GET", `/documents/${id}/file`)).status, 200);
    await ok(owner, "POST", `/documents/${id}/restore`);
    assert.equal((await call(nurse, "GET", `/documents/${id}/file`)).status, 200);
    assert.equal((await call(owner, "POST", `/documents/${id}/restore`)).status, 404);
    await ok(nurse, "DELETE", `/documents/${id}`, { reason: "Wrong again" }); await send();
    assert.equal((await call(owner, "POST", `/documents/${id}/restore`)).body.code, "THERE_AGAIN");
  });
});

describe("the laboratory's worklist", () => {
  it("shows the last released value of the same test, finds orders, and counts what is late", async () => {
    const hb = (await ok(owner, "POST", "/lab/tests", { name: "Haemoglobin desk", code: "HBDESK", pricePaise: 10_000, unit: "g/dL", refLow: 12, refHigh: 16, critLow: 5, turnaroundHours: 2 })).id;
    const v = await waiting(), was = await ok(desk, "GET", "/lab/stats");
    const run = async (value: number, release: boolean) => {
      const o = await ok(tech, "POST", "/lab/orders", { patientId: v.patientId, testIds: [hb], payment: { method: "CASH" } });
      await ok(tech, "POST", `/lab/orders/${o.id}/collect`, { sampleBarcode: `TUBE-${value * 10}` });
      if (release) { await ok(tech, "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items[0].id, resultValue: value }] }); await ok(path, "POST", `/lab/orders/${o.id}/release`, {}); }
      return o;
    };
    const first = await run(11.2, true), second = await run(10.4, false);
    const prev = await ok(tech, "GET", `/lab/orders/${second.id}/previous`);
    assert.deepEqual([prev[0].itemId, prev[0].value, prev[0].flag, prev[0].orderNo], [second.items[0].id, "11.2", "LOW", first.orderNo]);
    assert.deepEqual(await ok(tech, "GET", `/lab/orders/${first.id}/previous`), [], "a later result is not a previous one");
    assert.equal((await call(desk, "GET", `/lab/orders/${second.id}/previous`)).status, 403, "values are not for the front desk");
    assert.deepEqual((await ok(tech, "GET", "/lab/orders?q=tube-104")).map((o: { id: string }) => o.id), [second.id]);
    assert.equal((await ok(tech, "GET", `/lab/orders?q=${encodeURIComponent(first.orderNo)}&status=RELEASED`))[0].id, first.id);
    assert.equal((await ok(tech, "GET", `/lab/orders/${second.id}`)).items[0].test.turnaroundHours, 2);
    await inTenant((tx) => tx.labOrder.update({ where: { id: second.id }, data: { collectedAt: new Date(Date.now() - 3 * 3_600_000) } }));
    const s = await ok(tech, "GET", "/lab/stats");
    assert.deepEqual([s.late - was.late, s.releasedToday - was.releasedToday, s.releasedWeek - was.releasedWeek, s.onTimeWeek - was.onTimeWeek], [1, 1, 1, 1]);
  });

  it("ties a tube to one patient and finds its order by the number on it", async () => {
    const test = (await ok(owner, "POST", "/lab/tests", { name: "Sodium desk", code: "NADESK", pricePaise: 10_000, unit: "mmol/L", refLow: 135, refHigh: 145 })).id;
    const order = async (patientId: string) => ok(tech, "POST", "/lab/orders", { patientId, testIds: [test], payment: { method: "CASH" } });
    const a = await waiting(), b = await waiting(), one = await order(a.patientId), again = await order(a.patientId), other = await order(b.patientId);
    assert.equal((await call(tech, "POST", `/lab/orders/${other.id}/collect`, { sampleBarcode: one.orderNo.toLowerCase() })).body.code, "TUBE_IN_USE", "another order's label");
    assert.equal((await ok(tech, "POST", `/lab/orders/${one.id}/collect`, { sampleBarcode: "Vac-77120" })).sampleBarcode, "Vac-77120");
    assert.equal((await call(tech, "POST", `/lab/orders/${other.id}/collect`, { sampleBarcode: "VAC-77120" })).body.code, "TUBE_IN_USE", "a tube in use for someone else");
    await ok(tech, "POST", `/lab/orders/${again.id}/collect`, { sampleBarcode: "VAC-77120" }); // two orders of one patient may share a tube
    assert.equal((await ok(tech, "POST", `/lab/orders/${other.id}/collect`, { sampleBarcode: other.orderNo })).sampleBarcode, null, "its own label is not a second number");
    const look = async (code: string) => (await ok(tech, "POST", "/scan", { code, action: "look" }));
    assert.equal((await look("vac-77120")).order.id, again.id);
    assert.equal((await look("VAC-00000")).outcome, "NOT_FOUND");
  });
});
