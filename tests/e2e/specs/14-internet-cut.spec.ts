import { expect, test, type Page } from "@playwright/test";
import { apiAs, at, hospital, look, noTroubles, ok, open, pick, signIn, sql, type Client } from "../pages/kit";

// The connection goes in the middle of the day: arrivals with the fee, vitals and a medicine sale go on, survive a reload, and go in once when it is back.
test.describe.serial("an internet cut", () => {
  const h = hospital("offline"), PIN = "730518", NAME = "Omana Offline";
  let page: Page, api: Client, numbers: string[] = [];
  test.beforeAll(async ({ browser }) => { page = await at(browser, h, "OWNER"); api = await apiAs(h.people.OWNER); });
  test.afterAll(async () => { await page.context().close(); noTroubles(); });
  const cut = (off: boolean) => page.context().setOffline(off);
  const unlock = async () => { await page.getByLabel(/your pin/i).fill(PIN); await page.getByRole("button", { name: /^open$/i }).click(); await expect(page.getByRole("button", { name: /^lock$/i })).toBeVisible(); };
  const rows = <T = any>(text: string, params: unknown[] = []) => sql<T>(h.tenantId, text, params);

  test("the hospital switches it on, this computer is kept ready, and the person sets a PIN", async () => {
    await ok(api("POST", "/pos/shifts/open", { openingCashPaise: 0 }));
    await ok(api("POST", "/desk/arrivals", { patientId: h.patients[0].id, doctorId: null }));
    await rows("UPDATE hms.patients SET created_at = now() - interval '3 days' WHERE id = $1", [h.patients[2].id]);
    await open(page, "/settings?tab=offline", /^internet cuts$/i);
    await page.getByRole("button", { name: /^switch on$/i }).click();
    await page.getByLabel(/name of this computer/i).fill("Front desk 1");
    await page.getByRole("button", { name: /keep this computer ready/i }).click();
    await expect(page.getByText(/its provisional numbers begin with/i)).toContainText("OFF-01");
    await page.getByRole("button", { name: /set my pin/i }).click();
    await page.getByLabel(/^new pin/i).fill("123456"); await page.getByLabel(/the same pin again/i).fill("123456");
    await page.getByRole("button", { name: /^set pin$/i }).click();
    await expect(page.getByText(/too easy to guess/i)).toBeVisible();
    await page.getByLabel(/^new pin/i).fill(PIN); await page.getByLabel(/the same pin again/i).fill(PIN);
    await look(page, "PIN for an internet cut");
    await page.getByRole("button", { name: /^set pin$/i }).click();
    await expect(page.getByText(/online\. ready for an internet cut, lists of/i)).toBeVisible();
    await look(page, "computers kept ready");
    await expect.poll(() => page.evaluate(async () => !!(await navigator.serviceWorker.ready).active && (await caches.keys()).length)).toBe(1);
  });

  test("with the network gone the app opens from this computer, and a wrong PIN does not", async () => {
    await cut(true);
    await page.goto("/patients");
    await expect(page.getByRole("heading", { name: /open the stored lists/i })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/offline");
    await page.getByLabel(/your pin/i).fill("918273"); await page.getByRole("button", { name: /^open$/i }).click();
    await expect(page.getByText(/not right\. 4 tries left/i)).toBeVisible();
    await look(page, "locked");
    await unlock();
    await expect(page.getByText(/no connection since/i)).toBeVisible();
  });

  test("a new patient is checked in and pays the fee", async () => {
    await expect(page.getByRole("row", { name: new RegExp(h.patients[0].fullName) })).toContainText(/token 1/i);
    await expect(page.getByText(h.patients[2].fullName)).toHaveCount(0); // nobody who was not expected or seen today
    await look(page, "front desk");
    await page.getByRole("button", { name: /find an older patient/i }).click();
    await expect(page.getByRole("alert")).toContainText(/only patients expected or seen today/i);
    await page.getByRole("button", { name: /^new patient$/i }).click();
    await page.getByLabel(/full name/i).fill(NAME); await page.getByLabel(/mobile number/i).fill("9812309876"); await page.getByLabel(/age in years/i).fill("44");
    await pick(page, "Gender", /female/i); await pick(page, "Doctor", /diya demo/i);
    await page.getByRole("button", { name: /^paid now$/i }).click();
    await page.getByRole("button", { name: /check in and print/i }).click();
    await expect(page.getByText(/tick that you have the cash/i)).toBeVisible();
    await page.getByLabel(/i have ₹400 in cash/i).check();
    await look(page, "check in");
    await page.getByRole("button", { name: /check in and print/i }).click();
    await expect(page.getByText(/checked in with the provisional number/i)).toContainText("OFF-01-0001");
    await expect(page.getByRole("row", { name: new RegExp(NAME) })).toContainText("OFF-01-0001");
  });

  test("their vitals are taken", async () => {
    await page.getByRole("tab", { name: /vitals/i }).click();
    await pick(page, "Patient", new RegExp(NAME));
    await page.getByLabel(/^pulse/i).fill("92"); await page.getByLabel(/^temperature/i).fill("38.4");
    await look(page, "vitals");
    await page.getByRole("button", { name: /save vitals/i }).click();
    await expect(page.getByText(/are saved as/i)).toContainText("OFF-01-0002");
  });

  test("after a reload everything is still there, and a medicine is sold", async () => {
    await page.reload(); await unlock();
    await expect(page.getByRole("status").filter({ hasText: /2 waiting/ })).toBeVisible();
    await page.getByRole("tab", { name: /medicine counter/i }).click();
    await page.getByLabel(/find a medicine/i).fill("paracet"); await page.getByRole("button", { name: /paracetamol 500 mg/i }).first().click();
    await page.getByLabel(/quantity of paracetamol/i).fill("10");
    await pick(page, "Patient of today", new RegExp(NAME));
    const tick = page.getByLabel(/i have checked this/i); if (await tick.count()) await tick.first().check();
    await page.getByLabel(/i have ₹20 in cash/i).check();
    await look(page, "medicine counter");
    await page.getByRole("button", { name: /sell and print/i }).click();
    await expect(page.getByText(/sold with the provisional number/i)).toContainText("OFF-01-0003");
    await page.getByRole("button", { name: /sell on credit/i }).click();
    await expect(page.getByRole("alert")).toContainText(/already owes is not known/i);
    await page.getByRole("tab", { name: /entered here/i }).click();
    await expect(page.getByRole("table", { name: /waiting to be sent/i }).getByRole("row")).toHaveCount(4);
    await look(page, "entered here");
  });

  test("nothing that lies in the browser can be read", async () => {
    const seen = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((r) => { const q = indexedDB.open("hms-offline"); q.onsuccess = () => r(q.result); });
      const text = async (v: unknown): Promise<string> => v instanceof ArrayBuffer ? new TextDecoder("latin1").decode(v) : ArrayBuffer.isView(v) ? new TextDecoder("latin1").decode(v as Uint8Array) : v && typeof v === "object" && !(v instanceof CryptoKey) ? (await Promise.all(Object.entries(v).map(async ([k, x]) => `${k}=${await text(x)}`))).join("|") : String(v);
      let all = "", key: CryptoKey | null = null;
      for (const s of ["meta", "people", "outbox"]) { const rows = await new Promise<any[]>((r) => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => r(q.result); }); for (const x of rows) { if (x.key) key = x.key; all += await text(x); } }
      const cached = (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname)))).flat();
      return { all, cached, readable: key!.extractable, local: JSON.stringify({ ...localStorage, ...sessionStorage }) };
    });
    expect(seen.all.length).toBeGreaterThan(2000); expect(seen.readable).toBe(false);
    for (const word of [NAME, "Omana", "9812309876", h.patients[0].fullName, "Paracetamol", "Sample Offline", h.people.OWNER.name, "OFF-01"]) { expect(seen.all).not.toContain(word); expect(seen.local).not.toContain(word); }
    expect(seen.cached.filter((p) => p.startsWith("/api"))).toEqual([]);
  });

  test("when the connection is back all of it goes in by itself, once, with real numbers", async () => {
    expect(await rows("SELECT id FROM hms.offline_entries")).toHaveLength(0);
    await cut(false);
    await expect(page.getByText(/everything was sent|nothing is waiting/i)).toBeVisible({ timeout: 40_000 });
    const got = await rows("SELECT local_no, kind, status, reason FROM hms.offline_entries ORDER BY local_no");
    expect(got).toEqual([{ local_no: "OFF-01-0001", kind: "ARRIVAL", status: "DONE", reason: null }, { local_no: "OFF-01-0002", kind: "VITALS", status: "DONE", reason: null }, { local_no: "OFF-01-0003", kind: "SALE", status: "DONE", reason: null }]);
    const [p] = await rows("SELECT id FROM hms.patients WHERE full_name = $1", [NAME]);
    const bills = await rows("SELECT invoice_no, provisional_no, total_paise, paid_paise, status::text, created_at >= occurred_at AS later FROM hms.invoices WHERE patient_id = $1 ORDER BY provisional_no", [p.id]);
    expect(bills.map(({ invoice_no: _, ...b }) => b)).toEqual([{ provisional_no: "OFF-01-0001", total_paise: 40000, paid_paise: 40000, status: "PAID", later: true }, { provisional_no: "OFF-01-0003", total_paise: 2000, paid_paise: 2000, status: "PAID", later: true }]);
    numbers = bills.map((b) => b.invoice_no);
    expect((await rows("SELECT vitals FROM hms.consultations WHERE patient_id = $1", [p.id]))[0].vitals).toEqual({ pulse: 92, tempC: 38.4 });
    expect((await rows("SELECT qty_on_hand FROM hms.stock_batches WHERE medicine_id = $1", [h.medicines[0].id]))[0].qty_on_hand).toBe(h.medicines[0].qty - 10);
    await look(page, "connection is back");
  });

  test("the real numbers stand next to the provisional ones, and the paper's number finds the bill", async () => {
    await page.getByRole("link", { name: /see the real numbers/i }).click();
    const list = page.getByRole("table", { name: /records from internet cuts/i });
    await expect(list.getByRole("row", { name: /OFF-01-0001/ })).toContainText(numbers[0]!); await expect(list.getByRole("row", { name: /OFF-01-0003/ })).toContainText(numbers[1]!);
    await look(page, "records from internet cuts");
    expect((await ok(api("GET", "/invoices?q=OFF-01-0003"))).map((i: { invoiceNo: string }) => i.invoiceNo)).toEqual([numbers[1]]);
  });

  test("somebody who was registered already is not registered twice: a person decides", async () => {
    await cut(true); await page.goto("/offline"); await unlock();
    await page.getByRole("button", { name: /^new patient$/i }).click();
    await page.getByLabel(/full name/i).fill(h.patients[0].fullName); await page.getByLabel(/mobile number/i).fill(h.patients[0].phone);
    await expect(page.getByText(/already on today's list/i)).toBeVisible();
    await pick(page, "Doctor", /any available/i);
    const later = page.getByRole("button", { name: /^pay later$/i }); if (await later.count()) await later.click();
    await page.getByRole("button", { name: /check in and print/i }).click();
    await expect(page.getByText(/checked in with the provisional number/i)).toContainText("OFF-01-0004");
    await cut(false);
    await expect(page.getByText(/1 record needs somebody to decide/i)).toBeVisible({ timeout: 40_000 });
    await open(page, "/offline-records", /records from internet cuts/i);
    await page.getByRole("button", { name: /decide about OFF-01-0004/i }).click();
    await look(page, "decide");
    await page.getByRole("dialog").getByRole("button", { name: /^same person$/i }).click();
    await expect(page.getByRole("dialog")).toContainText(/already here with token 1/i);
    await page.getByRole("dialog").getByRole("button", { name: /^it is the same visit$/i }).click();
    await expect(page.getByText(/nothing needs a decision/i)).toBeVisible();
    expect(await rows("SELECT id FROM hms.patients WHERE phone = $1", [h.patients[0].phone])).toHaveLength(1);
    expect(await rows("SELECT provisional_no FROM hms.appointments WHERE patient_id = $1", [h.patients[0].id])).toEqual([{ provisional_no: "OFF-01-0004" }]);
  });

  test("signing out takes the stored lists with it", async () => {
    await page.goto("/"); await page.getByRole("button", { name: /your menu/i }).click(); await page.getByRole("menuitem", { name: /sign out/i }).click();
    await expect(page.getByRole("button", { name: /^sign in$/i })).toBeVisible();
    await cut(true); await page.goto("/offline");
    await expect(page.getByText(/nobody has lists stored/i)).toBeVisible();
    await cut(false);
  });

  test("a computer taken off the list removes what it holds at its next contact", async () => {
    await signIn(page, h.people.OWNER);
    await expect(page.getByText(/online\. ready for an internet cut, lists of/i)).toBeVisible({ timeout: 20_000 });
    const [c] = await ok(api("GET", "/offline/computers"));
    await ok(api("DELETE", `/offline/computers/${c.id}`));
    await page.reload();
    await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "hms-offline")), { timeout: 30_000 }).toBe(false);
  });
});
