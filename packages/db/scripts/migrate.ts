import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import pg from "pg";

/** Migrations and the made-up hospital of the first release, for proving that an existing database still works after an upgrade. */
const here = path.dirname(fileURLToPath(import.meta.url)), MIGRATIONS = path.join(here, "../prisma/migrations");
export const FIRST_RELEASE = "20261019110000_mfa_grants";
export const OLD_HOSPITAL = path.join(here, "old-hospital.sql");
/** The last migration of the version that was put on sale, and the demonstration hospital as it left it. */
export const LAUNCH_RELEASE = "20261224295000_plan_history";
export const launchHospital = () => gunzipSync(readFileSync(path.join(here, "launch-hospital.sql.gz"))).toString("utf8");

/** Applies the migrations after `after` up to `until`, each file in one go, the way `prisma migrate deploy` sends them. Returns their names. */
export async function migrate(url: string, o: { after?: string; until?: string } = {}): Promise<string[]> {
  const todo = readdirSync(MIGRATIONS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().filter((n) => (!o.after || n > o.after) && (!o.until || n <= o.until));
  await runSql(url, todo.map((n) => ({ name: n, sql: readFileSync(path.join(MIGRATIONS, n, "migration.sql"), "utf8") })));
  return todo;
}

export async function runSql(url: string, files: { name: string; sql: string }[]): Promise<void> {
  const c = new pg.Client({ connectionString: url.replace(/\?schema=.*$/, ""), options: "-c search_path=platform -c client_min_messages=warning" });
  await c.connect();
  try { for (const f of files) await c.query(f.sql).catch((e: Error) => { throw new Error(`${f.name}: ${e.message}`); }); } finally { await c.end(); }
}
