// The doctor's side: allergies, the consultation, signing.
import { expect, type Page } from "@playwright/test";
import { dialog, look, open } from "./kit";

export async function recordAllergy(page: Page, patientId: string, allergy: string, reaction: string) {
  await open(page, `/patients/${patientId}`, /.+/);
  await page.getByRole("region", { name: /allergies/i }).getByRole("button", { name: /edit|record|change/i }).click();
  const d = dialog(page, /allergies/i), none = d.getByRole("checkbox", { name: /no known allergies/i });
  if (await none.isChecked()) await none.uncheck();
  await d.getByLabel(/allergic to/i).fill(allergy); await d.getByRole("button", { name: /^add$/i }).click();
  await d.getByLabel(new RegExp(`reaction to ${allergy}`, "i")).fill(reaction);
  await look(page, "allergies");
  await d.getByRole("button", { name: /save allergies/i }).click();
  await expect(d).toBeHidden();
}
/** From the queue on the first page into the consultation. */
export async function callPatient(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(`(call|open|start).*${name}`, "i") }).first().click();
  await expect(page).toHaveURL(/\/consult\//);
  await expect(page.getByRole("heading", { name }).first()).toBeVisible();
  await look(page, "");
}
export async function writeNotes(page: Page, n: { complaints: string; diagnosis: string; advice?: string }) {
  await page.getByRole("textbox", { name: /what the patient says/i }).fill(n.complaints);
  await page.getByRole("combobox", { name: /^diagnosis/i }).fill(n.diagnosis); await page.keyboard.press("Enter");
  if (n.advice) await page.getByRole("textbox", { name: /^advice/i }).fill(n.advice);
}
export async function prescribe(page: Page, medicine: string, o: { days?: number; quantity: number }) {
  const box = page.getByRole("combobox", { name: /add a medicine/i });
  await box.fill(medicine);
  await page.getByRole("option", { name: new RegExp(medicine) }).first().click();
  if (o.days) await page.getByLabel(new RegExp(`^days of ${medicine}`, "i")).fill(String(o.days));
  await page.getByLabel(new RegExp(`^quantity of ${medicine}`, "i")).fill(String(o.quantity));
}
export const sign = (page: Page) => page.getByRole("button", { name: /^check and sign/i }).click();
/** The warning shown before a signature: every red alert gets the reason, every amber one its tick. */
export async function goAheadWith(page: Page, reason: string) {
  const d = dialog(page, /check and sign/i);
  await expect(d).toBeVisible();
  for (const other of await d.getByRole("button", { name: /^(another|other) reason/i }).all()) await other.click();
  for (const box of await d.getByRole("textbox", { name: /your reason/i }).all()) await box.fill(reason);
  for (const tick of await d.getByRole("checkbox").all()) await tick.check();
  await look(page, "before you sign");
  await d.getByRole("button", { name: /^sign only/i }).click();
}
