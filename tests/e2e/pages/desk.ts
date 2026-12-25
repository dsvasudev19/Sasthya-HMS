// Front office: registering, booking, checking in.
import { expect, type Page } from "@playwright/test";
import { choose } from "./billing";
import { choosePatient, dialog, look, open, pick, settled, todayIst } from "./kit";

export async function registerPatient(page: Page, p: { fullName: string; phone?: string; gender?: "Female" | "Male"; years?: number }) {
  await open(page, "/patients", /^patients$/i);
  await page.getByRole("button", { name: /(register|new|add) (a )?patient/i }).first().click();
  const d = dialog(page);
  await d.getByLabel(/full name/i).fill(p.fullName);
  if (p.phone) await d.getByLabel(/mobile/i).fill(p.phone);
  if (p.gender) await choose(d, /gender/i, new RegExp(`^${p.gender}$`));
  if (p.years) await d.getByLabel(/^age in years/i).fill(String(p.years));
  await look(page, "register patient");
  await d.getByRole("button", { name: /^register patient$/i }).click();
  await expect(d).toBeHidden();
}
/** Books from the appointments page. With `slot` the first free time of a doctor who keeps hours is taken, tomorrow; otherwise the time now. */
export async function book(page: Page, o: { patient: { fullName: string; patientNo: string }; doctor: RegExp; slot?: boolean; reason?: string }) {
  await open(page, "/appointments", /appointments/i);
  await page.getByRole("button", { name: /(add|new|book) (an )?appointment/i }).first().click();
  const d = dialog(page);
  await choosePatient(d, o.patient);
  await pick(d, /^doctor/i, o.doctor);
  if (o.slot) { await d.getByLabel(/^day/i).fill(todayIst(1)); await d.getByRole("button", { name: /^\d{1,2}:\d\d ?(am|pm)/i }).and(d.locator(":enabled")).first().click(); }
  if (o.reason) await d.getByLabel(/reason for/i).fill(o.reason);
  await look(page, "new appointment");
  await d.getByRole("button", { name: /^(book|add appointment)/i }).last().click();
  await expect(d).toBeHidden();
}
/** The row of a patient in today's list. */
export async function visitRow(page: Page, patient: string) {
  await open(page, "/appointments", /appointments/i);
  await page.getByRole("radiogroup", { name: /show as/i }).getByRole("radio", { name: /^list$/i }).click();
  const row = page.getByRole("row", { name: new RegExp(patient) }).first();
  await expect(row).toBeVisible();
  return row;
}
export async function rowAction(page: Page, patient: string, action: RegExp) {
  const row = await visitRow(page, patient);
  await row.getByRole("button", { name: /actions/i }).click();
  await page.getByRole("button", { name: action }).or(page.getByRole("menuitem", { name: action })).first().click();
}
/** Check-in at the desk: the patient is found by what is typed into the box where a scanner writes too, and pays now or later. */
export async function checkIn(page: Page, patient: { fullName: string; patientNo: string }, pays: RegExp = /^pay later/i) {
  await page.goto("/checkin"); await settled(page);
  const box = page.getByRole("combobox", { name: /find a patient/i });
  await box.fill(patient.patientNo); await box.press("Enter");
  const sheet = page.getByRole("region", { name: /^check in$/i });
  await expect(sheet).toContainText(patient.fullName);
  await look(page, "arrival sheet");
  await sheet.getByRole("button", { name: pays }).click();
  await expect(page.getByRole("region", { name: /^checked in$/i })).toContainText(patient.fullName);
}
