// Bundles a server for production: our own packages go into one file, everything from npm stays outside and is installed as usual.
//   node scripts/build-server.mjs api|worker|lab-gateway
import { build } from "esbuild";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), app = process.argv[2];
const ENTRIES = { api: { server: "apps/api/src/server.ts", documents: "apps/api/src/documentsCli.ts" }, worker: { worker: "apps/worker/src/index.ts" }, "lab-gateway": { gateway: "apps/lab-gateway/src/index.ts" } }[app];
if (!ENTRIES) { console.error("usage: node scripts/build-server.mjs api|worker|lab-gateway"); process.exit(2); }
const out = path.join(root, "apps", app, "dist");
rmSync(out, { recursive: true, force: true });
const latest = readdirSync(path.join(root, "packages/db/prisma/migrations")).filter((n) => /^\d{14}_/.test(n)).sort().at(-1);

const used = new Set();
await build({
  absWorkingDir: root, entryPoints: ENTRIES, outdir: out, bundle: true, platform: "node", target: "node22", format: "esm", splitting: true, sourcemap: true, logLevel: "info",
  define: { __LATEST_MIGRATION__: JSON.stringify(latest) },
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  plugins: [{ name: "npm-outside", setup(b) { b.onResolve({ filter: /^[^./]/ }, (a) => { if (a.path.startsWith("@hms/") || a.kind === "entry-point" || a.path.startsWith("node:")) return null; used.add(a.path.split("/").slice(0, a.path.startsWith("@") ? 2 : 1).join("/")); return { path: a.path, external: true }; }); } }],
});

// Packages that are looked up while running, such as the fonts for printed papers, do not show as imports.
for (const f of readdirSync(out).filter((n) => n.endsWith(".js"))) for (const m of readFileSync(path.join(out, f), "utf8").matchAll(/\brequire\w*\.resolve\([`"']((?:@[\w.-]+\/)?[\w.-]+)\//g)) used.add(m[1]);

// What the bundle needs at run time, with the versions the workspace asks for.
const wanted = {};
for (const dir of ["apps/api", "apps/worker", ...readdirSync(path.join(root, "packages")).map((d) => `packages/${d}`)]) Object.assign(wanted, JSON.parse(readFileSync(path.join(root, dir, "package.json"), "utf8")).dependencies ?? {});
const builtin = new Set((await import("node:module")).builtinModules), dependencies = {};
for (const name of [...used].sort()) { if (builtin.has(name)) continue; if (!wanted[name]) throw new Error(`${name} is used but no package.json lists it`); dependencies[name] = wanted[name]; }
const mine = JSON.parse(readFileSync(path.join(root, "apps", app, "package.json"), "utf8")).dependencies ?? {};
const missing = Object.keys(dependencies).filter((n) => !mine[n]);
if (missing.length) throw new Error(`apps/${app}/package.json must list what the bundle loads: ${missing.map((n) => `"${n}": "${wanted[n]}"`).join(", ")}`);
writeFileSync(path.join(out, "package.json"), JSON.stringify({ type: "module", loads: Object.keys(dependencies) }, null, 2)); // `loads` is for scripts/server-files.mjs
console.log(`built apps/${app}/dist, database changes up to ${latest}`);
