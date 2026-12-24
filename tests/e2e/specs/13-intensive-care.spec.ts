import { expect, test, type Page } from "@playwright/test";
import { apiAs, at, hospital, look, noTroubles, ok, open } from "../pages/kit";

// Intensive care, a module the operator switches on: the board, every part of the chart and the set-up, on a desk screen and on a tablet.
test.describe.serial("intensive care", () => {
  const h = hospital("icu"), patient = h.patients[0];
  let doctor: Page, owner: Page, stay: string;
  const sizes = [1440, 820] as const;
  const fits = async (page: Page, name: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} is wider than the screen by`).toBeLessThanOrEqual(1);
  test.beforeAll(async ({ browser }) => {
    const boss = await apiAs(h.people.OWNER), nurse = await apiAs(h.people.NURSE), dr = await apiAs(h.people.DOCTOR);
    await ok(boss("POST", "/ipd/wards", { name: "ICU", kind: "ICU", dailyRatePaise: 800_000, bedCount: 2, bedPrefix: "ICU" }));
    const board = await ok(boss("GET", "/icu/board")), bed = board.beds[0].id;
    stay = (await ok(boss("POST", "/ipd/admissions", { patientId: patient.id, bedId: bed, doctorId: h.people.DOCTOR.id, reason: "Septic shock" }))).id;
    await ok(nurse("POST", `/ipd/admissions/${stay}/notes`, { kind: "VITALS", vitals: { systolic: 84, diastolic: 42, pulse: 118, respRate: 26, spo2: 93, temperatureC: 38.6 } }));
    await ok(nurse("POST", `/icu/admissions/${stay}/readings`, { values: { cvp: 8, lactate: 3.1 } }));
    const order = await ok(dr("POST", `/ipd/admissions/${stay}/medicines`, { name: "Noradrenaline", dose: "0.05 to 0.2 mcg/kg/min", route: "IV", kind: "INFUSION" }));
    await ok(nurse("POST", `/icu/admissions/${stay}/infusions`, { orderId: order.id, amount: 4, amountUnit: "mg", volumeMl: 50, doseUnit: "MCG_KG_MIN", weightKg: 60, rateMlH: 4 }));
    await ok(nurse("POST", `/icu/admissions/${stay}/ventilation`, { kind: "NIV" }));
    await ok(nurse("POST", `/icu/admissions/${stay}/lines`, { kind: "CENTRAL_LINE", site: "Right neck" }));
    await ok(boss("POST", "/icu/bundles", { name: "Lines", items: ["Hub cleaned"] }));
    await ok(dr("POST", `/icu/admissions/${stay}/goals`, { goals: ["Mean pressure above 65"] }));
    [doctor, owner] = [await at(browser, h, "DOCTOR"), await at(browser, h, "OWNER")];
  });
  test.afterAll(async () => { await doctor.context().close(); await owner.context().close(); noTroubles(); });

  for (const width of sizes) test(`shows the board, the chart and the set-up at ${width}`, async () => {
    for (const p of [doctor, owner]) await p.setViewportSize({ width, height: 900 });
    await open(doctor, "/icu", "Intensive care");
    await expect(doctor.getByRole("link", { name: new RegExp(patient.fullName) })).toBeVisible();
    await look(doctor, `board, ${width}`); await fits(doctor, "the board");
    for (const [tab, name, shows] of [["chart", "Hourly chart", /CVP/i], ["infusions", "Infusions", /noradrenaline/i], ["lines", "Lines and ventilator", /right neck/i], ["checks", "Checklists", /lines/i], ["goals", "Goals and round", /mean pressure above 65/i], ["limits", "Limits and alerts", /limits for this patient/i], ["score", "SOFA score", /of 24/i], ["medicines", "Medicines", /noradrenaline/i], ["handover", "Handover", /handover/i]] as const) {
      await open(doctor, `/icu/${stay}${tab === "chart" ? "" : `?tab=${tab}`}`, new RegExp(patient.fullName));
      await expect(doctor.getByRole("main").getByText(shows).filter({ visible: true }).first(), name).toBeVisible();
      await look(doctor, `${name}, ${width}`); await fits(doctor, name);
    }
    await open(owner, "/icu?view=setup", "Intensive care");
    await expect(owner.getByRole("heading", { name: "Monitors and ventilators" })).toBeVisible();
    await look(owner, `set-up, ${width}`); await fits(owner, "the set-up");
  });
});
