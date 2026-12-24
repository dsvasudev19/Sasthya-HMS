// Prints what axe-core found on the screens the tests visited. Critical and serious findings fail the run only with E2E_A11Y=strict.
import { existsSync, readFileSync, rmSync } from "node:fs";
import type { FullResult, Reporter } from "@playwright/test/reporter";
import { FOUND, type Finding } from "./pages/a11y";

export default class AccessibilityReport implements Reporter {
  onBegin() { rmSync(FOUND, { force: true }); }
  printsToStdio() { return true; }
  onEnd(): Promise<{ status?: FullResult["status"] } | undefined> {
    if (!existsSync(FOUND)) return Promise.resolve(undefined);
    const rows = readFileSync(FOUND, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Partial<Finding> & { screen: string }), screens = new Set(rows.map((r) => r.screen));
    // The same pair of colours, or the same thing in the menu, shows on every page: one finding, with the screens it is on.
    const found = new Map<string, Finding & { screens: Set<string> }>();
    for (const r of rows) if (r.rule) for (const n of r.nodes!) { const colours = [...n.why.matchAll(/#[0-9a-f]{6}/g)].join(" on "), key = `${r.rule} ${colours || n.target.replace(/:nth-child\(\d+\)/g, "")}`, f = found.get(key) ?? { ...(r as Finding), nodes: [n], screens: new Set<string>() }; f.screens.add(r.screen); found.set(key, f); }
    const bad = [...found.values()].filter((f) => f.impact === "critical" || f.impact === "serious");
    console.log(`\nAccessibility: ${screens.size} screens checked, ${bad.length} critical or serious findings, ${found.size - bad.length} lesser ones${bad.length ? ". Each once, with the screens it is on:" : ""}`);
    for (const f of bad.sort((a, b) => b.screens.size - a.screens.size)) console.log(`  ${f.impact} ${f.rule}: ${f.nodes[0]!.target}\n      ${f.nodes[0]!.why.replace(/\s+/g, " ")}\n      ${f.screens.size > 6 ? `${f.screens.size} screens, first ${[...f.screens].slice(0, 3).join(", ")}` : [...f.screens].join(", ")}`);
    return Promise.resolve(process.env["E2E_A11Y"] === "strict" && bad.length ? { status: "failed" } : undefined);
  }
}
