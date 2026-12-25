// The operators' console (apps/web-platform).
import { expect, type Page } from "@playwright/test";
import { look, open, pick } from "./kit";

/** The seven steps of taking on a hospital. Gives back the invitation for its administrator. */
export async function onboard(page: Page, o: { name: string; admin: string; phone: string; plan: RegExp }): Promise<string> {
  await open(page, "/hospitals/new", /set up a hospital/i);
  const next = () => page.getByRole("button", { name: /^continue$/i }).click(), at = (heading: RegExp) => expect(page.getByRole("heading", { level: 2, name: heading }).first()).toBeVisible();
  const fill = async (label: RegExp, value: string) => page.getByRole("textbox", { name: label }).first().fill(value);
  await fill(/^name(?! of)/i, o.name); await fill(/^registered name/i, `${o.name} Pvt Ltd`); await fill(/clinical establishment/i, "CE/2026/0099"); await fill(/number of beds/i, "20");
  await next(); await at(/address/i);
  await fill(/^address(?!,)/i, "4 Sample Street"); await fill(/^city/i, "Pune"); await pick(page, /^state/i, /maharashtra/i); await fill(/pin code/i, "411001"); await fill(/official email/i, "office@sample-hospital.invalid");
  await look(page, "address");
  await next(); await at(/admin/i);
  await fill(/^full name/i, o.admin); await fill(/^position/i, "Director"); await fill(/mobile number/i, o.phone); await fill(/^official email/i, "director@sample-hospital.invalid");
  await next(); await at(/plan/i);
  await page.getByRole("button", { name: o.plan }).click(); await pick(page, /the account starts/i, /paying/i);
  await look(page, "plan");
  await next(); await at(/modules/i);
  await look(page, "modules");
  await next(); await at(/agreements/i);
  // The service agreement and the data processing agreement are both ticked to begin with, each with its own signatory.
  for (const i of [0, 1]) for (const [label, value] of [[/signed by/i, o.admin], [/^their position/i, "Director"], [/^their email/i, "director@sample-hospital.invalid"], [/^version/i, "2026.1"], [/where the paper is kept/i, `FILE-1${i}`]] as const) await page.getByRole("textbox", { name: label }).nth(i).fill(value);
  await page.getByRole("checkbox", { name: /i confirm that signed copies/i }).check();
  await look(page, "agreements");
  await next(); await at(/check and create/i);
  await look(page, "review");
  await page.getByRole("button", { name: /create the account/i }).click();
  await expect(page.getByRole("heading", { name: /is set up/i })).toBeVisible();
  await look(page, "onboarded");
  return /https?:\/\/[^\s"]+\/join#[\w-]+/.exec(await page.locator("body").innerText())![0];
}
export async function findHospital(page: Page, name: string) {
  await open(page, "/hospitals", /^hospitals/i);
  await page.getByRole("textbox", { name: /find a hospital/i }).fill(name);
  const row = page.getByRole("row", { name: new RegExp(name) }).first();
  await row.getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { name }).first()).toBeVisible();
}
export async function invoicesPage(page: Page) { await open(page, "/invoices", /^invoices/i); }
export async function payInvoice(page: Page, hospital: string, reference: string) {
  await invoicesPage(page);
  const row = page.getByRole("row", { name: new RegExp(hospital) }).first();
  await row.getByRole("button", { name: /record payment/i }).click();
  const d = page.getByRole("dialog").last();
  await d.getByLabel(/payment reference/i).fill(reference);
  await look(page, "invoice");
  await d.getByRole("button", { name: /^record ₹/i }).click();
  await expect(d).toBeHidden();
}
