import { expect, test, type Page } from "@playwright/test";
import { apiAs, at, dialog, hospital, look, noTroubles, ok, open, paper, sql, type Client } from "../pages/kit";
import { enterResults, openOrder, orderTests } from "../pages/lab";

// Laboratory: order, sample, a critical result that somebody has to answer for, verified by a second person, released, and amended with the old value kept.
test.describe.serial("laboratory", () => {
  const h = hospital("lab"), patient = h.patients[0];
  let tech: Page, checker: Page, api: Client, order: { id: string; order_no: string };
  const now = async () => (await sql(h.tenantId, "SELECT id, order_no, status, report_version, verification FROM hms.lab_orders WHERE patient_id = $1", [patient.id]))[0];
  test.beforeAll(async ({ browser }) => { [tech, checker] = [await at(browser, h, "LAB_TECH"), await at(browser, h, "PATHOLOGIST")]; api = await apiAs(h.people.LAB_TECH); });
  test.afterAll(async () => { await tech.context().close(); await checker.context().close(); noTroubles(); });

  test("orders two tests at the counter, paid", async () => {
    await orderTests(tech, patient, ["Haemoglobin", "Serum creatinine"]);
    order = await now();
    expect(order).toMatchObject({ status: "ORDERED" });
    expect((await sql(h.tenantId, "SELECT status, total_paise FROM hms.invoices WHERE source = 'LAB'"))[0]).toMatchObject({ status: "PAID", total_paise: 20_000 });
  });

  test("collects the sample and enters a critical value", async () => {
    const d = await openOrder(tech, order.order_no);
    await d.getByRole("button", { name: /sample taken/i }).click();
    await enterResults(d, { Haemoglobin: "5.2", "Serum creatinine": "0.9" });
    await look(tech, "results");
    await d.getByRole("button", { name: /save the results/i }).click();
    const check = dialog(tech, /check the critical value/i); // asked once more before a doctor is alarmed
    await look(tech, "check a critical value");
    await check.getByRole("button", { name: /it is right, save it/i }).click();
    await expect.poll(async () => (await now()).status).toBe("RESULTED");
    const [alert] = await sql(h.tenantId, "SELECT kind, status FROM hms.lab_result_alerts");
    expect(alert).toMatchObject({ kind: "CRITICAL", status: "OPEN" });
  });

  test("whoever entered the values cannot release them", async () => {
    await expect(tech.getByRole("button", { name: /release\.?$/i })).toHaveCount(0);
    expect((await api("POST", `/lab/orders/${order.id}/release`, {})).status).toBe(403);
  });

  test("the doctor sees the critical value and says what was done", async ({ browser }) => {
    const doctor = await at(browser, h, "DOCTOR");
    await open(doctor, "/lab?tab=alerts", /^laboratory/i);
    const tab = doctor.getByRole("tab", { name: /alerts|critical/i }).or(doctor.getByRole("button", { name: /^(alerts|critical)/i })).first();
    if (await tab.isVisible().catch(() => false)) await tab.click();
    const alert = doctor.getByRole("listitem").filter({ hasText: /haemoglobin/i }).filter({ hasText: /5\.2/ }).first();
    await expect(alert).toBeVisible();
    await alert.getByRole("button", { name: /^acknowledge/i }).click();
    await alert.getByLabel(/what did you do/i).fill("Called the patient in, blood arranged");
    await look(doctor, "acknowledge a critical result");
    await alert.getByRole("button", { name: /^acknowledge/i }).click();
    await expect.poll(async () => (await sql(h.tenantId, "SELECT status FROM hms.lab_result_alerts"))[0].status).toBe("ACKNOWLEDGED");
    await doctor.context().close();
  });

  test("a second person verifies and releases the report", async () => {
    const d = await openOrder(checker, order.order_no);
    await d.getByRole("button", { name: /release\.?$/i }).click();
    await expect(d.getByText(/final report/i).first()).toBeVisible();
    await look(checker, "released report");
    expect(await now()).toMatchObject({ status: "RELEASED", report_version: 1, verification: "SECOND_PERSON" });
    expect((await paper(checker, () => d.getByRole("button", { name: /^open$/i }).click())).length).toBeGreaterThan(1_000);
  });

  test("amends the report: a new version, the old value stays", async () => {
    const d = await openOrder(checker, order.order_no);
    await d.getByRole("button", { name: /correct the report/i }).click();
    await enterResults(d, { Haemoglobin: "8.1" });
    await d.getByLabel(/why is the report corrected/i).fill("Repeat run on the same sample");
    await d.getByRole("button", { name: /release version 2/i }).click();
    await expect(d.getByText(/corrected report, version 2/i)).toBeVisible();
    expect(await now()).toMatchObject({ status: "RELEASED", report_version: 2 });
    const values = await sql(h.tenantId, "SELECT r.result_value::float AS v, r.revision FROM hms.lab_result_revisions r JOIN hms.lab_order_items i ON i.tenant_id = r.tenant_id AND i.id = r.item_id WHERE i.test_name = 'Haemoglobin' ORDER BY r.revision");
    expect(values.map((x) => x.v)).toEqual([5.2, 8.1]);
    await ok(api("GET", `/lab/orders/${order.id}`));
  });
});
