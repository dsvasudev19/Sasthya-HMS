import { expect, test, type Page } from "@playwright/test";
import { collect, openBill } from "../pages/billing";
import { book, checkIn, registerPatient, visitRow } from "../pages/desk";
import { apiAs, at, hospital, look, noTroubles, ok, open, paper, sql, type Client } from "../pages/kit";

// Front desk: register, book, check in, collect.
test.describe.serial("front desk", () => {
  const h = hospital("desk"), NAME = "Devika Sample";
  let page: Page, api: Client, patient: { id: string; fullName: string; patientNo: string };
  test.beforeAll(async ({ browser }) => { page = await at(browser, h, "RECEPTIONIST"); api = await apiAs(h.people.RECEPTIONIST); });
  test.afterAll(async () => { await page.context().close(); noTroubles(); });

  test("registers a new patient once, and is warned about the second time", async () => {
    await registerPatient(page, { fullName: NAME, phone: "9876501234", gender: "Female", years: 34 });
    const found = await ok(api("GET", "/patients?q=9876501234"));
    expect(found).toHaveLength(1);
    patient = found[0];
    expect(patient).toMatchObject({ fullName: NAME, gender: "FEMALE", dobEstimated: true });

    await open(page, "/patients", /^patients$/i);
    await page.getByRole("button", { name: /(register|new|add) (a )?patient/i }).first().click();
    const d = page.getByRole("dialog").last();
    await d.getByLabel(/full name/i).fill("Deviika Sample"); await d.getByLabel(/mobile/i).fill("9876501234");
    await d.getByRole("button", { name: /^register patient$/i }).click();
    await expect(page.getByRole("dialog", { name: /already registered/i })).toContainText(patient.patientNo);
    await look(page, "possible duplicate");
    expect(await ok(api("GET", "/patients?q=9876501234"))).toHaveLength(1);
  });

  test("books a visit for now, and one in a doctor's hours tomorrow", async () => {
    await book(page, { patient, doctor: /Dev Demo/, reason: "Fever since two days" });
    await book(page, { patient, doctor: /Diya Demo/, slot: true });
    const rows = await sql(h.tenantId, "SELECT scheduled_at, status FROM hms.appointments WHERE patient_id = $1 ORDER BY scheduled_at", [patient.id]);
    expect(rows.map((r) => r.status)).toEqual(["SCHEDULED", "SCHEDULED"]);
    expect(rows[1].scheduled_at.getUTCMinutes() % 15).toBe(0);
  });

  test("checks the patient in and the bill is there", async () => {
    await checkIn(page, patient);
    await expect(page.getByRole("region", { name: /^checked in$/i })).toContainText(/still to be paid/i);
    await look(page, "checked in");
    const row = await visitRow(page, NAME);
    await expect(row).toContainText(/waiting/i);
    await expect(row).toContainText(/₹\s?200/);
  });

  test("collects part in cash and the rest by UPI, and prints the bill", async () => {
    const [bill] = (await ok(api("GET", `/invoices?patientId=${patient.id}`)));
    expect(bill).toMatchObject({ status: "UNPAID", totalPaise: 20_000 });
    const open1 = await openBill(page, bill.invoiceNo);
    await collect(open1, { rupees: 50 });
    await look(page, "bill part paid");
    await collect(open1, { method: /^UPI$/ });
    const after = await ok(api("GET", `/invoices/${bill.id}`));
    expect(after).toMatchObject({ status: "PAID", paidPaise: 20_000, duePaise: 0 });
    expect(after.payments.map((p: { method: string; amountPaise: number }) => [p.method, p.amountPaise])).toEqual([["CASH", 5_000], ["UPI", 15_000]]);
    expect((await paper(page, () => open1.getByRole("button", { name: /open pdf/i }).click())).length).toBeGreaterThan(1_000);
  });

  test("cannot open what belongs to the laboratory or the owner", async () => {
    await page.goto("/settings?tab=team");
    await expect(page.getByRole("button", { name: /invite/i })).toHaveCount(0);
    expect((await api("GET", "/audit")).status).toBe(403);
  });
});
