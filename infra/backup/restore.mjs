// Puts a backup into a new, empty database. It never writes into a database that exists.
//   node infra/backup/restore.mjs <file.dump.sealed | latest> <new database name> [--jobs 4]
// RESTORE_DATABASE_URL: the owner role (hms_migrator), any database on the server to restore to. BACKUP_KEY, BACKUP_DIR as for the backup.
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { backupKey, connect, fail, log, openFile, pgTool, setting, withDatabase } from "./lib.mjs";

export async function pick(what) {
  if (what !== "latest") return path.resolve(what);
  const dir = path.join(path.resolve(setting("BACKUP_DIR", "the folder with the backups")), "database"), all = (await readdir(dir)).filter((f) => /^hms-\d{8}T\d{6}Z\.dump\.sealed$/.test(f)).sort();
  if (!all.length) fail(`There is no backup in ${dir}`);
  return path.join(dir, all.at(-1));
}
export async function restore(file, name, owner, key, jobs = 1) {
  if (!/^[a-z][a-z0-9_]{2,60}$/.test(name)) throw new Error("Use a simple database name: small letters, digits and _");
  const c = await connect(withDatabase(owner, "postgres"));
  try {
    if ((await c.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])).rowCount) throw new Error(`The database ${name} exists already. Give a name that is not in use; nothing was changed.`);
    if (!(await c.query("SELECT 1 FROM pg_roles WHERE rolname = 'hms_app'")).rowCount) throw new Error("The role hms_app is missing on this server: run infra/postgres/bootstrap.sql first");
    await c.query(`CREATE DATABASE "${name}"`); await c.query(`REVOKE ALL ON DATABASE "${name}" FROM PUBLIC`); await c.query(`GRANT CONNECT ON DATABASE "${name}" TO hms_app`);
  } finally { await c.end(); }
  const target = withDatabase(owner, name), t = await connect(target); await t.query("DROP SCHEMA IF EXISTS public CASCADE"); await t.end();
  const args = ["--no-owner", "--exit-on-error", `--dbname=${name}`];
  if (jobs === 1) { const r = pgTool("pg_restore", args, target, ["pipe", "ignore", "pipe"]); r.child.stdin.on("error", () => undefined); const fed = pipeline(openFile(file, key), r.child.stdin); await r.done; await fed; return; }
  // Several at once need a file they can jump about in, so the opened backup is on this disk for a while, readable by this user only.
  const plain = path.join(process.env.BACKUP_WORK_DIR ?? os.tmpdir(), `hms-restore-${randomBytes(6).toString("hex")}`);
  try { await pipeline(openFile(file, key), createWriteStream(plain, { mode: 0o600, flags: "wx" })); await pgTool("pg_restore", [...args, `--jobs=${jobs}`, plain], target, ["ignore", "ignore", "pipe"]).done; } finally { await rm(plain, { force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [what, name] = process.argv.slice(2), j = process.argv.indexOf("--jobs");
  if (!what || !name) fail("usage: node infra/backup/restore.mjs <file | latest> <new database name> [--jobs 4]");
  const file = await pick(what), t0 = Date.now();
  try { await restore(file, name, setting("RESTORE_DATABASE_URL", "the owner role's connection address"), backupKey(), j > 0 ? Number(process.argv[j + 1]) : 1); }
  catch (e) { fail(`${e.message}`); }
  log({ level: "info", msg: "restored", file: path.basename(file), database: name, seconds: Math.round((Date.now() - t0) / 100) / 10 });
  console.log(`Next: check it (pnpm db:check with this database), then point DATABASE_URL at ${name} and start the API and the worker. See docs/OPERATIONS.md.`);
}
