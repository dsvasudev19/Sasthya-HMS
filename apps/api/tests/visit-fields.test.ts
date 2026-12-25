// Fields a hospital adds to the visit note: checked, kept with the note as they were, corrected with it, printed, and their numbers over time.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { admin, appDb, cleanupTenant, makeApp, noKnownAllergies } from "./helpers";
import { moduleHospital, type App, type Hospital } from "./moduleKit";

let app: App, h: Hospital, patientId = ""; const f: Record<string, string> = {};
const field = async (key: string, more: object) => { f[key] = (await h.ok("owner", "POST", "/clinical/fields", { specialty: "Obstetrics", label: key, ...more })).id; };
const visit = async () => { const v = (await h.ok("owner", "POST", "/appointments", { patientId, doctorId: h.people.doctor!.id, scheduledAt: new Date(Date.now() + 3_600_000).toISOString() })).id as string; await h.inTenant((tx) => tx.appointment.update({ where: { id: v }, data: { status: "CHECKED_IN", checkedInAt: new Date() } })); return `/appointments/${v}/consultation`; };
before(async () => {
  app = await makeApp(); h = await moduleHospital(app, "fields", { owner: "OWNER", doctor: "DOCTOR", nurse: "NURSE" }, []);
  patientId = (await h.ok("owner", "POST", "/patients", { fullName: "Field Person" })).id; await noKnownAllergies(h.T, { id: patientId });
  await field("Fundal height", { kind: "NUMBER", unit: "cm", min: 5, max: 50 }); await field("Presentation", { kind: "CHOICE", options: ["Head", "Breech"], position: 1 }); await field("Last period", { kind: "DATE", position: 2 }); await field("Remark", { kind: "TEXT", position: 3 });
});
after(async () => { await cleanupTenant(h.T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("fields of a speciality", () => {
  it("take only answers that fit, and keep what is not sent", async () => {
    const at = await visit(), put = (extra: object) => h.call("doctor", "PUT", at, { extra });
    for (const bad of [{ [f["Fundal height"]!]: 500 }, { [f["Fundal height"]!]: "24" }, { [f["Presentation"]!]: "Sideways" }, { [f["Last period"]!]: "2026-02-30" }, { [patientId]: "x" }]) assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
    await h.ok("doctor", "PUT", at, { extra: { [f["Remark"]!]: "Fine", [f["Fundal height"]!]: 24 } }); const c = await h.ok("doctor", "PUT", at, { extra: { [f["Presentation"]!]: "Head", [f["Remark"]!]: null } });
    assert.deepEqual(c.extra.map((e: { label: string; value: unknown; unit: string | null }) => [e.label, e.value, e.unit]), [["Fundal height", 24, "cm"], ["Presentation", "Head", null]]);
    await h.ok("doctor", "PUT", at, { diagnosis: "Pregnancy" }); await h.ok("doctor", "POST", `${at}/complete`, {});
  });
  it("stay in a signed note as they were, and a correction keeps the version before", async () => {
    const at = await visit(); await h.ok("doctor", "PUT", at, { diagnosis: "Pregnancy", extra: { [f["Fundal height"]!]: 28 } }); const c = await h.ok("doctor", "POST", `${at}/complete`, {});
    await h.ok("owner", "PATCH", `/clinical/fields/${f["Fundal height"]}`, { label: "Height of fundus", active: false }); assert.equal((await h.ok("doctor", "GET", at)).consultation.extra[0].label, "Fundal height");
    await h.no(400, "NOTHING_CHANGED", "doctor", "POST", `${at}/amend`, { extra: { [f["Fundal height"]!]: 28 }, reason: "Typing mistake", expectedVersion: 1 });
    await h.ok("owner", "PATCH", `/clinical/fields/${f["Fundal height"]}`, { active: true }); const after = await h.ok("doctor", "POST", `${at}/amend`, { extra: { [f["Fundal height"]!]: 27 }, reason: "Typing mistake", expectedVersion: 1 });
    assert.deepEqual([after.amendments[0].changed, after.amendments[0].before.extra[0].value, after.extra[0].value], [["extra"], 28, 27]);
    for (const v of [1, 2]) assert.equal((await h.call("doctor", "GET", `/consultations/${c.id}/prescription.pdf?version=${v}`)).status, 200);
    const [line] = await h.ok("doctor", "GET", `/patients/${patientId}/visit-fields`); assert.deepEqual(line.points.map((p: { value: number }) => p.value), [24, 27]);
  });
  it("are set up by whoever manages the doctors", async () => {
    await h.no(403, null, "doctor", "POST", "/clinical/fields", { specialty: "ENT", label: "Ear", kind: "TEXT" }); await h.no(409, "FIELD_TAKEN", "owner", "POST", "/clinical/fields", { specialty: "Obstetrics", label: "Remark", kind: "TEXT" }); await h.no(400, null, "owner", "POST", "/clinical/fields", { specialty: "ENT", label: "Ear", kind: "CHOICE", options: ["Left"] });
    assert.equal((await h.ok("nurse", "GET", "/clinical/fields")).length, 4);
  });
});
