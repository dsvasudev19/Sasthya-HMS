// What every journey uses: the made-up hospitals, signing in, asking the API and the database directly, and the small gestures of our own controls.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { checkAccessibility } from "./a11y";

export interface Person { id: string; name: string; login: string; password: string }
export interface Patient { id: string; fullName: string; patientNo: string; phone: string }
export interface Hospital { tenantId: string; branchId: string; name: string; people: Record<Role, Person>; patients: [Patient, Patient, Patient]; medicines: [Medicine, Medicine, Medicine] }
export interface Medicine { id: string; name: string; qty: number; pricePaise: number }
export type Role = "OWNER" | "ADMIN" | "DOCTOR" | "NURSE" | "RECEPTIONIST" | "PHARMACIST" | "CASHIER" | "PATHOLOGIST" | "LAB_TECH" | "RADIOLOGIST" | "RADIOLOGIST_2" | "RADIOGRAPHER" | "ACCOUNTANT" | "QUALITY";
const world = (): { hospitals: Record<string, Hospital>; operator: { login: string; password: string } } => JSON.parse(readFileSync(process.env["E2E_WORLD"]!, "utf8"));
export const hospital = (key: string) => world().hospitals[key]!;
export const operator = () => world().operator;
export const WEB = process.env["E2E_WEB"]!, OPS = process.env["E2E_OPS"]!, API = process.env["E2E_API"]!;

// ── the server and the database, without the screen ──
export interface Answer<T = any> { status: number; body: T }
export type Client = <T = any>(method: string, path: string, body?: unknown) => Promise<Answer<T>>;
/** Signs in as somebody and asks the API what they would be told. Never uses the browser's session. */
export async function apiAs(who: { login: string; password: string }): Promise<Client> {
  const ask = async (method: string, path: string, body?: unknown, token?: string) => { const r = await fetch(API + path, { method, headers: { "x-requested-with": "hms", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }), text = await r.text(); return { status: r.status, body: text && /json/.test(r.headers.get("content-type") ?? "") ? JSON.parse(text) : text }; };
  const inside = await ask("POST", "/auth/login", { [who.login.includes("@") ? "email" : "phone"]: who.login, password: who.password });
  if (inside.status !== 200) throw new Error(`${who.login} could not sign in: ${inside.status} ${JSON.stringify(inside.body)}`);
  return (method, path, body) => ask(method, path, body, inside.body.token);
}
/** For the steps a journey needs but is not about: fails at once, with the server's own words. */
export async function ok<T = any>(answer: Promise<Answer<T>>): Promise<T> { const r = await answer; if (r.status < 200 || r.status > 299) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; }

const pg = createRequire(new URL("../../../packages/db/package.json", import.meta.url))("pg");
/** Reads the database as its owner. Row-level security applies to the owner too, so one hospital at a time. */
export async function sql<R = any>(tenantId: string, text: string, params: unknown[] = []): Promise<R[]> {
  const url = new URL(process.env["MIGRATOR_DATABASE_URL"]!); url.search = "";
  const c = new pg.Client({ connectionString: url.toString() }); await c.connect();
  try { await c.query("SELECT set_config('app.tenant_id', $1, false)", [tenantId]); return (await c.query(text, params)).rows; } finally { await c.end(); }
}

// ── the browser ──
/** A desk of its own: its own cookies, and every error a page reports fails the test at the end. */
export async function desk(browser: Browser, o: { baseURL?: string; width?: number } = {}): Promise<Page> {
  const context: BrowserContext = await browser.newContext({ baseURL: o.baseURL ?? WEB, viewport: { width: o.width ?? 1440, height: 900 } }), page = await context.newPage();
  page.on("pageerror", (e) => troubles.push(`${page.url()}: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) troubles.push(`${page.url()}: ${m.text().slice(0, 300)}`); });
  page.on("dialog", (d) => { troubles.push(`${page.url()}: a browser dialog, "${d.message()}"`); void d.dismiss(); });
  return page;
}
const troubles: string[] = [];
export const noTroubles = () => expect(troubles.splice(0), "errors the pages reported").toEqual([]);

export async function signIn(page: Page, who: { login: string; password: string }) {
  await page.goto("/login");
  await page.getByLabel(/(mobile number or email|email or mobile number)/i).fill(who.login);
  await page.getByLabel("Password", { exact: true }).fill(who.password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
}
/** Signed in and on the first page. */
export async function at(browser: Browser, h: Hospital, role: Role): Promise<Page> {
  const page = await desk(browser);
  await signIn(page, h.people[role]);
  await expect(page.getByRole("navigation").first()).toBeVisible();
  return page;
}
/** Opens a page by its address and waits for what it shows. */
export async function open(page: Page, path: string, heading: string | RegExp) {
  await page.goto(path);
  await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
  await settled(page);
  await checkAccessibility(page);
}
export async function settled(page: Page) { await page.waitForLoadState("networkidle").catch(() => undefined); }
/** Looks at the screen as it is now: its accessibility, and a picture when asked for. */
export const look = async (page: Page, name: string) => { await settled(page); await checkAccessibility(page, name); };

export const dialog = (page: Page, title?: string | RegExp): Locator => page.getByRole("dialog", title ? { name: title } : undefined).last();
/** Our dropdown: a button with a name, then an option in a list that opens over the page. */
export async function pick(scope: Page | Locator, label: string | RegExp, option: string | RegExp) {
  const page = "goto" in scope ? scope : scope.page();
  await scope.getByRole("combobox", { name: label }).first().click();
  await page.getByRole("option", { name: option }).first().click();
}
/** The box where a patient is looked for by name, number or phone, wherever it appears. */
export async function choosePatient(scope: Locator, p: { fullName: string; patientNo: string }) {
  await scope.getByRole("combobox", { name: /patient|search/i }).or(scope.getByPlaceholder(/name|phone|patient/i)).first().fill(p.patientNo);
  await scope.page().getByRole("option", { name: new RegExp(p.fullName) }).or(scope.getByRole("button", { name: new RegExp(p.fullName) })).first().click();
}
/** Presses something that opens a paper, and gives back what arrived. */
export async function paper(page: Page, press: () => Promise<void>): Promise<Buffer> {
  const [r] = await Promise.all([page.context().waitForEvent("response", { predicate: (x) => /pdf/.test(x.headers()["content-type"] ?? "") && x.status() === 200 }), press()]);
  const body = await r.body(); expect(body.subarray(0, 5).toString()).toBe("%PDF-");
  await page.waitForTimeout(300); for (const other of page.context().pages()) if (other !== page) await other.close();
  return body;
}
export const rupees = (paise: number) => new RegExp(`₹\\s?${Math.floor(paise / 100).toLocaleString("en-IN")}(\\.${String(paise % 100).padStart(2, "0")})?(?![\\d,])`);
export const todayIst = (plus = 0) => new Date(Date.now() + 19_800_000 + plus * 86_400_000).toISOString().slice(0, 10);
