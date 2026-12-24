// The emergency board.
import { expect, type Locator, type Page } from "@playwright/test";
import { choosePatient, dialog, look, open, pick } from "./kit";

export async function arrival(page: Page, o: { patient: { fullName: string; patientNo: string }; complaint: string; level: RegExp }) {
  await open(page, "/emergency", /^emergency/i);
  await page.getByRole("button", { name: /new arrival/i }).click();
  const d = dialog(page);
  await choosePatient(d, o.patient);
  await d.getByLabel(/what is wrong/i).fill(o.complaint);
  await d.getByRole("button", { name: o.level }).or(d.getByRole("radio", { name: o.level })).first().click();
  await d.getByLabel(/^pulse/i).fill("118"); await d.getByLabel(/spo/i).fill("93");
  await look(page, "arrival");
  await d.getByRole("button", { name: /^(add|register|save|put)/i }).click();
  await expect(d).toBeHidden();
}
export const onBoard = (page: Page, name: string): Locator => page.getByRole("listitem").filter({ hasText: name }).first();
export async function startTreatment(page: Page, name: string) {
  await onBoard(page, name).getByRole("button", { name: /start treatment/i }).click();
  const d = dialog(page);
  await look(page, "start treatment");
  await d.getByRole("button", { name: /start treatment/i }).click();
  await expect(onBoard(page, name)).toContainText(/dev demo|seen by|treated/i);
}
export async function admit(page: Page, name: string, o: { bed: RegExp; doctor: RegExp; diagnosis: string }) {
  await onBoard(page, name).getByRole("button", { name: /^more actions/i }).click();
  await page.getByRole("menuitem", { name: /^admit$/i }).click();
  const d = dialog(page);
  await pick(d, /^bed/i, o.bed); await pick(d, /doctor in charge/i, o.doctor);
  await d.getByRole("combobox", { name: /provisional diagnosis/i }).fill(o.diagnosis);
  await look(page, "admit");
  await d.getByRole("button", { name: /^admit/i }).last().click();
  await expect(page).toHaveURL(/\/ipd\/[\w-]+/); // the ward chart opens
}
