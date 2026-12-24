import { expect, test, type Page } from "@playwright/test";
import { join, setUpSecondStep } from "../pages/account";
import { findHospital, invoicesPage, onboard, payInvoice } from "../pages/console";
import { apiAs, desk, dialog, look, noTroubles, ok, operator, OPS, pick, settled, signIn, sql, type Client } from "../pages/kit";

// The operator: takes on a hospital, bills it, and what happens when it does not pay. Whatever happens, patients already in care are looked after.
test.describe.serial("operator", () => {
  const NAME = "Lakeview Sample Hospital", PHONE = `96${String(Date.now()).slice(-8)}`, PASSWORD = "Copper-Violin-733";
  let ops: Page, owner: Page, api: Client, link: string, id: string, patient: { id: string }, bill: { id: string };
  test.beforeAll(async ({ browser }) => { ops = await desk(browser, { baseURL: OPS }); owner = await desk(browser); });
  test.afterAll(async () => { await ops.context().close(); await owner.context().close(); noTroubles(); });
  const status = async () => (await sql(id, "SELECT status, suspended_reason FROM platform.tenants WHERE id = $1", [id]))[0];

  test("signs in with a second step, which cannot be skipped", async () => {
    await signIn(ops, operator());
    await expect(ops.getByRole("heading", { name: /set up two-step/i })).toBeVisible();
    await setUpSecondStep(ops);
    await expect(ops.getByRole("heading", { name: /^overview/i })).toBeVisible();
    await look(ops, "");
  });

  test("onboards a hospital, whose administrator joins with a password of their own", async () => {
    link = await onboard(ops, { name: NAME, admin: "Dr Leela Sample", phone: PHONE, plan: /unlimited/i });
    await join(owner, link, PASSWORD);
    await expect(owner.getByText(NAME).first()).toBeVisible();
    api = await apiAs({ login: PHONE, password: PASSWORD });
    id = (await ok(api("GET", "/me"))).tenant.id;
    expect(await status()).toMatchObject({ status: "ACTIVE" });
  });

  test("the hospital has a patient in its care", async () => {
    patient = await ok(api("POST", "/patients", { fullName: "Suresh Sample", ageYears: 60 }));
    const visit = await ok(api("POST", "/appointments", { patientId: patient.id, scheduledAt: new Date().toISOString() }));
    bill = (await ok(api("PATCH", `/appointments/${visit.id}`, { status: "CHECKED_IN" }))).invoice;
  });

  test("switches an optional module on for this one hospital, which saw nothing of it before", async () => {
    const menu = owner.getByRole("navigation").first().getByRole("link", { name: /^blood bank$/i });
    await owner.goto("/"); await settled(owner);
    await expect(menu).toHaveCount(0);
    expect((await api("GET", "/blood/setup")).status).toBeGreaterThanOrEqual(402);
    await findHospital(ops, NAME);
    await ops.getByRole("tab", { name: /^modules/i }).click();
    const row = ops.getByRole("row", { name: /^blood bank/i });
    await expect(row).toContainText("Not included");
    await pick(row, /^blood bank/i, /on for them/i);
    await look(ops, "modules of a hospital");
    await ops.getByRole("button", { name: /save the changes/i }).click();
    await dialog(ops).getByRole("textbox").first().fill("They opened a blood storage centre");
    await dialog(ops).getByRole("button", { name: /save the changes/i }).click();
    await expect(ops.getByText(/modules changed/i).first()).toBeVisible();
    await expect(async () => { await owner.reload(); await settled(owner); await expect(menu).toBeVisible({ timeout: 1_000 }); }).toPass({ timeout: 20_000 });
  });

  test("bills the month, and suspends for an invoice nobody paid", async () => {
    // Two months go by for this hospital: only its dates are moved.
    await sql(id, "UPDATE platform.tenants SET created_at = now() - interval '70 days' WHERE id = $1", [id]);
    await invoicesPage(ops);
    await ops.getByRole("button", { name: /^more$/i }).click();
    await ops.getByRole("menuitem", { name: /make the invoices of a month/i }).click();
    await dialog(ops).getByRole("button", { name: /make the invoices/i }).click();
    await expect(ops.getByText(/\d+ invoices? made for/i)).toBeVisible();
    await expect(ops.getByRole("row", { name: new RegExp(NAME) })).toContainText(/₹\s?20,000/);
    await sql(id, "UPDATE platform.platform_invoices SET due_date = current_date - 45 WHERE tenant_id = $1", [id]);
    await ops.getByRole("button", { name: /^more$/i }).click();
    await ops.getByRole("menuitem", { name: /check trials and overdue/i }).click();
    await dialog(ops).getByRole("button", { name: /check now/i }).click();
    await expect(ops.getByText(/1 account made read-only/i)).toBeVisible();
    expect(await status()).toEqual({ status: "SUSPENDED", suspended_reason: "unpaid_invoice" });
    await findHospital(ops, NAME);
    await expect(ops.getByText(/read-only/i).first()).toBeVisible();
    await look(ops, "suspended");
  });

  test("while suspended, nothing new starts, everything can be read, and care goes on", async () => {
    await expect.poll(async () => (await api("POST", "/patients", { fullName: "New Person", ageYears: 20 })).status, { timeout: 8_000 }).toBeGreaterThanOrEqual(402);
    expect((await api("GET", `/patients/${patient.id}`)).status).toBe(200);
    expect((await api("POST", `/invoices/${bill.id}/payments`, { amountPaise: 5_000, method: "CASH" })).status).toBe(201);
    expect((await api("POST", "/er/visits", { patientLabel: "Unknown man, about 40", complaint: "Road accident", triage: 1, arrivalMode: "AMBULANCE" })).status).toBe(201);
    await owner.goto("/"); await settled(owner);
    await expect(owner.getByText(/suspended|read.only|on hold|unpaid/i).first()).toBeVisible();
    await look(owner, "suspended hospital");
  });

  test("the payment brings it back at once", async () => {
    await payInvoice(ops, NAME, "UTR5566778899");
    await expect.poll(status).toMatchObject({ status: "ACTIVE" });
    await expect.poll(async () => (await api("POST", "/patients", { fullName: "Welcome Back", ageYears: 20 })).status, { timeout: 8_000 }).toBe(201);
  });
});
