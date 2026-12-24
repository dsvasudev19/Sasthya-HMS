// Inpatients: the chart, deposits, discharge, the final bill.
import { expect, type Page } from "@playwright/test";
import { dialog, look, pick } from "./kit";

export async function recordVitals(page: Page, v: Record<string, string>) {
  await page.getByRole("button", { name: /^vitals/i }).or(page.getByRole("tab", { name: /^vitals/i })).first().click();
  for (const [k, x] of Object.entries(v)) await page.getByLabel(new RegExp(`^${k}`, "i")).first().fill(x);
  await page.getByRole("button", { name: /record vitals|save readings|save vitals/i }).click();
}
export async function writeNote(page: Page, kind: RegExp, text: string) {
  await pick(page, /kind of note/i, kind);
  await page.getByRole("textbox", { name: /note|round|order/i }).or(page.locator("textarea")).first().fill(text);
  await page.getByRole("button", { name: /^save/i }).first().click();
  await expect(page.getByText(text).first()).toBeVisible();
}
export async function takeDeposit(page: Page, rupees: number) {
  await page.getByRole("button", { name: /take a deposit/i }).click();
  const d = dialog(page);
  await d.getByLabel(/amount/i).first().fill(String(rupees));
  await look(page, "deposit");
  await d.getByRole("button", { name: /^(take|receive|record|collect|save)/i }).last().click();
}
export async function discharge(page: Page, o: { diagnosis: string; course: string; medicines: string }) {
  await page.getByRole("button", { name: /^discharge$/i }).first().click();
  const d = dialog(page, /^discharge/i);
  await d.getByLabel(/final diagnosis/i).fill(o.diagnosis); await d.getByLabel(/course in hospital/i).fill(o.course); await d.getByLabel(/medicines to take/i).fill(o.medicines);
  await look(page, "discharge");
  await d.getByRole("button", { name: /^discharge$/i }).click();
  await d.getByRole("button", { name: /^yes, discharge/i }).click();
  await expect(page.getByRole("dialog", { name: /discharged/i })).toBeVisible();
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
