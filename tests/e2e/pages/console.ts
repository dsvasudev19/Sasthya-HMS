// The operators' console (apps/web-platform).
import { expect, type Page } from "@playwright/test";
import { look, open, pick } from "./kit";

/** The seven steps of taking on a hospital. Gives back the invitation for its administrator. */
export async function onboard(page: Page, o: { name: string; admin: string; phone: string; plan: RegExp }): Promise<string> {
  await open(page, "/hospitals/new", /onboard an organi[sz]ation/i);
  const next = () => page.getByRole("button", { name: /^continue$/i }).click(), at = (heading: RegExp) => expect(page.getByRole("heading", { level: 2, name: heading }).first()).toBeVisible();
  const fill = async (label: RegExp, value: string) => page.getByRole("textbox", { name: label }).first().fill(value);
  await fill(/^display name/i, o.name); await fill(/registered legal name/i, `${o.name} Pvt Ltd`); await fill(/clinical establishment/i, "CE/2026/0099"); await fill(/number of beds/i, "20");
  await next(); await at(/address/i);
  await fill(/address line 1/i, "4 Sample Street"); await fill(/^city/i, "Pune"); await pick(page, /^state/i, /maharashtra/i); await fill(/pincode/i, "411001"); await fill(/official email/i, "office@sample-hospital.invalid");
  await look(page, "address");
  await next(); await at(/admin/i);
  await fill(/^full name/i, o.admin); await fill(/designation/i, "Director"); await fill(/mobile number/i, o.phone); await fill(/^official email/i, "director@sample-hospital.invalid");
  await next(); await at(/plan/i);
  await pick(page, /^plan/i, o.plan); await pick(page, /account starts as/i, /^active/i);
  await look(page, "plan");
  await next(); await at(/modules/i);
  await look(page, "modules");
  await next(); await at(/agreements/i);
  // The service agreement and the data processing agreement are both ticked to begin with, each with its own signatory.
  for (const i of [0, 1]) for (const [label, value] of [[/signed by/i, o.admin], [/^designation/i, "Director"], [/signatory email/i, "director@sample-hospital.invalid"], [/document reference/i, `FILE-1${i}`]] as const) await page.getByRole("textbox", { name: label }).nth(i).fill(value);
  await page.getByRole("checkbox", { name: /i confirm that signed copies/i }).check();
  await look(page, "agreements");
  await next(); await at(/review/i);
  await look(page, "review");
  await page.getByRole("button", { name: /create organi[sz]ation/i }).click();
  await expect(page.getByText(/has been onboarded/i)).toBeVisible();
  await look(page, "onboarded");
  return /https?:\/\/[^\s"]+\/join#[\w-]+/.exec(await page.locator("body").innerText())![0];
}
export async function findHospital(page: Page, name: string) {
  await open(page, "/hospitals", /organi[sz]ations/i);
  await page.getByRole("textbox", { name: /search/i }).fill(name);
  const row = page.getByRole("row", { name: new RegExp(name) }).first();
  await row.getByRole("link").or(row.getByRole("cell")).first().click();
  await expect(page.getByRole("heading", { name }).first()).toBeVisible();
}
export async function invoicesPage(page: Page) { await open(page, "/invoices", /^invoices/i); }
export async function payInvoice(page: Page, hospital: string, reference: string) {
  await invoicesPage(page);
  const row = page.getByRole("row", { name: new RegExp(hospital) }).first();
  await row.getByRole("link").or(row.getByRole("button")).or(row.getByRole("cell")).first().click();
  const d = page.getByRole("dialog").last();
  await d.getByLabel(/payment reference/i).fill(reference);
  await look(page, "invoice");
  await d.getByRole("button", { name: /record payment/i }).click();
  await expect(d).toBeHidden();
}
