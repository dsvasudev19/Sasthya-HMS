// Bills, payments, refunds, deposits.
import { expect, type Locator, type Page } from "@playwright/test";
import { choosePatient, dialog, look, open, pick } from "./kit";

/** Opens a bill from the billing page by its number. */
export async function openBill(page: Page, invoiceNo: string): Promise<Locator> {
  await open(page, "/billing", /^billing$/i);
  await page.getByRole("textbox", { name: /search bills/i }).fill(invoiceNo);
  const row = page.getByRole("row", { name: new RegExp(invoiceNo.replace(/[/.]/g, "\\$&")) }).first();
  await row.getByRole("link").or(row.getByRole("button")).or(row.getByRole("cell")).first().click();
  const d = dialog(page, new RegExp(invoiceNo.replace(/[/.]/g, "\\$&")));
  await expect(d).toBeVisible();
  return d;
}
/** Takes the money that is due on the bill that is open. `rupees` for a part of it. */
export async function collect(bill: Locator, how: { method?: RegExp; rupees?: number } = {}) {
  if (how.method) await choose(bill, /paid by|method/i, how.method);
  if (how.rupees === undefined) await bill.getByRole("button", { name: /^(take all|collect)/i }).first().click();
  else { await bill.getByLabel(/^amount/i).first().fill(String(how.rupees)); await bill.getByRole("button", { name: /^(take (?!all)|collect)/i }).first().click(); }
  await expect(bill.getByText(/payment recorded/i).first()).toBeVisible();
}
/** One of a few: buttons side by side, radio buttons or a dropdown. */
export async function choose(scope: Locator, label: RegExp, option: RegExp) {
  const button = scope.getByRole("button", { name: option }).or(scope.getByRole("radio", { name: option })).first();
  if (await button.isVisible().catch(() => false)) return button.click();
  await pick(scope, label, option);
}
export async function newBill(page: Page, patient: { fullName: string; patientNo: string }, item: { find: string; name: RegExp }) {
  await open(page, "/billing", /^billing$/i);
  await page.getByRole("button", { name: /^new bill/i }).first().click();
  const d = dialog(page);
  await choosePatient(d, patient);
  const finder = d.getByLabel(/find an item/i); // a long price list has a search box, a short one shows its items
  if (await finder.isVisible().catch(() => false)) await finder.fill(item.find);
  await page.getByRole("option", { name: item.name }).or(d.getByRole("button", { name: item.name })).first().click();
  await look(page, "new bill");
  return d;
}
