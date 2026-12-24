// Everything CI checks, in one command: pnpm verify. Goes on after a failure, so one run shows all of them.
import { spawnSync } from "node:child_process";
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
step("known vulnerabilities in what we ship", process.execPath, ["scripts/audit.mjs"]);
console.log(`\n${results.map((r) => `${r.ok ? "ok    " : "FAILED"} ${r.name} (${r.s} s)`).join("\n")}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
