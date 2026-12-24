import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { istDate, WASTE_CATEGORIES } from "@hms/contracts";
import { admin, appDb, cleanupTenant } from "./helpers";
import { day, plantHospital } from "./plantKit";

let h: Awaited<ReturnType<typeof plantHospital>>;
before(async () => { h = await plantHospital("waste"); });
after(async () => { await cleanupTenant(h.T); await h.app.close(); await admin.$disconnect(); await appDb.$disconnect(); });
const bag = (category: string, grams: number, extra: object = {}) => h.call(h.nurse.token, "POST", "/waste/bags", { category, area: "Ward 1", grams, ...extra });
const year = Number(istDate().slice(0, 4));

describe("biomedical waste", () => {
  it("has the four colours of the rules and their categories", () => {
    const by = (c: string) => Object.values(WASTE_CATEGORIES).filter((x) => x.colour === c).length;
    assert.deepEqual([by("YELLOW"), by("RED"), by("WHITE"), by("BLUE")], [8, 1, 1, 2]);
  });

  it("keeps the day's register by colour, takes each barcode once, and strikes out instead of deleting", async () => {
    const a = await bag("YELLOW_C", 2500), b = await bag("RED", 1200, { bagNo: "cb 001 77" }), c = await bag("WHITE", 300);
    assert.deepEqual([a.status, a.body.colour, b.body.bagNo], [201, "YELLOW", "CB00177"]);
    assert.equal((await bag("RED", 900, { bagNo: "CB00177" })).body.code, "BAG_USED");
    assert.equal((await bag("RED", 0)).status, 400); assert.equal((await bag("PINK", 10)).status, 400);
    assert.equal((await bag("RED", 100, { collectedAt: new Date(Date.now() + 3_600_000).toISOString() })).status, 400);
    await h.ok(h.nurse.token, "POST", `/waste/bags/${c.body.id}/strike-out`, { reason: "Wrong weight" });
    const d = await h.ok(h.nurse.token, "GET", "/waste/bags");
    assert.deepEqual([d.bags.length, d.totals.YELLOW.grams, d.totals.RED.bags, d.totals.WHITE.grams], [3, 2500, 1, 0]);
    assert.equal((await h.call(h.nurse.token, "GET", `/waste/bags/${a.body.id}/label.pdf`)).raw.subarray(0, 5).toString(), "%PDF-");
    await assert.rejects(appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${h.T.tenantId}, true)`; await tx.wasteBag.update({ where: { id: a.body.id }, data: { grams: 1 } }); }), /permission denied/, "a weight in the register is never rewritten");
  });

  it("points out soiled waste kept over 48 hours, and hands over each bag once", async () => {
    const old = new Date(Date.now() - 50 * 3_600_000).toISOString();
    const y = (await bag("YELLOW_A", 800, { collectedAt: old })).body, r = (await bag("RED", 700, { collectedAt: old })).body, g = (await bag("GENERAL", 5000)).body;
    const w = await h.ok(h.nurse.token, "GET", "/waste/waiting");
    assert.deepEqual([w.late, w.bags.find((b: { id: string }) => b.id === y.id).late, w.bags.find((b: { id: string }) => b.id === r.id).late], [1, true, false]);
    const give = (bagIds: string[]) => h.call(h.nurse.token, "POST", "/waste/handovers", { bagIds, facility: "City Treatment", vehicleNo: "KA01AB1234", receiptNo: "R-1", facilityGrams: 1450 });
    assert.equal((await give([y.id, g.id])).body.code, "BAGS_CHANGED", "general waste does not go with it");
    const both = await Promise.all([give([y.id, r.id]), give([y.id, r.id])]);
    assert.deepEqual(both.map((x) => x.status).sort(), [201, 409]);
    assert.equal((await h.call(h.nurse.token, "POST", `/waste/bags/${y.id}/strike-out`, { reason: "Mistake" })).status, 409, "what has gone stays in the register");
    const [first] = await h.ok(h.nurse.token, "GET", "/waste/handovers");
    assert.deepEqual([first.bags, first.grams, first.facilityGrams, first.totals.YELLOW.grams], [2, 1500, 1450, 800]);
  });

  it("treats a fire as major whatever the form says, and counts needle-stick injuries without names", async () => {
    const acc = (b: object) => h.call(h.nurse.token, "POST", "/waste/accidents", { happenedAt: new Date(Date.now() - 60_000).toISOString(), area: "Storeroom", sequence: "Bags caught fire", ...b });
    const f = await acc({ kind: "FIRE", major: false, affected: 1 }); assert.equal(f.body.major, true);
    assert.equal((await acc({ kind: "SPILL", affected: 0, deaths: 1 })).status, 400);
    assert.equal((await acc({ kind: "SPILL", sequence: "Bag tore" })).body.major, false);
    const task = await h.raw((tx) => tx.task.findFirstOrThrow({ where: { title: { startsWith: `Report ${f.body.accidentNo}` } } }));
    assert.equal(task.dueAt!.getTime() - new Date(f.body.happenedAt).getTime(), 86_400_000, "in writing within 24 hours");
    assert.ok((await h.ok(h.nurse.token, "GET", "/waste/accidents")).find((a: { id: string }) => a.id === f.body.id).reportBy);
    await h.ok(h.nurse.token, "PATCH", `/waste/accidents/${f.body.id}`, { authorityToldAt: new Date().toISOString(), authorityReference: "SPCB/9", prevention: "Extinguisher moved" });
    const put = (count: number) => h.ok(h.nurse.token, "PUT", "/waste/needle-sticks", { month: istDate().slice(0, 7), area: "Ward 1", count });
    await put(3); await put(2);
    const n = await h.ok(h.nurse.token, "GET", "/waste/needle-sticks"); assert.deepEqual([n.total, n.rows.length], [2, 1], "entered again, it is corrected");
    const cols = (await admin.$queryRaw<{ c: string }[]>`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'hms' AND table_name IN ('needle_stick_counts', 'waste_accidents')`).map((x) => x.c);
    assert.ok(!cols.some((c) => /name|staff|person|patient/.test(c)), "there is no place to write who it was");
  });

  it("adds up the month and the annual report from the same rows", async () => {
    const s = await h.ok(h.nurse.token, "GET", `/waste/summary?month=${day(0).slice(0, 7)}`), a = await h.ok(h.nurse.token, "GET", `/waste/annual?year=${year}`);
    assert.equal(s.days.reduce((t: number, d: { totals: Record<string, { grams: number }> }) => t + Object.values(d.totals).reduce((x, c) => x + c.grams, 0), 0), Object.values(s.totals as Record<string, { grams: number }>).reduce((x, c) => x + c.grams, 0));
    const red = a.waste.find((w: { colour: string }) => w.colour === "RED");
    assert.equal(red.grams, await h.raw(async (tx) => (await tx.wasteBag.aggregate({ where: { colour: "RED", voidedAt: null, collectedAt: { gte: new Date(`${year}-01-01T00:00:00+05:30`) } }, _sum: { grams: true } }))._sum.grams));
    assert.equal(red.monthlyAverageGrams, Math.round(red.grams / a.monthsCounted));
    assert.ok(a.monthsCounted >= 1 && a.monthsCounted <= 2, "months before the register started are not averaged in");
    assert.deepEqual([a.dueBy, a.accidents.total, a.accidents.major, a.accidents.affected, a.needleSticks], [`${year + 1}-06-30`, 2, 1, 1, 2]);
    await h.ok(h.nurse.token, "PUT", "/waste/settings", { authorisationNo: "BMW/12", beds: 30, facility: "City Treatment" });
    assert.ok(((await h.call(h.nurse.token, "GET", `/waste/export/annual?year=${year}`)).body as string).includes("BMW/12"));
    for (const sheet of ["register", "handovers", "accidents"]) assert.equal((await h.call(h.nurse.token, "GET", `/waste/export/${sheet}`)).status, 200, sheet);
    assert.ok(((await h.call(h.nurse.token, "GET", "/waste/export/register")).body as string).includes("Wrong weight"), "struck-out rows stay in the register");
  });
});
