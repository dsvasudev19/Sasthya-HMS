// Every setting the programs read must be in an .env.example, and every setting compose needs in infra/compose/.env.example.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, ".."), read = (f) => readFileSync(path.join(root, f), "utf8");
const files = (dir) => readdirSync(path.join(root, dir), { withFileTypes: true, recursive: true }).filter((e) => e.isFile() && /\.(ts|mjs)$/.test(e.name) && !/\.test\./.test(e.name) && !/node_modules|generated|dist/.test(e.parentPath)).map((e) => path.join(e.parentPath, e.name));
const names = (text, re) => [...text.matchAll(re)].map((m) => m[1]), used = (dirs) => new Set(dirs.flatMap(files).flatMap((f) => names(readFileSync(f, "utf8"), /\benv(?:\[|\.|, )"?([A-Z][A-Z0-9_]{3,})/g).concat(names(readFileSync(f, "utf8"), /\b(?:num|need|setting)\("([A-Z][A-Z0-9_]{3,})"/g))));
const written = (f) => new Set(names(read(f), /^#? ?([A-Z][A-Z0-9_]+)=/gm));
const known = new Set(["NODE_ENV"]), problems = [];
const check = (dirs, examples) => { const have = new Set(examples.flatMap((f) => [...written(f)])); for (const n of used(dirs)) if (!have.has(n) && !known.has(n)) problems.push(`${n} is read in ${dirs.join(", ")} but is not in ${examples.join(" or ")}`); };
check(["apps/api/src"], ["apps/api/.env.example"]);
check(["apps/worker/src"], ["apps/worker/.env.example"]);
check(["packages/notifications/src", "packages/db/src", "packages/ops/src"], ["apps/api/.env.example", "apps/worker/.env.example", "packages/db/.env.example"]);
const compose = new Set(names(read("infra/compose/docker-compose.yml"), /\$\{([A-Z][A-Z0-9_]+)/g)), have = written("infra/compose/.env.example");
for (const n of compose) if (!have.has(n)) problems.push(`${n} is used by infra/compose/docker-compose.yml but is not in its .env.example`);
for (const n of have) if (!compose.has(n)) problems.push(`${n} is in infra/compose/.env.example but docker-compose.yml does not use it`);
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
console.log(`Settings check passed: ${used(["apps/api/src", "apps/worker/src", "packages/notifications/src", "packages/db/src", "packages/ops/src"]).size} settings are described`);
