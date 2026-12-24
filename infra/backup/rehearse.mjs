// Proves that the newest backup can be restored: puts it into a scratch database, runs the same checks as a release, compares every table and the money with
// what they were when the backup was made, looks for the patients' files, writes down the result and removes the scratch database.
//   node infra/backup/rehearse.mjs [file]
// RESTORE_DATABASE_URL (owner), BACKUP_DATABASE_URL (to record the result), BACKUP_KEY, BACKUP_DIR. That the files also open is checked with
//   DOCUMENTS_DIR=$BACKUP_DIR/documents pnpm --filter @hms/api documents verify
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { stat } from "node:fs/promises";
import path from "node:path";
import { backupKey, compare, connect, fail, log, measure, readSealed, record, root, setting, withDatabase } from "./lib.mjs";
import { pick, restore } from "./restore.mjs";

const owner = setting("RESTORE_DATABASE_URL", "the owner role's connection address"), key = backupKey(), file = await pick(process.argv[2] ?? "latest");
const started = new Date(), scratch = `hms_restore_test_${started.getTime().toString(36)}`, problems = [], took = {}; let documents = null, manifest = null;
const timed = async (what, fn) => { const t = Date.now(); try { return await fn(); } finally { took[what] = Math.round((Date.now() - t) / 100) / 10; } };
// Counting needs a role that sees every hospital. On the scratch copy the owner is given that by lifting the forced row rules, after they were checked.
try {
  manifest = JSON.parse((await readSealed(`${file}.manifest`, key)).toString());
  await timed("restore", () => restore(file, scratch, owner, key, Number(process.env.RESTORE_JOBS ?? 1)));
  await timed("checks", () => {
    const tsx = createRequire(path.join(root, "packages/db/package.json")).resolve("tsx/cli");
    for (const script of ["check-db-policy.ts", "check-schema-drift.ts"]) { const r = spawnSync(process.execPath, [tsx, `scripts/${script}`], { cwd: path.join(root, "packages/db"), encoding: "utf8", env: { ...process.env, MIGRATOR_DATABASE_URL: withDatabase(owner, scratch) } }); if (r.status !== 0) problems.push(`${script}: ${(r.stderr || r.stdout).trim().slice(0, 600)}`); }
  });
  const c = await connect(withDatabase(owner, scratch), "hms-rehearsal");
  try {
    const tables = (await c.query("SELECT relname FROM pg_class WHERE relnamespace = 'hms'::regnamespace AND relkind IN ('r', 'p') AND relforcerowsecurity")).rows;
    for (const t of tables) await c.query(`ALTER TABLE hms."${t.relname}" NO FORCE ROW LEVEL SECURITY`);
    await timed("compare", async () => { problems.push(...compare(manifest, await measure(c))); });
    if (process.env.BACKUP_DIR && process.env.DOCUMENTS_STORE !== "s3") documents = await timed("documents", async () => {
      const from = ["documents", "asset_documents", "imaging_files"].filter((t) => tables.some((x) => x.relname === t)); // a backup from before the equipment register has only the first, one from before radiology has no scans
      const keys = (await c.query(from.map((t) => `SELECT storage_key FROM hms.${t}`).join(" UNION ALL "))).rows.map((r) => r.storage_key), missing = [];
      for (const k of keys) if (!(await stat(path.join(process.env.BACKUP_DIR, "documents", k)).catch(() => null))) missing.push(k);
      if (missing.length) problems.push(`${missing.length} of ${keys.length} stored files are not in the backup (the first: ${missing[0]})`);
      return { files: keys.length, missing: missing.length };
    });
  } finally { await c.end(); }
} catch (e) { problems.push(e.message); }
finally { const c = await connect(withDatabase(owner, "postgres")).catch(() => null); if (c) { await c.query(`DROP DATABASE IF EXISTS "${scratch}" WITH (FORCE)`).catch((e) => problems.push(`the scratch database ${scratch} is still there: ${e.message}`)); await c.end(); } }

const seconds = Math.round((Date.now() - started) / 100) / 10, size = (await stat(file)).size;
const details = { backupMade: manifest?.made ?? null, tables: manifest ? Object.keys(manifest.rows).length : 0, rows: manifest ? Object.values(manifest.rows).reduce((a, b) => a + b, 0) : 0, seconds: { ...took, total: seconds }, documents, problems: problems.slice(0, 20) };
if (process.env.BACKUP_DATABASE_URL) await record(process.env.BACKUP_DATABASE_URL, { kind: "RESTORE_TEST", ok: problems.length === 0, startedAt: started, sizeBytes: size, artifact: path.basename(file), details });
log({ level: problems.length ? "error" : "info", msg: problems.length ? "the restore test FAILED" : "the restore test passed", file: path.basename(file), bytes: size, ...details });
if (problems.length) fail(problems.join("\n"));
