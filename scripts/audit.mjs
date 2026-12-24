// Known vulnerabilities (pnpm audit), sorted by whether they can be reached. Fails on a high or critical one in what runs on a server or in a browser. The
// rest are in tools that only developers run (Expo's, Prisma's command line) or in the phone apps, whose versions Expo decides: listed, to be read.
import { spawnSync } from "node:child_process";
import path from "node:path";

const r = spawnSync("pnpm", ["audit", "--json"], { cwd: path.join(import.meta.dirname, ".."), encoding: "utf8", maxBuffer: 1 << 28, shell: process.platform === "win32" });
let all; try { all = Object.values(JSON.parse(r.stdout).advisories ?? {}); } catch { console.error(`pnpm audit gave no answer: ${(r.stderr || r.stdout).slice(0, 500)}`); process.exit(1); }
const served = /^apps__(api|worker|web-admin|web-platform)>/, tool = />?(prisma|@prisma\/config|vite|typescript|tsx|esbuild)(>|$)/;
const runs = [], tools = [];
for (const a of all) {
  const paths = (a.findings ?? []).flatMap((f) => f.paths), here = paths.filter((p) => served.test(p) && !tool.test(p));
  (here.length ? runs : tools).push({ level: a.severity, what: `${a.module_name} ${[...new Set((a.findings ?? []).map((f) => f.version))].join(", ")}: ${a.title}, fixed in ${a.patched_versions}`, by: (here[0] ?? paths[0] ?? "").replaceAll("__", "/") });
}
const show = (title, xs) => { console.log(`\n${title}: ${xs.length || "none"}`); for (const x of xs) console.log(`  ${x.level.padEnd(8)} ${x.what}\n           ${x.by}`); };
show("In what runs on servers and in browsers", runs); show("In developers' tools and the phone apps", tools);
process.exit(runs.some((x) => x.level === "high" || x.level === "critical") ? 1 : 0);
