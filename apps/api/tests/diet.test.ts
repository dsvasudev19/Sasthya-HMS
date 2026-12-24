import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { admin, appDb, cleanupTenant, makeApp } from "./helpers";
import { day, moduleHospital, type App, type Hospital } from "./moduleKit";

let app: App, h: Hospital, wardId = "", normal = "", soft = "", beds: string[] = [];
before(async () => {
  app = await makeApp();
  h = await moduleHospital(app, "diet", { boss: "OWNER", doctor: "DOCTOR", nurse: "NURSE", dietitian: "DIETITIAN", kitchen: "KITCHEN", desk: "RECEPTIONIST" });
  wardId = (await h.ok("boss", "POST", "/ipd/wards", { name: "Diet ward", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 6 })).id;
  beds = (await h.inTenant((tx) => tx.bed.findMany({ where: { wardId }, orderBy: { code: "asc" } }))).map((b) => b.id);
  const types = await h.ok("dietitian", "POST", "/diet/types", { common: true });
  normal = types.find((t: { code: string }) => t.code === "NORMAL").id; soft = types.find((t: { code: string }) => t.code === "SOFT").id;
});
after(async () => { await cleanupTenant(h.T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });
const admitted = async (name: string, allergies: string[] = []) => { const p = await h.ok("desk", "POST", "/patients", { fullName: name }); if (allergies.length) await h.inTenant((tx) => tx.patient.update({ where: { id: p.id }, data: { allergies, allergyStatus: "RECORDED" } })); return (await h.ok("doctor", "POST", "/ipd/admissions", { patientId: p.id, bedId: beds.shift(), doctorId: h.people.doctor!.id, reason: "Observation" })).id as string; };
const round = (who = "kitchen", meal = "DINNER", date = day(1)) => h.ok(who, "GET", `/diet/round?date=${date}&meal=${meal}`);
const tray = async (id: string, meal = "DINNER", date = day(1)) => (await round("kitchen", meal, date)).trays.find((t: { admissionId: string }) => t.admissionId === id);
const open = (id: string) => h.inTenant((tx) => tx.dietOrder.count({ where: { admissionId: id, stoppedAt: null } }));

describe("diet orders", () => {
  it("only those who may order do, the kitchen sees the round and nothing more, and it is off without the module", async () => {
    const a = await admitted("Role Person");
    await h.no(403, "PERMISSION", "kitchen", "POST", `/diet/admissions/${a}/orders`, { kind: "DIET", dietTypeId: normal }); await h.no(403, "PERMISSION", "desk", "GET", "/diet/round"); await h.no(403, "PERMISSION", "kitchen", "GET", `/diet/admissions/${a}`);
    await h.switchTo("diet", false); await h.no(403, "DISABLED", "dietitian", "POST", "/diet/types", { name: "Keto" }); await h.switchTo("diet", true);
    assert.equal((await h.ok("dietitian", "POST", "/diet/types", { common: true })).length, 10, "adding the usual list twice changes nothing"); await h.no(409, null, "dietitian", "POST", "/diet/types", { name: "soft" });
  });
  it("a new order takes over from the old one, also when two people order at once", async () => {
    const a = await admitted("Change Person");
    assert.equal((await tray(a)).kind, "NONE"); await h.no(409, "NO_ORDER", "kitchen", "POST", `/diet/admissions/${a}/servings`, { meal: "LUNCH", status: "DELIVERED" });
    await h.ok("dietitian", "POST", `/diet/admissions/${a}/orders`, { kind: "DIET", dietTypeId: normal, restrictions: ["No onion"] }); assert.deepEqual([(await tray(a)).diet, (await tray(a)).restrictions], ["Normal", ["No onion"]]);
    const both = await Promise.all([normal, soft].map((dietTypeId) => h.call("doctor", "POST", `/diet/admissions/${a}/orders`, { kind: "DIET", dietTypeId }))); assert.deepEqual(both.map((r) => r.status), [201, 201]); assert.equal(await open(a), 1);
    const o = (await h.ok("dietitian", "GET", `/diet/admissions/${a}`)).orders; assert.equal(o.filter((x: { state: string }) => x.state === "NOW").length, 1); assert.equal(o.length, 3);
  });
  it("an order planned for later leaves today's as it is", async () => {
    const a = await admitted("Planned Person"); await h.ok("doctor", "POST", `/diet/admissions/${a}/orders`, { kind: "DIET", dietTypeId: normal });
    await h.no(400, /why nothing/, "doctor", "POST", `/diet/admissions/${a}/orders`, { kind: "NBM" });
    await h.ok("doctor", "POST", `/diet/admissions/${a}/orders`, { kind: "NBM", instructions: "Operation in the morning", startsAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal((await tray(a, "DINNER", day(0)))?.kind ?? "DIET", "DIET"); assert.equal((await tray(a, "DINNER", day(2))).kind, "NBM"); assert.deepEqual((await h.ok("nurse", "GET", "/diet/nbm")).filter((x: { admissionId: string }) => x.admissionId === a), []);
  });
  it("nothing by mouth stops a tray that is already on its way", async () => {
    const a = await admitted("Theatre Person", ["Peanuts"]); await h.ok("doctor", "POST", `/diet/admissions/${a}/orders`, { kind: "DIET", dietTypeId: soft });
    const now = (await h.ok("kitchen", "GET", "/diet/round")).meal.key; assert.deepEqual((await tray(a)).allergies, ["Peanuts"]);
    await h.ok("nurse", "POST", `/diet/admissions/${a}/orders`, { kind: "NBM", instructions: "Going to theatre" });
    await h.no(409, "NBM", "kitchen", "POST", `/diet/admissions/${a}/servings`, { meal: now, status: "DELIVERED" }); await h.ok("kitchen", "POST", `/diet/admissions/${a}/servings`, { meal: now, status: "HELD", note: "Nothing by mouth" });
    assert.ok((await h.ok("nurse", "GET", "/diet/nbm")).some((x: { admissionId: string }) => x.admissionId === a));
    const o = (await h.ok("nurse", "GET", `/diet/admissions/${a}`)).orders[0]; await h.ok("doctor", "POST", `/diet/orders/${o.id}/stop`, { reason: "Back from theatre" }); await h.no(409, null, "doctor", "POST", `/diet/orders/${o.id}/stop`, { reason: "Again" });
  });
});
describe("the round", () => {
  it("counts what to cook, and what was eaten or refused, once per meal", async () => {
    const a = await admitted("Eating Person"), meal = (await h.ok("kitchen", "GET", "/diet/round")).meal.key, base = await round("kitchen", meal, day(0)), n = (r: { kitchen: { diet: string; trays: number }[] }) => r.kitchen.find((k) => k.diet === "Soft")?.trays ?? 0;
    await h.ok("dietitian", "POST", `/diet/admissions/${a}/orders`, { kind: "DIET", dietTypeId: soft }); const r = await round("kitchen", meal, day(0)); assert.equal(n(r), n(base) + 1); assert.equal(r.kitchen.reduce((x: number, k: { trays: number }) => x + k.trays, 0), r.toCook); assert.equal(r.toCook + r.nbm + r.noOrder, r.trays.length);
    await h.no(400, /why it was not eaten/, "kitchen", "POST", `/diet/admissions/${a}/servings`, { meal, status: "REFUSED" });
    await h.ok("kitchen", "POST", `/diet/admissions/${a}/servings`, { meal, status: "DELIVERED" }); await h.ok("kitchen", "POST", `/diet/admissions/${a}/servings`, { meal, status: "REFUSED", note: "Nausea" });
    assert.equal(await h.inTenant((tx) => tx.dietServing.count({ where: { admissionId: a } })), 1); assert.equal((await round("kitchen", meal, day(0))).done, base.done + 1);
    await h.no(400, null, "kitchen", "POST", `/diet/admissions/${a}/servings`, { meal, status: "DELIVERED", date: day(1) }); await h.no(409, null, "kitchen", "POST", `/diet/admissions/${a}/servings`, { meal, status: "DELIVERED", date: day(-3) }); await h.no(404, null, "kitchen", "POST", `/diet/admissions/${a}/servings`, { meal: "SUPPER", status: "DELIVERED" });
  });
  it("the round names no diagnosis", async () => { assert.doesNotMatch(JSON.stringify(await round()), /Observation|reason/); });
});
