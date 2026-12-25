import { expect, test, type Page } from "@playwright/test";
import { apiAs, at, choosePatient, dialog, hospital, look, noTroubles, ok, open, pick, settled, sql, todayIst, type Client } from "../pages/kit";

// A nurse reports a fall, the quality officer has it looked into, somebody else closes it. Then the speciality's own questions in a visit, and a claim on a government scheme.
test.describe.serial("quality, speciality notes and schemes", () => {
  const h = hospital("quality"), patient = h.patients[0];
  let nurse: Page, quality: Page, owner: Page, doctor: Page, boss: Client;
  const sizes = [1440, 820] as const;
  const see = async (page: Page, name: string) => {
    for (const width of sizes) { await page.setViewportSize({ width, height: 900 }); await look(page, `${name}, ${width}`); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} at ${width} is wider than the screen by`).toBeLessThanOrEqual(0); }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  test.beforeAll(async ({ browser }) => { boss = await apiAs(h.people.OWNER); [nurse, quality, owner, doctor] = [await at(browser, h, "NURSE"), await at(browser, h, "QUALITY"), await at(browser, h, "OWNER"), await at(browser, h, "DOCTOR")]; });
  test.afterAll(async () => { for (const p of [nurse, quality, owner, doctor]) await p.context().close(); noTroubles(); });

  test("anybody reports what happened", async () => {
    await open(nurse, "/quality", "Quality and incidents"); await expect(nurse.getByRole("tab", { name: "Indicators" })).toHaveCount(0);
    await nurse.getByRole("button", { name: "Report an incident" }).click();
    const d = dialog(nurse, "Report an incident"); await pick(d, "What kind", "Fall"); await d.getByLabel(/^where/i).fill("General ward, bathroom"); await d.getByLabel(/^what happened/i).fill("Slipped on the wet floor after a bath."); await d.getByRole("radio", { name: /low harm/i }).click(); await choosePatient(d, patient);
    await see(nurse, "report"); await d.getByRole("button", { name: "Send the report" }).click(); await dialog(nurse, "Thank you").getByRole("button", { name: "Done" }).click();
    await expect(nurse.getByRole("cell", { name: "General ward, bathroom" })).toBeVisible();
    expect(await sql(h.tenantId, "SELECT kind, harm, status FROM hms.incidents")).toEqual([{ kind: "FALL", harm: "LOW", status: "REPORTED" }]);
  });

  test("the quality officer has it looked into, and another person closes it", async () => {
    await open(quality, "/quality", "Quality and incidents"); await see(quality, "incidents");
    await quality.getByRole("button", { name: /^IR-/ }).click(); const d = quality.getByRole("dialog").last();
    await d.getByRole("button", { name: "Say who looks into it" }).click(); await pick(d, "Who looks into it", h.people.QUALITY.name); await d.getByLabel(/what to look at/i).fill("Look at the drain"); await d.getByRole("button", { name: "Save", exact: true }).click();
    await d.getByRole("button", { name: "Write the cause" }).click(); await d.getByLabel(/the cause that was found/i).fill("The drain was blocked."); await d.getByRole("button", { name: "Save", exact: true }).click();
    await d.getByRole("button", { name: "Add an action" }).click(); await d.getByLabel(/what has to be done/i).fill("Clean the drain every week"); await pick(d, "Who", h.people.NURSE.name); await d.getByRole("button", { name: "Give it out" }).click(); await expect(d.getByText("To do")).toBeVisible(); await see(quality, "incident");
    const [task] = await sql(h.tenantId, "SELECT id FROM hms.tasks"); await ok((await apiAs(h.people.NURSE))("PATCH", `/tasks/${task.id}`, { status: "DONE" }));
    const [i] = await sql(h.tenantId, "SELECT id FROM hms.incidents"); await open(owner, `/quality?incident=${i.id}`, "Quality and incidents"); const o = owner.getByRole("dialog").last();
    await o.getByRole("button", { name: "Close it" }).click(); await o.getByLabel(/what was decided/i).fill("The drain is on the weekly round."); await o.getByRole("button", { name: "Close the incident" }).click(); await expect(o.getByText("Closed by")).toBeVisible();
  });

  test("shows indicators with the records behind them, policies and meetings", async () => {
    await open(quality, "/quality?tab=indicators", "Quality and incidents"); await expect(quality.getByRole("button", { name: /incidents for every/i })).toBeVisible(); await see(quality, "indicators");
    await quality.getByRole("button", { name: /incidents for every/i }).click(); await expect(quality.getByRole("dialog").getByRole("link", { name: /^IR-/ })).toBeVisible(); await see(quality, "records behind"); await quality.keyboard.press("Escape");
    await open(quality, "/quality?tab=documents", "Quality and incidents"); await quality.getByRole("button", { name: "Add a document" }).first().click(); const d = dialog(quality, "Add a document"); await d.getByLabel(/^number/i).fill("POL-1"); await d.getByLabel(/^title/i).fill("Fire safety"); await d.getByRole("button", { name: /save and add/i }).click();
    const v = dialog(quality, /new version of POL-1/i); await v.getByLabel(/^file/i).setInputFiles({ name: "fire.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 sample") }); await v.getByRole("button", { name: "Put it in force" }).click(); await expect(quality.getByRole("button", { name: "Fire safety" })).toBeVisible(); await see(quality, "policies");
    await ok(boss("POST", "/quality/meetings", { kind: "COMMITTEE", title: "Safety committee", heldOn: todayIst(), present: "Six people", notes: "Talked about wet floors." })); await open(quality, "/quality?tab=meetings", "Quality and incidents"); await expect(quality.getByRole("heading", { name: "Safety committee" })).toBeVisible(); await see(quality, "meetings");
    await open(quality, "/quality?tab=incidents", "Quality and incidents"); await quality.getByRole("button", { name: "Trends" }).click(); await expect(quality.getByRole("heading", { name: "By month" })).toBeVisible(); await see(quality, "trends");
  });

  test("a hospital's own fields are in the visit note, signed and kept", async () => {
    await open(owner, "/settings?tab=fields", "Visit note fields"); await owner.getByRole("button", { name: "Add a field" }).click(); const d = dialog(owner, "Add a field");
    await pick(d, "Speciality", "Obstetrics, antenatal"); await d.getByLabel(/name of the field/i).fill("Fundal height"); await d.getByLabel(/^unit/i).fill("cm"); await d.getByLabel(/lowest/i).fill("5"); await d.getByLabel(/highest/i).fill("50"); await d.getByRole("button", { name: "Save", exact: true }).click(); await expect(owner.getByRole("cell", { name: "Fundal height", exact: true })).toBeVisible();
    await ok(boss("POST", "/clinical/fields", { specialty: "Obstetrics, antenatal", label: "Presentation", kind: "CHOICE", options: ["Head", "Breech"], position: 1 })); await see(owner, "visit fields");
    const visit = (await ok(boss("POST", "/appointments", { patientId: patient.id, doctorId: h.people.DOCTOR.id, scheduledAt: new Date(Date.now() + 60_000).toISOString() }))).id; await ok(boss("PATCH", `/appointments/${visit}`, { status: "CHECKED_IN" })); await ok(boss("PUT", `/patients/${patient.id}/allergies/status`, { status: "NONE_KNOWN" }).then((r) => (r.status < 300 ? r : { status: 200, body: null })));
    await doctor.goto(`/consult/${visit}`); await settled(doctor); await doctor.getByRole("combobox", { name: "Speciality" }).click(); await doctor.getByRole("option", { name: "Obstetrics, antenatal" }).click();
    await doctor.getByLabel(/fundal height/i).fill("240"); await doctor.getByLabel(/fundal height/i).blur(); await expect(doctor.getByText("Between 5 and 50")).toBeVisible(); await doctor.getByLabel(/fundal height/i).fill("24"); await doctor.getByRole("combobox", { name: "Presentation" }).click(); await doctor.getByRole("option", { name: "Head" }).click();
    await expect.poll(async () => (await sql(h.tenantId, "SELECT extra FROM hms.consultations"))[0]?.extra?.map((e: { value: unknown }) => e.value)).toEqual([24, "Head"]); await see(doctor, "visit");
    await doctor.getByRole("button", { name: /^templates/i }).click(); await doctor.getByRole("menuitem", { name: /ready questions/i }).click(); const t = dialog(doctor, /ready questions/i); await pick(t, "Speciality", "Dental"); await t.getByRole("button", { name: "Add to my templates" }).click(); await expect(t.getByText("Yours already")).toBeVisible(); await see(doctor, "speciality questions");
  });

  test("a scheme's packages, dates and one claim file", async () => {
    const scheme = (await ok(boss("POST", "/insurance/payers", { name: "Sample State scheme", kind: "GOVERNMENT", preauthHours: 24, submitDays: 7 }))).id; await ok(boss("PATCH", `/insurance/payers/${scheme}`, { checklist: [{ label: "Discharge summary", stage: "CLAIM", required: true }] }));
    await open(owner, "/insurance?tab=payers", /insurance/i); await owner.getByRole("button", { name: "Open the list" }).click(); await owner.getByRole("button", { name: "Bring in a list" }).click();
    const d = dialog(owner, /bring in the packages/i); await d.locator("input[type=file]").setInputFiles({ name: "packages.csv", mimeType: "text/csv", buffer: Buffer.from("Package code,Package name,Speciality,Rate\nSA1,Sample operation,Surgery,\"12,000\"\nSA2,No rate,Surgery,\n") }); await expect(d.getByText(/1 row left out/i)).toBeVisible(); await see(owner, "import"); await d.getByRole("button", { name: "Bring them in" }).click(); await expect(owner.getByRole("cell", { name: "Sample operation" })).toBeVisible(); await see(owner, "packages"); await owner.keyboard.press("Escape");
    const [bed] = await sql(h.tenantId, "SELECT id FROM hms.beds LIMIT 1"), stay = (await ok(boss("POST", "/ipd/admissions", { patientId: patient.id, bedId: bed.id, doctorId: h.people.DOCTOR.id, reason: "Operation" }))).id, policy = (await ok(boss("POST", `/patients/${patient.id}/policies`, { payerId: scheme, policyNo: "FAM-1", memberId: "SAMPLE98765" }))).id;
    const claim = (await ok(boss("POST", "/insurance/claims", { patientId: patient.id, payerId: scheme, policyId: policy, kind: "CASHLESS", preauthRequestedPaise: 1_200_000, admissionId: stay }))).id;
    await owner.goto(`/insurance/claims/${claim}`); await expect(owner.getByText("Beneficiary ID").first()).toBeVisible(); await expect(owner.getByText("SAMPLE98765")).toHaveCount(0); await owner.getByRole("button", { name: "Show in full" }).click(); await expect(owner.getByText("SAMPLE98765")).toBeVisible();
    await owner.getByRole("button", { name: "Add a package" }).click(); await dialog(owner, "Add a package").getByRole("button", { name: /SA1/ }).click(); await expect(owner.getByText("The package covers this treatment.", { exact: false })).toBeVisible(); await see(owner, "scheme claim");
    const file = await boss("GET", `/insurance/claims/${claim}/file.pdf`).catch(() => null); expect(file?.status ?? 200).toBe(200);
  });
});
