// Puts together all that a built server needs to run, and nothing else: its bundle and the npm packages it loads, with what those need in turn.
//   pnpm --filter @hms/api build && node scripts/server-files.mjs api /srv/hms-api      then: cd /srv/hms-api && node dist/server.js
// pnpm's own `deploy` copies the packages of the whole workspace, phone apps included, which has no place on a server.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, ".."), [app, target] = process.argv.slice(2);
if (!["api", "worker"].includes(app) || !target) { console.error("usage: node scripts/server-files.mjs api|worker <new folder>"); process.exit(2); }
const out = path.resolve(target), home = path.join(root, "apps", app), json = (dir) => JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
if (existsSync(out) && readdirSync(out).length) { console.error(`${out} is not empty`); process.exit(1); }
if (!existsSync(path.join(home, "dist"))) { console.error(`Build it first: pnpm --filter @hms/${app} build`); process.exit(1); }
const store = realpathSync(path.join(root, "node_modules/.pnpm")), seen = new Set();

/** One package: its own folder, links to the packages it depends on, and those packages. */
function take(dir) {
  const real = realpathSync(dir), rel = path.relative(store, real);
  if (rel.startsWith("..")) throw new Error(`${dir} is not one of pnpm's packages`);
  if (seen.has(rel)) return rel;
  seen.add(rel); cpSync(real, path.join(out, "node_modules/.pnpm", rel), { recursive: true, verbatimSymlinks: true, filter: (f) => !/\.(map|d\.ts|d\.mts|d\.cts|md)$/.test(f) });
  const p = json(real), beside = path.join(store, rel.split(path.sep)[0], "node_modules");
  const peers = Object.keys(p.peerDependencies ?? {}).filter((n) => !p.peerDependenciesMeta?.[n]?.optional);
  for (const name of new Set([...Object.keys(p.dependencies ?? {}), ...Object.keys(p.optionalDependencies ?? {}), ...peers])) {
    const from = path.join(beside, name);
    if (!existsSync(from)) { if (p.dependencies?.[name] && !p.optionalDependencies?.[name]) throw new Error(`${p.name} needs ${name}, which is not installed`); continue; }
    const link = path.join(out, "node_modules/.pnpm", rel.split(path.sep)[0], "node_modules", name), to = path.join(out, "node_modules/.pnpm", take(from));
    if (link === to || existsSync(link)) continue;
    mkdirSync(path.dirname(link), { recursive: true }); symlinkSync(path.relative(path.dirname(link), to), link);
  }
  return rel;
}

const mine = json(home), wanted = json(path.join(home, "dist")).loads;
for (const name of wanted) {
  const link = path.join(out, "node_modules", name), to = path.join(out, "node_modules/.pnpm", take(path.join(home, "node_modules", name)));
  mkdirSync(path.dirname(link), { recursive: true }); symlinkSync(path.relative(path.dirname(link), to), link);
}
cpSync(path.join(home, "dist"), path.join(out, "dist"), { recursive: true });
writeFileSync(path.join(out, "package.json"), `${JSON.stringify({ name: mine.name, private: true, type: "module", dependencies: Object.fromEntries(wanted.map((n) => [n, mine.dependencies[n]])) }, null, 2)}\n`);
console.log(`${mine.name}: ${wanted.length} packages loaded, ${seen.size} with what they need, in ${out}`);
