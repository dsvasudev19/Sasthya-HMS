// Signing up, joining, signing in with a second step.
import { createHmac } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { look } from "./kit";

export async function signUp(page: Page, o: { hospital: string; owner: string; phone: string; password: string; plan: RegExp }) {
  await page.goto("/signup");
  await page.getByRole("radio", { name: /^hospital/i }).click();
  await page.getByLabel(/^name of the hospital/i).fill(o.hospital);
  await page.getByLabel(/^your name/i).fill(o.owner);
  await page.getByLabel(/mobile number/i).fill(o.phone);
  await page.getByRole("button", { name: /^change$/i }).click();
  await page.getByRole("radiogroup", { name: /plan after the trial/i }).getByRole("radio", { name: o.plan }).click();
  await look(page, "");
  await page.getByRole("button", { name: /send me the code/i }).click();
  await expect(page.getByLabel(/code sent to your phone/i)).toHaveValue(/^\d{6}$/); // filled in by itself where codes are not really sent
  await page.getByLabel(/choose a password/i).fill(o.password);
  await look(page, "code sent");
  await page.getByRole("button", { name: /open my account/i }).click();
  await expect(page.getByRole("navigation").first()).toBeVisible();
}
/** Opens an invitation as somebody who has never used Swasthya. */
export async function join(page: Page, link: string, password: string) {
  await page.goto(link);
  await expect(page.getByRole("heading", { name: /^join/i })).toBeVisible();
  await look(page, "");
  await page.getByLabel(/^new password(?! again)/i).fill(password);
  await page.getByLabel(/^new password again/i).fill(password);
  await page.getByRole("button", { name: /create my account and join/i }).click();
  await expect(page.getByRole("navigation").first()).toBeVisible();
}
/** What an authenticator app shows for a key (RFC 6238, 30 seconds, 6 digits). */
export function authenticatorCode(key: string, at = Date.now()) {
  const bits = [...key.replace(/[\s=]/g, "")].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join(""), secret = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const step = Buffer.alloc(8); step.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", secret).update(step).digest(), from = h[19]! & 15;
  return String((h.readUInt32BE(from) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
/** The first sign-in of an operator: the second step has to be set up before anything else opens. */
export async function setUpSecondStep(page: Page): Promise<string> {
  await page.getByRole("button", { name: /^set up$/i }).click();
  const key = /key instead: ([A-Z2-7 ]{16,})/.exec(await page.getByText(/enter this key/i).innerText())![1]!.trim();
  await look(page, "second step");
  await page.getByRole("textbox", { name: /6-digit code/i }).fill(authenticatorCode(key));
  await page.getByRole("button", { name: /turn on/i }).click();
  await page.getByRole("button", { name: /i have saved them/i }).click();
  return key;
}
