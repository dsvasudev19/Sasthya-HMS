// Inpatients: the chart, deposits, discharge, the final bill.
import { expect, type Page } from "@playwright/test";
import { dialog, look, pick } from "./kit";

export async function recordVitals(page: Page, v: Record<string, string>) {
  await page.getByRole("button", { name: /^record observations/i }).click();
  const d = dialog(page, /^observations for/i);
  for (const [k, x] of Object.entries(v)) await d.getByLabel(new RegExp(`^${k}`, "i")).first().fill(x);
  await look(page, "observations");
  await d.getByRole("button", { name: /save observations/i }).click();
  await expect(d).toBeHidden();
}
export async function writeNote(page: Page, kind: RegExp, text: string) {
  await page.getByRole("tab", { name: /^notes/i }).click();
  const which = page.getByRole("group", { name: /kind of entry/i }).getByRole("button", { name: kind });
  if (await which.isVisible().catch(() => false)) await which.click();
  await page.getByRole("textbox", { name: kind }).fill(text);
  await page.getByRole("button", { name: /^save$/i }).click();
  await expect(page.getByText(text).first()).toBeVisible();
}
export async function takeDeposit(page: Page, rupees: number) {
  await page.getByRole("button", { name: /take a deposit/i }).click();
  const d = dialog(page);
  await d.getByLabel(/amount/i).first().fill(String(rupees));
  await d.getByRole("button", { name: /^cash$/i }).click();
  await look(page, "deposit");
  await d.getByRole("button", { name: /^take ₹/i }).click();
}
/** The discharge page from top to bottom: the summary, the medicines to take home, and a last look before it is signed. */
export async function discharge(page: Page, o: { diagnosis: string; course: string; medicine: { name: string; dose: string; howOften: string; days: number } }) {
  await page.getByRole("tab", { name: /^discharge/i }).click();
  await page.getByRole("combobox", { name: /final diagnosis/i }).fill(o.diagnosis); await page.getByLabel(/course in hospital/i).fill(o.course);
  await page.getByRole("combobox", { name: /name of the medicine/i }).fill(o.medicine.name);
  await page.getByRole("option", { name: new RegExp(o.medicine.name) }).first().click();
  await page.getByLabel(/^dose/i).fill(o.medicine.dose); await page.getByLabel(/^how often/i).fill(o.medicine.howOften); await page.getByLabel(/^days/i).fill(String(o.medicine.days));
  await look(page, "discharge");
  await page.getByRole("button", { name: /^discharge$/i }).click();
  await page.getByRole("button", { name: /^yes, discharge/i }).click();
  await expect(page.getByRole("dialog", { name: /^discharged/i })).toBeVisible();
}
export async function finalBill(page: Page, method: RegExp) {
  await page.getByRole("button", { name: /prepare the final bill/i }).first().click();
  const d = dialog(page, /final bill/i);
  await expect(d.getByText(/left to collect/i)).toBeVisible();
  await pick(d, /collect now/i, method);
  if (await d.getByLabel(/reference/i).isVisible().catch(() => false)) await d.getByLabel(/reference/i).fill("UTR123456");
  await look(page, "final bill");
  await d.getByRole("button", { name: /raise the final bill/i }).click();
  await expect(page.getByRole("dialog", { name: /^final bill .*\d/i }).getByRole("button", { name: /open the bill/i })).toBeVisible();
}
