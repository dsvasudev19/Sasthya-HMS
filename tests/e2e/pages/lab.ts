// The laboratory: orders, results, alerts.
import { expect, type Locator, type Page } from "@playwright/test";
import { choosePatient, dialog, look, open } from "./kit";

export async function orderTests(page: Page, patient: { fullName: string; patientNo: string }, tests: string[]) {
  await open(page, "/lab", /^laboratory/i);
  await page.getByRole("button", { name: /new (lab )?order/i }).first().click();
  const d = dialog(page);
  await choosePatient(d, patient);
  for (const t of tests) { await d.getByRole("combobox", { name: /order a lab test/i }).fill(t); await page.getByRole("option", { name: new RegExp(`^${t}`, "i") }).first().click(); }
  await look(page, "new order");
  await d.getByRole("button", { name: /^(take ₹.* and order|create order)/i }).click();
  await expect(page.getByRole("dialog", { name: patient.fullName })).toBeVisible(); // the order that was made opens by itself
}
export async function openOrder(page: Page, orderNo: string): Promise<Locator> {
  await open(page, "/lab", /^laboratory/i);
  await page.getByRole("tab", { name: /^all orders/i }).click();
  const row = page.getByRole("row", { name: new RegExp(orderNo) }).first();
  await row.getByRole("button").or(row.getByRole("link")).first().click();
  const d = dialog(page);
  await expect(d).toContainText(orderNo);
  return d;
}
export async function enterResults(order: Locator, values: Record<string, string>) {
  for (const [test, value] of Object.entries(values)) await order.getByLabel(test, { exact: true }).getByRole("textbox").fill(value);
}
