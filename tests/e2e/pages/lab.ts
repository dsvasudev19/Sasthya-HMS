// The laboratory: orders, results, alerts.
import { expect, type Locator, type Page } from "@playwright/test";
import { choosePatient, dialog, look, open } from "./kit";

export async function orderTests(page: Page, patient: { fullName: string; patientNo: string }, tests: RegExp[]) {
  await open(page, "/lab", /^laboratory/i);
  await page.getByRole("button", { name: /new (lab )?order/i }).first().click();
  const d = dialog(page);
  await choosePatient(d, patient);
  for (const t of tests) await d.getByRole("button", { name: t }).or(d.getByRole("checkbox", { name: t })).first().click();
  await look(page, "new order");
  await d.getByRole("button", { name: /^(collect ₹|create order|order)/i }).last().click();
  await expect(d).toBeHidden();
}
export async function openOrder(page: Page, orderNo: string): Promise<Locator> {
  await open(page, "/lab", /^laboratory/i);
  const row = page.getByRole("row", { name: new RegExp(orderNo) }).first();
  await row.getByRole("button").or(row.getByRole("link")).first().click();
  const d = dialog(page, new RegExp(orderNo));
  await expect(d).toBeVisible();
  return d;
}
export async function enterResults(order: Locator, values: Record<string, string>) {
  for (const [test, value] of Object.entries(values)) await order.getByLabel(new RegExp(`result of ${test}`, "i")).fill(value);
}
