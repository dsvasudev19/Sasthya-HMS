import { expect, test, type Locator, type Page } from "@playwright/test";
import { apiAs, at, choosePatient, dialog, hospital, look, noTroubles, open, paper, pick, sql, type Client } from "../pages/kit";

// Radiology, a module the operator switches on: ordered and paid at the counter, done, reported with a critical finding, verified by a second person, released.
test.describe.serial("radiology", () => {
  const h = hospital("radiology"), patient = h.patients[0];
  let desk: Page, room: Page, writer: Page, second: Page, writerApi: Client, order: { id: string; accession_no: string };
  const now = async () => (await sql(h.tenantId, "SELECT id, accession_no, status, report_version, verification, revision FROM hms.imaging_orders WHERE patient_id = $1", [patient.id]))[0];
  const scan = async (page: Page) => {
    await open(page, "/radiology", /^radiology/i);
    await page.getByRole("row", { name: new RegExp(order.accession_no) }).getByRole("button", { name: /x-ray chest/i }).click();
    const d = dialog(page); await expect(d).toContainText(order.accession_no); return d;
  };
  const notPregnant = async (d: Locator) => { // asked only where the scan uses radiation and the patient could be pregnant
    const answer = d.locator("label").filter({ hasText: /^not pregnant$/i }).first();
    if (await answer.isVisible().catch(() => false)) await answer.click();
  };
  test.beforeAll(async ({ browser }) => {
    [desk, room, writer, second] = [await at(browser, h, "RECEPTIONIST"), await at(browser, h, "RADIOGRAPHER"), await at(browser, h, "RADIOLOGIST"), await at(browser, h, "RADIOLOGIST_2")];
    writerApi = await apiAs(h.people.RADIOLOGIST);
  });
  test.afterAll(async () => { for (const p of [desk, room, writer, second]) await p.context().close(); noTroubles(); });

  test("orders a scan at the counter, paid", async () => {
    await open(desk, "/radiology", /^radiology/i);
    await desk.getByRole("button", { name: /new scan order/i }).click();
    const d = dialog(desk, /new scan order/i);
    await choosePatient(d, patient);
    await d.getByRole("radio", { name: /x-ray chest/i }).click();
    await d.getByLabel(/what does the doctor want to know/i).fill("Cough for two weeks. Any shadow?");
    await d.getByRole("button", { name: /order the scan/i }).waitFor();
    await notPregnant(d);
    const goOn = d.getByLabel(/why does the scan go ahead/i); // nobody has asked this patient about allergies yet
    if (await goOn.isVisible().catch(() => false)) await goOn.fill("Asked at the counter, none known");
    await pick(d, /payment/i, /^cash/i);
    await look(desk, "new scan order");
    await d.getByRole("button", { name: /order the scan/i }).click();
    await expect.poll(async () => (await now())?.status).toBe("ORDERED");
    order = await now();
    expect((await sql(h.tenantId, "SELECT i.status, i.total_paise FROM hms.invoices i JOIN hms.imaging_orders o ON o.tenant_id = i.tenant_id AND o.invoice_id = i.id"))[0]).toMatchObject({ status: "PAID", total_paise: 50_000 });
  });

  test("the radiographer does the scan", async () => {
    const d = await scan(room);
    await d.getByRole("button", { name: /^do the scan$/i }).click();
    await notPregnant(d);
    const why = d.getByLabel(/why does it go ahead/i);
    if (await why.isVisible().catch(() => false)) await why.fill("Asked again in the room, none known");
    await look(room, "doing the scan");
    await d.getByRole("button", { name: /the scan is done/i }).click();
    await expect.poll(async () => (await now()).status).toBe("PERFORMED");
  });

  test("the radiologist reports a critical finding, and cannot release it alone", async () => {
    const d = await scan(writer), write = d.getByRole("button", { name: /write (the|a) report/i });
    if (await write.isVisible().catch(() => false)) await write.click();
    await d.getByLabel("Findings").fill("Large left pneumothorax with shift of the mediastinum.");
    await d.getByLabel("Impression").fill("Tension pneumothorax, left");
    await d.getByRole("checkbox", { name: /critical/i }).check();
    await d.getByLabel(/what is critical/i).fill("Tension pneumothorax, left");
    await look(writer, "writing a report");
    await d.getByRole("button", { name: /send for verification/i }).click();
    await expect.poll(async () => (await now()).status).toBe("REPORTED");
    expect((await sql(h.tenantId, "SELECT status FROM hms.imaging_alerts"))[0]).toMatchObject({ status: "OPEN" });
    expect((await writerApi("POST", `/radiology/orders/${order.id}/release`, { revision: 1 })).status).toBeGreaterThanOrEqual(400);
    expect((await now()).status).toBe("REPORTED");
  });

  test("a second radiologist verifies and releases, and the paper can be printed", async () => {
    const d = await scan(second);
    await d.getByRole("button", { name: /verify and release/i }).click();
    await expect.poll(async () => (await now()).status).toBe("RELEASED");
    expect(await now()).toMatchObject({ report_version: 1, verification: "SECOND_PERSON" });
    await look(second, "released scan report");
    expect((await paper(second, () => d.getByRole("button", { name: /^print$/i }).first().click())).length).toBeGreaterThan(1_000);
  });

  test("the finding stays open until a doctor says what was done", async ({ browser }) => {
    const doctor = await at(browser, h, "DOCTOR");
    await open(doctor, "/radiology?tab=alerts", /^radiology/i);
    await doctor.getByRole("button", { name: /^acknowledge/i }).first().click();
    await doctor.getByLabel(/what (did you do|was done)/i).first().fill("Chest drain placed, patient moved to a monitored bed");
    await look(doctor, "acknowledge a critical finding");
    await doctor.getByRole("button", { name: /^acknowledge/i }).last().click();
    await expect.poll(async () => (await sql(h.tenantId, "SELECT status FROM hms.imaging_alerts"))[0].status).toBe("ACKNOWLEDGED");
    await doctor.context().close();
  });
});
