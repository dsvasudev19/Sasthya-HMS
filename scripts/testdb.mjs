// Throwaway databases for tests and checks, built from the repository's own migrations. Needs only packages/db/.env (pnpm db:bootstrap) and a running
// PostgreSQL; works the same on Windows, macOS and Linux.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const pg = createRequire(path.join(root, "packages/db/package.json"))("pg");

const fromFile = () => { try { return Object.fromEntries(readFileSync(path.join(root, "packages/db/.env"), "utf8").split(/\r?\n/).map((l) => /^([A-Z_]+)=(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].replace(/^"|"$/g, "")])); } catch { return {}; } };
const env = { ...fromFile(), ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v)) };
const owner = env.MIGRATOR_DATABASE_URL, app = env.DATABASE_URL;
if (!owner || !app) { console.error("Set MIGRATOR_DATABASE_URL and DATABASE_URL, or run pnpm db:bootstrap first."); process.exit(1); }

const at = (url, name, search = "") => { const u = new URL(url); u.pathname = `/${name}`; u.search = search; return u.toString(); };
export const urls = (name) => ({ DATABASE_URL: at(app, name), MIGRATOR_DATABASE_URL: at(owner, name, "?schema=platform") });
export async function sql(database, ...statements) {
  const c = new pg.Client({ connectionString: at(owner, database), options: "-c search_path=platform -c client_min_messages=warning" });
  await c.connect();
  try { let r; for (const s of statements) r = await c.query(s); return r; } finally { await c.end(); }
}
const folder = path.join(root, "packages/db/prisma/migrations");
export const migrations = () => readdirSync(folder).filter((n) => /^\d{14}_/.test(n)).sort().map((name) => ({ name, sql: readFileSync(path.join(folder, name, "migration.sql"), "utf8") }));

const role = () => new URL(app).username;
export const drop = (name) => sql("postgres", `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
export async function create(name, template) {
  await drop(name);
  await sql("postgres", `CREATE DATABASE "${name}"${template ? ` TEMPLATE "${template}"` : ""}`, `REVOKE ALL ON DATABASE "${name}" FROM PUBLIC`, `GRANT CONNECT ON DATABASE "${name}" TO "${role()}"`);
}
/** A database with every migration applied, kept between runs and rebuilt when a migration changes. */
export async function template() {
  const all = migrations(), sign = createHash("sha256").update(all.map((m) => m.sql).join("\0")).digest("hex").slice(0, 12), where = createHash("sha256").update(root).digest("hex").slice(0, 6);
  const name = `hms_test_${where}_${sign}`;
  const old = (await sql("postgres", `SELECT datname FROM pg_database WHERE datname LIKE 'hms\\_test\\_${where}\\_%'`)).rows.map((r) => r.datname);
  if (old.includes(name)) return name;
  for (const o of old) await drop(o).catch(() => undefined); // one that is still in use goes the next time
  await create(`${name}_new`);
  await sql(`${name}_new`, "DROP SCHEMA IF EXISTS public CASCADE");
  for (const m of all) try { await sql(`${name}_new`, m.sql); } catch (e) { throw new Error(`migration ${m.name}: ${e.message}`); }
  await sql("postgres", `ALTER DATABASE "${name}_new" RENAME TO "${name}"`);
  return name;
}
