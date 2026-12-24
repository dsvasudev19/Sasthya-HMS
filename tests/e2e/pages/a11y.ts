// Every screen a journey visits is checked with axe-core (WCAG 2.1 A and AA). What it finds is written down per screen; a11y-report.ts prints it at the end.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";

const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
export const FOUND = path.join(path.dirname(fileURLToPath(import.meta.url)), "../report/accessibility.jsonl");
export interface Finding { screen: string; rule: string; impact: string; help: string; nodes: { target: string; html: string; why: string }[] }
/** "/patients/3f2…" and "/patients/9a1…" are one screen. */
const screenOf = (url: string) => { const u = new URL(url), tab = u.searchParams.get("tab"); return u.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id") + (tab ? `?tab=${tab}` : ""); };
const done = new Set<string>(), quiet = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function checkAccessibility(page: Page, name?: string) {
  const title = await page.getByRole("dialog").last().getAttribute("aria-label", { timeout: 50 }).catch(() => null);
  const screen = `${page.url().startsWith(process.env["E2E_OPS"]!) ? "operator " : ""}${screenOf(page.url())}${name ? ` (${name})` : title ? ` (dialog)` : ""}`;
  if (done.has(screen)) return;
  done.add(screen);
  await quiet(350); // colours are still fading in just after a page or dialog opens, and would be measured half way
  if (process.env["E2E_SHOW"]) { mkdirSync(path.join(path.dirname(FOUND), "screens"), { recursive: true }); await page.screenshot({ path: path.join(path.dirname(FOUND), "screens", `${screen.replace(/[^\w]+/g, "-").replace(/^-|-$/g, "") || "home"}.png`) }); }
  // Injected through the browser's own protocol, not as a script tag, so the pages keep their real content security policy.
  await page.evaluate(axe);
  // With a dialog open only the dialog can be used, so only it is judged; the page behind it has had its turn.
  const violations = await page.evaluate(async () => (await (window as any).axe.run([...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].at(-1) ?? document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], resultTypes: ["violations"] })).violations.map((v: any) => ({ rule: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 5).map((n: any) => ({ target: n.target.join(" "), html: n.html.slice(0, 200), why: (n.any[0] ?? n.all[0] ?? n.none[0])?.message ?? "" })) })));
  mkdirSync(path.dirname(FOUND), { recursive: true });
  appendFileSync(FOUND, `${JSON.stringify({ screen })}\n${violations.map((v: Finding) => `${JSON.stringify({ ...v, screen })}\n`).join("")}`);
}
