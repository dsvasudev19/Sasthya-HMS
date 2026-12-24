// The medicine counter.
import { expect, type Page } from "@playwright/test";
import { dialog, look, open } from "./kit";

export async function openCounter(page: Page, cash: number) {
  await page.goto("/pharmacy/pos");
  await page.getByRole("button", { name: /^open shift$/i }).first().click();
  const d = dialog(page);
  await d.getByRole("textbox").first().fill(String(cash));
  await d.getByRole("button", { name: /start selling|open shift/i }).last().click();
  await expect(page.getByRole("textbox", { name: /scan or type a medicine/i }).or(page.getByRole("combobox", { name: /scan or type a medicine/i })).first()).toBeVisible();
  await look(page, "");
}
export async function loadPrescription(page: Page, patient: string) {
  await page.getByRole("button", { name: /^prescriptions/i }).or(page.getByRole("tab", { name: /^prescriptions/i })).first().click();
  await expect(page.getByText(patient).first()).toBeVisible();
  await look(page, "prescriptions");
  await page.getByRole("button", { name: /^(load|dispense|sell)/i }).first().click();
}
/** Pays in cash and finishes the sale that is in the cart. */
export async function charge(page: Page, cash: number) {
  await page.getByRole("textbox", { name: /^cash amount/i }).first().fill(String(cash));
  await page.getByRole("button", { name: /^charge/i }).click();
}
export async function closeCounter(page: Page, counted: number) {
  await page.getByRole("button", { name: /close shift/i }).first().click();
  const d = dialog(page);
  await d.getByRole("textbox").first().fill(String(counted));
  await look(page, "close shift");
  await d.getByRole("button", { name: /close/i }).last().click();
}
/** Takes back some of what was sold on a bill and gives the money back in cash. */
export async function takeReturn(page: Page, invoiceNo: string, back: { medicine: string; qty: number }, reason: string) {
  await open(page, "/pharmacy/returns", /^returns/i);
  await page.getByRole("textbox", { name: /find a sale/i }).first().fill(invoiceNo);
  await page.getByRole("row", { name: new RegExp(invoiceNo) }).getByRole("button").first().click();
  const d = dialog(page, /return/i);
  await d.getByRole("textbox", { name: new RegExp(back.medicine, "i") }).fill(String(back.qty));
  await d.getByLabel(/^reason/i).fill(reason);
  await look(page, "return");
  await d.getByRole("button", { name: /^take back/i }).click();
  await expect(dialog(page, /saved/i)).toBeVisible();
}
