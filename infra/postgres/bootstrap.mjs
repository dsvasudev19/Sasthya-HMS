// Makes the three database roles and an empty database on this computer, and writes packages/db/.env and, where there is none, the .env of the API and
// the worker. Works the same on Windows, macOS and Linux.
//   pnpm db:bootstrap      uses psql as you; for another server or user set PGHOST, PGPORT, PGUSER and PGPASSWORD first
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "../.."), file = path.join(root, "packages/db/.env"), kept = existsSync(file) ? readFileSync(file, "utf8") : "";
if (kept) console.log("packages/db/.env already exists; keeping its passwords");
const pw = (name) => new RegExp(`^${name}="?([0-9A-Za-z]+)"?\\r?$`, "m").exec(kept)?.[1] ?? process.env[name] ?? randomBytes(16).toString("hex");
const MIGRATOR_PW = pw("MIGRATOR_PW"), APP_PW = pw("APP_PW"), BACKUP_PW = pw("BACKUP_PW");
const r = spawnSync("psql", ["-X", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-v", `migrator_pw=${MIGRATOR_PW}`, "-v", `app_pw=${APP_PW}`, "-v", `backup_pw=${BACKUP_PW}`, "-f", path.join(root, "infra/postgres/bootstrap.sql")], { stdio: "inherit" });
if (r.error) { console.error(`psql could not be started (${r.error.code}). Install PostgreSQL 16 and put its bin folder on the PATH.`); process.exit(1); }
if (r.status !== 0) process.exit(r.status ?? 1);
const at = `${process.env.PGHOST?.startsWith("/") ? "localhost" : (process.env.PGHOST ?? "localhost")}:${process.env.PGPORT ?? 5432}`;
writeFileSync(file, `MIGRATOR_PW=${MIGRATOR_PW}
APP_PW=${APP_PW}
BACKUP_PW=${BACKUP_PW}
# Migrations run as the owner role; the app connects as a DML-only role that cannot bypass RLS.
MIGRATOR_DATABASE_URL="postgresql://hms_migrator:${MIGRATOR_PW}@${at}/swasthya_hms?schema=platform"
DATABASE_URL="postgresql://hms_app:${APP_PW}@${at}/swasthya_hms"
SHADOW_DATABASE_URL="postgresql://hms_migrator:${MIGRATOR_PW}@${at}/swasthya_hms_shadow?schema=platform"
# Only for infra/backup/backup.mjs.
BACKUP_DATABASE_URL="postgresql://hms_backup:${BACKUP_PW}@${at}/swasthya_hms"
`, { mode: 0o600 });
console.log("wrote packages/db/.env");
// The API and the worker get their example settings with the database address of the app role and a secret of their own. The owner role's stays here.
for (const app of ["api", "worker"]) {
  const env = path.join(root, "apps", app, ".env");
  if (existsSync(env)) { console.log(`apps/${app}/.env already exists; not changed. Its DATABASE_URL must be the one in packages/db/.env`); continue; }
  writeFileSync(env, readFileSync(`${env}.example`, "utf8").replace(/^DATABASE_URL=.*$/m, `DATABASE_URL="postgresql://hms_app:${APP_PW}@${at}/swasthya_hms"`).replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${randomBytes(32).toString("hex")}`), { mode: 0o600 });
  console.log(`wrote apps/${app}/.env`);
}
