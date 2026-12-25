// Runs the API tests in parallel, each lane on its own copy of a freshly migrated database, then the tests of the packages.
//   pnpm test                                everything
//   pnpm test tests/ipd.test.ts money        only these files (a part of the name is enough)
//   TEST_LANES=2 pnpm test                   fewer at once; SHARD=2/3 runs every third file, for CI
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { create, drop, root, template, urls } from "./testdb.mjs";

const api = path.join(root, "apps/api"), logs = path.join(root, "node_modules/.cache/hms-tests"), asked = process.argv.slice(2).filter((a) => a !== "--");
mkdirSync(logs, { recursive: true });
let files = readdirSync(path.join(api, "tests")).filter((f) => f.endsWith(".test.ts"));
if (asked.length) files = files.filter((f) => asked.some((a) => f.includes(path.basename(a).replace(/\.test\.ts$/, ""))));
if (asked.length && !files.length) { console.error("No test file matches."); process.exit(1); }
files.sort((a, b) => statSync(path.join(api, "tests", b)).size - statSync(path.join(api, "tests", a)).size); // the long ones first, so the lanes end together
const [part, parts] = (process.env.SHARD ?? "1/1").split("/").map(Number);
if (parts > 1) files = files.filter((_, i) => i % parts === part - 1);

const lanes = Math.min(files.length, Number(process.env.TEST_LANES) || Math.max(1, Math.min(6, os.availableParallelism())));
const run = (cmd, args, opts) => new Promise((done) => { const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts }); let out = ""; c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { out += d; }); const t = setTimeout(() => c.kill("SIGKILL"), 10 * 60_000); c.on("close", (code) => { clearTimeout(t); done({ code, out }); }); });
const t0 = Date.now(), tpl = await template(), queue = [...files], failed = [];
let pass = 0, fail = 0;
console.log(`${files.length} files in ${lanes} lanes`);

/** The part of a TAP report about one failure: its name and the message under it. */
const reasons = (out) => { const lines = out.split("\n"), found = []; for (let i = 0; i < lines.length; i++) if (/^\s*not ok/.test(lines[i])) { const block = lines.slice(i, i + 45), stop = block.findIndex((l, n) => n > 0 && /^\s*(ok|not ok|# Subtest)/.test(l)), b = stop > 0 ? block.slice(0, stop) : block; if (!b.some((l) => /subtestsFailed/.test(l))) found.push(b.filter((l) => !/duration_ms|^\s*---|^\s*\.\.\.|type:/.test(l)).slice(0, 25).join("\n")); } return found; };

const secret = "test-only-0123456789-abcdef-0123456789-abcdef";
await Promise.all(Array.from({ length: lanes }, async (_, n) => {
  const db = `${tpl}_lane${n}_${process.pid}`;
  await create(db, tpl).catch(async () => { await new Promise((r) => setTimeout(r, 500 * (n + 1))); await create(db, tpl); }); // copying a template allows no one else in for a moment
  for (let f = queue.shift(); f; f = queue.shift()) {
    const at = Date.now(), r = await run(process.execPath, ["--import", "tsx", "--test", "--test-reporter=tap", `tests/${f}`], { cwd: api, env: { ...process.env, ...urls(db), JWT_SECRET: secret, MESSAGING_PROVIDER: "console", NODE_ENV: "test", NODE_TEST_CONTEXT: undefined } });
    writeFileSync(path.join(logs, `${f}.log`), r.out);
    const count = (k) => Number(new RegExp(`^# ${k} (\\d+)`, "m").exec(r.out)?.[1] ?? 0);
    pass += count("pass"); fail += count("fail") + count("cancelled");
    if (r.code !== 0) { failed.push(f); if (!count("fail")) fail++; console.log(`\nFAILED ${f}\n${reasons(r.out).join("\n") || r.out.slice(-2000)}\n`); }
    else console.log(`ok ${f} (${count("pass")}, ${((Date.now() - at) / 1000).toFixed(1)} s)`);
  }
  await drop(db);
}));
console.log(`\nAPI: ${pass} passed, ${fail} failed in ${((Date.now() - t0) / 1000).toFixed(0)} s. Full reports are in ${path.relative(root, logs)}`);
let code = failed.length ? 1 : 0;
if (!asked.length && part === 1) {
  const p = spawn("pnpm", ["-r", "--if-present", "--filter", "./packages/*", "--filter", "@hms/web-admin", "--filter", "@hms/lab-gateway", "test"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (await new Promise((r) => p.on("close", r))) { code = 1; console.log("\nPackage tests failed"); }
  const b = spawn(process.execPath, ["--test", "infra/backup/backup.test.mjs"], { cwd: root, stdio: "inherit" });
  if (await new Promise((r) => b.on("close", r))) { code = 1; console.log("\nBackup tests failed"); }
}
process.exit(code);
