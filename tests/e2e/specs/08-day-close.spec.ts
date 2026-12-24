import { expect, test, type Page } from "@playwright/test";
import { collect, openBill } from "../pages/billing";
import { givenVisit } from "../pages/given";
import { apiAs, at, hospital, look, noTroubles, ok, open, rupees, sql, todayIst, type Client } from "../pages/kit";
import { closeCounter, openCounter } from "../pages/pharmacy";

// Closing the day: the counter first, then the cash of the whole hospital. What was signed for does not change afterwards.
test.describe.serial("day close", () => {
  const h = hospital("money"), today = todayIst();
  let admin: Page, desk: Page, api: Client, first: { invoice: { id: string; invoiceNo: string } }, second: typeof first;
  test.beforeAll(async ({ browser }) => {
    first = await givenVisit(h, h.patients[0]); second = await givenVisit(h, h.patients[1]);
    [admin, desk] = [await at(browser, h, "ADMIN"), await at(browser, h, "RECEPTIONIST")]; api = await apiAs(h.people.ADMIN);
  });
  test.afterAll(async () => { await admin.context().close(); await desk.context().close(); noTroubles(); });
  const openDay = async () => { await open(admin, "/billing", /^billing$/i); await admin.getByRole("tab", { name: /day and closing/i }).click(); await expect(admin.getByRole("textbox", { name: /cash counted/i }).or(admin.getByText(/closed/i)).first()).toBeVisible(); };

  test("the desk takes cash", async () => {
    await collect(await openBill(desk, first.invoice.invoiceNo));
    expect((await ok(api("GET", `/billing/collections?date=${today}`))).byMethod).toMatchObject({ CASH: 20_000 });
  });

  test("the day does not close quietly over a counter that is still open", async ({ browser }) => {
    const counter = await at(browser, h, "PHARMACIST");
    await openCounter(counter, 300);
    expect((await api("POST", "/billing/closings", { date: today, countedCashPaise: 20_000 })).status).toBe(409);
    await openDay();
    await expect(admin.getByText(/shift open|still open|counter/i).first()).toBeVisible();
    await look(admin, "counter still open");
    await closeCounter(counter, 300);
    await expect.poll(async () => (await ok(api("GET", `/billing/collections?date=${today}`))).openShifts).toBe(0);
    await counter.context().close();
  });

  test("counts the cash, sees the difference and closes", async () => {
    await openDay();
    await admin.getByRole("textbox", { name: /cash counted/i }).fill("190");
    await expect(admin.getByRole("row", { name: /^cash/i })).toContainText(rupees(1_000));
    await admin.getByLabel(/^what explains the difference/i).first().fill("Ten rupees short, coin given as change");
    await look(admin, "counted");
    await admin.getByRole("button", { name: /close the day/i }).click();
    await admin.getByRole("button", { name: /yes, close the day/i }).click();
    await expect.poll(async () => (await ok(api("GET", "/billing/closings")))[0]).toMatchObject({ expectedCashPaise: 20_000, countedCashPaise: 19_000 });
    await look(admin, "closed");
  });

  test("a closed day refuses to change: money taken now counts for tomorrow", async () => {
    await collect(await openBill(desk, second.invoice.invoiceNo));
    const [paid] = await sql(h.tenantId, "SELECT to_char(business_date, 'YYYY-MM-DD') AS day FROM hms.payments WHERE invoice_id = $1", [second.invoice.id]);
    expect(paid.day).toBe(todayIst(1));
    const day = await ok(api("GET", `/billing/collections?date=${today}`));
    expect(day).toMatchObject({ collectedPaise: 20_000, byMethod: { CASH: 20_000 } });
    expect((await api("POST", "/billing/closings", { date: today, countedCashPaise: 99_900 })).status).toBe(409);
    expect((await ok(api("GET", "/billing/closings"))).filter((c: { reopenedAt: string | null }) => !c.reopenedAt)).toHaveLength(1);
  });
});
