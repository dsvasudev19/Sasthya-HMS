// Everything CI checks, in one command: pnpm verify. Goes on after a failure, so one run shows all of them.
import { spawnSync } from "node:child_process";
import { browserPath } from "../tests/e2e/browser.mjs";
import { root, template, urls } from "./testdb.mjs";

const win = process.platform === "win32", results = [];
const step = (name, cmd, args, env = {}) => { console.log(`\n── ${name} ──`); const t = Date.now(), r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: win && cmd === "pnpm", env: { ...process.env, TURBO_UI: "stream", ...env } }); results.push({ name, ok: r.status === 0, s: Math.round((Date.now() - t) / 1000) }); };
let db; try { db = urls(await template()); } catch (e) { console.error(`migrations: ${e.message}`); process.exit(1); }
step("migrations build what schema.prisma says", "pnpm", ["db:check"], db);
step("every setting is described", process.execPath, ["scripts/check-env.mjs"]);
step("licences of others", process.execPath, ["scripts/notices.mjs", "--check"]);
step("types", "pnpm", ["typecheck"]);
step("lint", "pnpm", ["lint"]);
step("tests", process.execPath, ["scripts/test.mjs"]);
step("builds", "pnpm", ["build"]);
// The journeys through the screens need a browser: Playwright's own (pnpm --filter @hms/e2e exec playwright install chromium) or the one E2E_CHROMIUM names.
if (browserPath()) step("journeys in the browser", process.execPath, ["tests/e2e/run.mjs"], { E2E_SKIP_BUILD: "1" }); else console.log("\n── journeys in the browser ──\nleft out: no browser here (E2E_CHROMIUM, or Playwright's own)");
step("known vulnerabilities in what we ship", process.execPath, ["scripts/audit.mjs"]);
console.log(`\n${results.map((r) => `${r.ok ? "ok    " : "FAILED"} ${r.name} (${r.s} s)`).join("\n")}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
