import { expect, test, type Page } from "@playwright/test";
import { join } from "../pages/account";
import { apiAs, at, desk, dialog, hospital, look, noTroubles, open, sql } from "../pages/kit";

// Staff: invited, joins with a password of their own, may do only their work, and is out within seconds of being removed.
test.describe.serial("staff", () => {
  const h = hospital("staff"), PHONE = `97${String(Date.now()).slice(-8)}`, PASSWORD = "Lantern-Cedar-481";
  let admin: Page, nina: Page, link: string;
  test.beforeAll(async ({ browser }) => { admin = await at(browser, h, "ADMIN"); nina = await desk(browser); });
  test.afterAll(async () => { await admin.context().close(); await nina.context().close(); noTroubles(); });

  test("the administrator invites a receptionist", async () => {
    await open(admin, "/staff", /^staff/i);
    await admin.getByRole("button", { name: /invite someone/i }).click();
    const d = dialog(admin);
    await d.getByLabel(/full name/i).fill("Nina Newcomer"); await d.getByLabel(/^mobile number/i).fill(PHONE);
    await d.getByRole("button", { name: /^reception$/i }).or(d.getByRole("checkbox", { name: /^reception$/i })).first().click();
    await look(admin, "invite");
    await d.getByRole("button", { name: /^invite$/i }).click();
    link = /https?:\/\/\S+\/join#\S+/.exec(await dialog(admin, /invited/i).innerText())![0];
    await look(admin, "invited");
    expect(await sql(h.tenantId, "SELECT 1 FROM platform.identities WHERE phone = $1", [PHONE])).toHaveLength(0); // nobody has an account before they accept
  });

  test("she joins with a password nobody else has seen", async () => {
    await join(nina, link, PASSWORD);
    await expect(nina.getByRole("button", { name: /your menu: nina newcomer/i })).toBeVisible();
    await expect(nina.getByRole("link", { name: /^patients$/i }).first()).toBeVisible();
  });

  test("her role stops at the front desk", async () => {
    await expect(nina.getByRole("navigation").getByRole("link", { name: /^(audit trail|reports)$/i })).toHaveCount(0);
    await nina.goto("/audit");
    await expect(nina.getByText(/not include|do(es)? not have|no access|ask your administrator/i).first()).toBeVisible();
    await look(nina, "refused");
    const api = await apiAs({ login: PHONE, password: PASSWORD });
    expect((await api("GET", "/audit")).status).toBe(403);
    expect((await api("POST", "/lab/orders/00000000-0000-4000-8000-000000000000/release", {})).status).toBe(403);
    expect((await api("GET", "/patients")).status).toBe(200);
  });

  test("the link does not work twice", async ({ browser }) => {
    const again = await desk(browser);
    await again.goto(link);
    await expect(again.getByText(/used|no longer|expired|not valid/i).first()).toBeVisible();
    await again.context().close();
  });

  test("once removed, her open screen is of no use any more", async () => {
    const api = await apiAs({ login: PHONE, password: PASSWORD });
    await nina.goto("/patients");
    await open(admin, "/staff", /^staff/i);
    await admin.getByRole("row", { name: /nina newcomer/i }).getByRole("button", { name: /^actions/i }).click();
    await admin.getByRole("menuitem", { name: /remove from the staff/i }).click();
    const d = dialog(admin);
    const reason = d.getByRole("textbox"); if (await reason.first().isVisible().catch(() => false)) await reason.first().fill("Left the hospital");
    await look(admin, "remove");
    await d.getByRole("button", { name: /remove/i }).last().click();
    await expect.poll(async () => (await api("GET", "/patients")).status, { timeout: 5_000 }).toBe(401);
    await nina.goto("/patients");
    await expect(nina.getByRole("button", { name: /^sign in$/i })).toBeVisible();
    await expect(admin.getByRole("row", { name: /nina newcomer/i })).toHaveCount(0);
  });
});
