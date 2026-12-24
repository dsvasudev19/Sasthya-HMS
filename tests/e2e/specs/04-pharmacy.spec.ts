import { expect, test, type Page } from "@playwright/test";
import { givenPrescription } from "../pages/given";
import { apiAs, at, dialog, hospital, look, noTroubles, ok, paper, rupees, sql, type Client } from "../pages/kit";
import { charge, closeCounter, loadPrescription, openCounter, takeReturn } from "../pages/pharmacy";

// Pharmacy: the prescription is sold, part of it comes back, and stock, ledger and drawer agree.
test.describe.serial("pharmacy", () => {
  const h = hospital("pharmacy"), patient = h.patients[0], [paracetamol, , cetirizine] = h.medicines;
  let page: Page, api: Client, rx: { id: string; rxNo: string }, bill: { invoiceNo: string; id: string };
  test.beforeAll(async ({ browser }) => {
    rx = await givenPrescription(h, patient, [{ ...paracetamol, quantity: 10 }, { ...cetirizine, quantity: 5 }]);
    page = await at(browser, h, "PHARMACIST"); api = await apiAs(h.people.PHARMACIST);
  });
  test.afterAll(async () => { await page.context().close(); noTroubles(); });
  const onHand = async (id: string) => Number((await sql(h.tenantId, "SELECT sum(qty_on_hand) AS n FROM hms.stock_batches WHERE medicine_id = $1", [id]))[0].n);
  const ledger = async (id: string) => Number((await sql(h.tenantId, "SELECT sum(qty) AS n FROM hms.stock_movements WHERE medicine_id = $1", [id]))[0].n);

  test("opens the drawer and sells the prescription", async () => {
    await openCounter(page, 500);
    await loadPrescription(page, patient.fullName);
    await expect(page.getByText(rupees(3_500)).first()).toBeVisible(); // 10 × ₹2 and 5 × ₹3
    await look(page, "cart");
    await charge(page, 50);
    await expect(dialog(page)).toContainText(/₹\s?15/); // change from fifty
    await look(page, "sold");
    const [sale] = await sql(h.tenantId, "SELECT d.id, i.id AS invoice_id, i.invoice_no, i.total_paise, i.paid_paise FROM hms.dispenses d JOIN hms.invoices i ON i.tenant_id = d.tenant_id AND i.id = d.invoice_id WHERE d.consultation_id = $1", [rx.id]);
    expect(sale).toMatchObject({ total_paise: 3_500, paid_paise: 3_500 });
    bill = { invoiceNo: sale.invoice_no, id: sale.invoice_id };
    expect([await onHand(paracetamol.id), await onHand(cetirizine.id)]).toEqual([990, 395]);
    await page.keyboard.press("Escape");
  });

  test("does not sell the same prescription again", async () => {
    expect((await ok(api("GET", "/pharmacy/prescriptions"))).map((r: { id: string }) => r.id)).not.toContain(rx.id);
    expect((await api("POST", "/pos/sales", { patientId: patient.id, consultationId: rx.id, items: [{ medicineId: paracetamol.id, qty: 10 }], payments: [] })).status).toBe(409);
  });

  test("takes four tablets back and returns the money", async () => {
    await takeReturn(page, bill.invoiceNo, { medicine: "Paracetamol", qty: 4 }, "Doctor stopped the medicine");
    await expect(dialog(page)).toContainText(rupees(800));
    await look(page, "return saved");
    expect(await onHand(paracetamol.id)).toBe(994);
    expect(await ledger(paracetamol.id)).toBe(994);
    const [ret] = await sql(h.tenantId, "SELECT amount_paise, refund_method FROM hms.sale_returns");
    expect(ret).toMatchObject({ amount_paise: 800, refund_method: "CASH" });
    await page.keyboard.press("Escape");
  });

  test("prints the bill again", async () => {
    const [sale] = await ok(api("GET", `/pos/sales?q=${encodeURIComponent(bill.invoiceNo)}`));
    expect((await paper(page, async () => { await page.goto("/pharmacy/pos"); await page.getByRole("button", { name: /recent sales/i }).click(); await dialog(page).getByRole("row", { name: new RegExp(sale.invoice.invoiceNo) }).or(dialog(page).getByRole("listitem").filter({ hasText: sale.invoice.invoiceNo })).getByRole("button").first().click(); await dialog(page).getByRole("button", { name: /pdf|print|a4|receipt/i }).first().click(); })).length).toBeGreaterThan(3_000);
  });

  test("closes the drawer, and it knows what should be in it", async () => {
    await page.goto("/pharmacy/pos");
    await closeCounter(page, 527); // 500 + 35 − 8
    await expect.poll(async () => (await sql(h.tenantId, "SELECT expected_cash_paise, counted_cash_paise FROM hms.pos_shifts WHERE closed_at IS NOT NULL"))[0]).toMatchObject({ expected_cash_paise: 52_700, counted_cash_paise: 52_700 });
  });
});
