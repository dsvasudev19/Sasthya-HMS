// End-to-end tests: ten days in the life of a hospital, clicked through in a real browser.
//   pnpm test:e2e                      everything: a throwaway database, the API, both built web apps, the tests, and all of it gone afterwards
//   pnpm test:e2e pharmacy lab         only these files
//   E2E_CHROMIUM=/path/to/chrome       use this browser instead of Playwright's own (pnpm --filter @hms/e2e exec playwright install chromium)
//   E2E_SKIP_BUILD=1                   the web apps in apps/*/dist are up to date
//   E2E_STAY=1                         do not run the tests: say where everything is and keep it up until Ctrl+C, for writing a test
//   E2E_SHOW=1                         keep pictures of every screen, not only of failures
// Needs only what `pnpm test` needs: PostgreSQL and packages/db/.env. Reports land in tests/e2e/report.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { browserPath } from "./browser.mjs";
import { create, drop, root, template, urls } from "../../scripts/testdb.mjs";
import { site } from "./site.mjs";

const here = path.dirname(fileURLToPath(import.meta.url)), browser = browserPath();
if (!browser) { console.error("No browser to test with. Install Playwright's own with `pnpm --filter @hms/e2e exec playwright install chromium`, or set E2E_CHROMIUM to one you have."); process.exit(1); }
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const running = [], scratch = mkdtempSync(path.join(tmpdir(), "hms-e2e-")), db = `${await template()}_e2e_${process.pid}`;
const run = (cmd, args, opts = {}) => new Promise((done) => { const c = spawn(cmd, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32", ...opts }); running.push(c); c.on("close", (code) => done(code ?? 1)); });
let ended = false;
async function end(code) {
  if (ended) return; ended = true;
  for (const c of running) if (c.exitCode === null) c.kill();
  await new Promise((r) => setTimeout(r, 300));
  await drop(db).catch((e) => console.error(`The database ${db} could not be removed: ${e.message}`));
  rmSync(scratch, { recursive: true, force: true });
  process.exit(code);
}
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => void end(130));

try {
  if (!process.env.E2E_SKIP_BUILD) for (const app of ["web-admin", "web-platform"]) if (await run("pnpm", ["--filter", `@hms/${app}`, "build"], { stdio: ["ignore", "ignore", "inherit"] })) throw new Error(`${app} does not build`);
  for (const app of ["web-admin", "web-platform"]) if (!existsSync(path.join(root, "apps", app, "dist/index.html"))) throw new Error(`apps/${app} is not built`);
  await create(db, await template());
  const [apiPort, webPort, opsPort] = [await free(), await free(), await free()], web = `http://127.0.0.1:${webPort}`, ops = `http://127.0.0.1:${opsPort}`, world = path.join(scratch, "world.json");
  const env = { ...process.env, ...urls(db), PORT: String(apiPort), HOST: "127.0.0.1", JWT_SECRET: "e2e-only-0123456789-abcdef-0123456789-abcdef", MESSAGING_PROVIDER: "console", AUTH_DEV_CODES: "true", CORS_ORIGINS: `${web},${ops}`, PUBLIC_WEB_URL: web, DOCUMENTS_DIR: path.join(scratch, "documents"), TRUST_PROXY: "1", LOG_LEVEL: "warn", NODE_ENV: "test", E2E_WORLD: world, E2E_WEB: web, E2E_OPS: ops, E2E_API: `http://127.0.0.1:${apiPort}`, E2E_CHROMIUM: browser };
  const tsx = path.join(root, "apps/api/node_modules/.bin/tsx");
  if (await run(tsx, ["tests/e2e/seed.ts"], { env })) throw new Error("the made-up hospitals could not be created");
  const api = spawn(tsx, ["src/server.ts"], { cwd: path.join(root, "apps/api"), env, stdio: ["ignore", process.env.E2E_API_LOG ? "inherit" : "ignore", "inherit"], shell: process.platform === "win32" }); running.push(api);
  api.on("close", (code) => { if (!ended) { console.error(`the API stopped (${code})`); void end(1); } });
  for (let i = 0; ; i++) { if (await fetch(`${env.E2E_API}/ready`).then((r) => r.ok, () => false)) break; if (i > 150) throw new Error("the API did not start"); await new Promise((r) => setTimeout(r, 200)); }
  await site(path.join(root, "apps/web-admin/dist"), webPort, env.E2E_API, true); await site(path.join(root, "apps/web-platform/dist"), opsPort, env.E2E_API, false);
  mkdirSync(path.join(here, "report"), { recursive: true });
  if (process.env.E2E_STAY) { console.log(Object.entries(env).filter(([k]) => /^E2E_|DATABASE_URL$/.test(k)).map(([k, v]) => `export ${k}='${v}'`).join("\n")); await new Promise(() => undefined); }
  const code = await run(process.execPath, [path.join(here, "node_modules/@playwright/test/cli.js"), "test", ...process.argv.slice(2).filter((a) => a !== "--")], { cwd: here, env });
  await end(code);
} catch (e) { console.error(e.message); await end(1); }
