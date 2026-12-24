import { expect, test, type Page } from "@playwright/test";
import { signUp } from "../pages/account";
import { collect, newBill } from "../pages/billing";
import { book, checkIn, registerPatient } from "../pages/desk";
import { apiAs, desk, dialog, look, noTroubles, ok, open, type Client } from "../pages/kit";

// A hospital that finds us today: signs up, looks at what is left to set up, and sees its first patient.
test.describe.serial("new hospital", () => {
  const phone = `98${String(Date.now()).slice(-8)}`, password = "Marigold-River-92", NAME = "Firoz Firstpatient";
  let page: Page, api: Client;
  test.beforeAll(async ({ browser }) => { page = await desk(browser); });
  test.afterAll(async () => { await page.context().close(); noTroubles(); });

  test("signs up and lands on a hospital that is ready to be set up", async () => {
    await signUp(page, { hospital: "Sunrise Sample Hospital", owner: "Olivia Owner", phone, password, plan: /starter/i });
    await expect(page.getByRole("heading", { name: /get ready for your first patient/i })).toBeVisible();
    await look(page, "setup list");
    api = await apiAs({ login: phone, password });
    const me = await ok(api("GET", "/me"));
    expect(me.tenant).toMatchObject({ name: "Sunrise Sample Hospital", status: "TRIAL" });
  });

  test("enters its address for bills", async () => {
    await open(page, "/settings?tab=profile", /^name and address/i);
    const address = page.getByLabel(/^address/i).first();
    await address.fill("12 Sample Road, Nagpur 440001");
    await look(page, "hospital profile");
    await page.getByRole("button", { name: /^save/i }).first().click();
    await expect.poll(async () => (await ok(api("GET", "/settings/profile"))).address).toBe("12 Sample Road, Nagpur 440001");
  });

  test("sees its first patient: registered, booked, checked in", async () => {
    await registerPatient(page, { fullName: NAME, phone: "9811122233", gender: "Male", years: 51 });
    const [p] = await ok(api("GET", "/patients?q=9811122233"));
    await book(page, { patient: p, doctor: /any available/i });
    await checkIn(page, p);
    await expect(page.getByRole("region", { name: /^checked in$/i })).toContainText(/still to be paid/i);
    const [visit] = (await ok(api("GET", "/dashboard/today"))).appointments;
    expect(visit).toMatchObject({ status: "CHECKED_IN", tokenNo: 1, invoice: { status: "UNPAID" } });
  });

  test("makes a bill by hand and takes the money", async () => {
    const [p] = await ok(api("GET", "/patients?q=9811122233"));
    const d = await newBill(page, p, { find: "Tele", name: /tele-consultation/i });
    await d.getByRole("button", { name: /^cash$/i }).click();
    await d.getByRole("button", { name: /^take ₹/i }).click();
    const bill = dialog(page, /(receipt|bill|invoice) \S+\d/i);
    await expect(bill).toBeVisible();
    if (await bill.getByRole("region", { name: /take a payment/i }).isVisible().catch(() => false)) await collect(bill);
    const bills = await ok(api("GET", `/invoices?patientId=${p.id}`));
    expect(bills.map((b: { totalPaise: number; status: string }) => [b.totalPaise, b.status]).sort()).toEqual([[15_000, "PAID"], [20_000, "UNPAID"]]);
    const numbers = bills.map((b: { invoiceNo: string }) => Number(/\d+$/.exec(b.invoiceNo)![0])).sort();
    expect(numbers).toEqual([1, 2]);
  });
});
