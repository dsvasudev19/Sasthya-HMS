import { expect, test, type Page } from "@playwright/test";
import { SUGGESTED_RULES } from "../../../packages/billing-core/src";
import { apiAs, at, dialog, hospital, look, noTroubles, ok, open, paper, sql } from "../pages/kit";

// Payroll, a module the operator switches on: one person prepares the month, another approves it, it is marked as paid, and each sees only their own payslip.
test.describe.serial("payroll", () => {
  const h = hospital("payroll"), last = () => { const d = new Date(Date.now() + 19_800_000); d.setUTCDate(0); return d.toISOString().slice(0, 7); };
  let accountant: Page, owner: Page;
  const run = async () => (await sql(h.tenantId, "SELECT id, status FROM hms.payroll_runs"))[0];
  test.beforeAll(async ({ browser }) => {
    const api = await apiAs(h.people.ACCOUNTANT);
    await ok(api("POST", "/payroll/rules", { effectiveFrom: "2020-01-01", rules: SUGGESTED_RULES, note: "Only for this test", confirmed: true }));
    for (const [i, who] of [h.people.NURSE, h.people.RECEPTIONIST].entries()) {
      await ok(api("PUT", `/payroll/people/${who.id}`, { employeeNo: `E${i + 1}`, joinedOn: "2020-01-01", pfMember: true, epsMember: true, esiMember: false, tdsMode: "NONE", payMode: "CASH", ptState: "Karnataka" }));
      await ok(api("POST", `/payroll/people/${who.id}/salary`, { effectiveFrom: "2020-01-01", reason: "Agreed salary", components: [{ key: "BASIC", paise: 2_000_000 }, { key: "HRA", paise: 800_000 }] }));
    }
    [accountant, owner] = [await at(browser, h, "ACCOUNTANT"), await at(browser, h, "OWNER")];
  });
  test.afterAll(async () => { await accountant.context().close(); await owner.context().close(); noTroubles(); });

  test("the accountant works out last month and sends it for approval", async () => {
    await open(accountant, "/payroll", /^payroll/i);
    await accountant.getByRole("button", { name: /start a month/i }).click();
    const d = dialog(accountant, /start a month/i);
    await d.getByLabel(/^month/i).fill(last());
    await d.getByRole("button", { name: /work it out/i }).click();
    await expect(accountant.getByRole("heading", { name: /^payroll for/i })).toBeVisible();
    await expect(accountant.getByRole("row", { name: new RegExp(h.people.NURSE.name) })).toContainText("₹28,000");
    await look(accountant, "a payroll run");
    await accountant.getByRole("button", { name: /send for approval/i }).click();
    await expect.poll(async () => (await run()).status).toBe("CHECKED");
    await expect(accountant.getByRole("button", { name: /^approve/i })).toHaveCount(0);
  });

  test("the owner approves it", async () => {
    await open(owner, `/payroll/runs/${(await run()).id}`, /^payroll for/i);
    await owner.getByRole("button", { name: /^approve/i }).click();
    await dialog(owner).getByRole("button", { name: /approve the payroll/i }).click();
    await expect.poll(async () => (await run()).status).toBe("APPROVED");
  });

  test("it is marked as paid, and the nurse opens her own payslip and nobody else's", async ({ browser }) => {
    await open(accountant, `/payroll/runs/${(await run()).id}`, /^payroll for/i);
    await accountant.getByRole("button", { name: /mark as paid/i }).click();
    const d = dialog(accountant, /mark as paid/i);
    await d.getByLabel(/bank reference/i).fill("BATCH-1");
    await d.getByRole("button", { name: /mark as paid/i }).click();
    await expect.poll(async () => (await run()).status).toBe("LOCKED");
    const nurse = await at(browser, h, "NURSE"), api = await apiAs(h.people.NURSE);
    await open(nurse, "/payslips", /my payslips/i);
    const table = nurse.getByRole("table", { name: /my payslips/i });
    await expect(table.getByRole("row")).toHaveCount(2); // the heading and the one month
    expect((await paper(nurse, () => table.getByRole("button", { name: /^pdf$/i }).click())).length).toBeGreaterThan(1_000);
    const [other] = await sql(h.tenantId, "SELECT id FROM hms.payslips WHERE identity_id = $1", [h.people.RECEPTIONIST.id]);
    expect((await api("GET", `/payroll/me/${other.id}/pdf`)).status).toBe(404);
    expect((await api("GET", "/payroll/runs")).status).toBe(403);
    await nurse.context().close();
  });
});
