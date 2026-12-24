// Policies, eligibility, claims.
import { expect, type Page } from "@playwright/test";
import { choosePatient, dialog, look, open, pick, todayIst } from "./kit";

export async function addPolicy(page: Page, patientId: string, o: { payer: RegExp; policyNo: string; sumInsured: number }) {
  await open(page, `/patients/${patientId}`, /.+/);
  await page.getByRole("button", { name: /^insurance/i }).or(page.getByRole("tab", { name: /^insurance/i })).first().click();
  await page.getByRole("button", { name: /add policy/i }).click();
  const d = dialog(page);
  await pick(d, /insurer or tpa/i, o.payer);
  await d.getByLabel(/^policy number/i).fill(o.policyNo);
  await d.getByLabel(/valid from/i).fill(todayIst(-100)); await d.getByLabel(/valid until/i).fill(todayIst(200));
  await d.getByLabel(/^sum insured/i).fill(String(o.sumInsured));
  await look(page, "policy");
  await d.getByRole("button", { name: /save policy/i }).click();
  await expect(d).toBeHidden();
}
export async function recordCheck(page: Page, reference: string) {
  await page.getByRole("button", { name: /record a check/i }).first().click();
  const d = dialog(page);
  await pick(d, /what they said/i, /^eligible/i);
  await d.getByLabel(/^reference/i).fill(reference);
  await look(page, "eligibility check");
  await d.getByRole("button", { name: /save check/i }).click();
  await expect(d).toBeHidden();
}
export async function newClaim(page: Page, o: { patient: { fullName: string; patientNo: string }; policy: RegExp; preauth: number; diagnosis: string }) {
  await open(page, "/insurance", /insurance/i);
  await page.getByRole("button", { name: /new claim/i }).click();
  const d = dialog(page);
  await choosePatient(d, o.patient);
  await pick(d, /^policy/i, o.policy);
  await d.getByLabel(/amount to pre-authorise/i).fill(String(o.preauth)); await d.getByLabel(/^diagnosis/i).fill(o.diagnosis);
  await look(page, "new claim");
  await d.getByRole("button", { name: /open claim/i }).click();
  await expect(page).toHaveURL(/\/insurance\/claims\//);
}
/** Presses the next step of a claim and fills in what it asks for. */
export async function claimStep(page: Page, name: RegExp, fill: (d: ReturnType<typeof dialog>) => Promise<void>, wait: RegExp) {
  await page.getByRole("region", { name: /next step/i }).getByRole("button", { name }).click();
  const d = dialog(page);
  await fill(d);
  await look(page, String(name).replace(/[^a-z ]/gi, ""));
  await d.getByRole("button", { name }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(wait);
}
