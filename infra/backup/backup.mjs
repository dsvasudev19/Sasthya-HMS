// One backup: the database and the patients' files, encrypted, with what is needed to prove later that a restore is complete.
//   node infra/backup/backup.mjs
// BACKUP_DATABASE_URL (role hms_backup), BACKUP_KEY or BACKUP_KEY_FILE, BACKUP_DIR; optional DOCUMENTS_DIR, BACKUP_KEEP_DAYS (14), BACKUP_KEEP_WEEKS (8),
// BACKUP_KEEP_MONTHS (12), and BACKUP_COPY_COMMAND, run afterwards to take the folder to another place: "rclone copy /backups remote:hms".
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { copyFile, mkdir, open, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { backupKey, connect, fail, log, measure, pgTool, record, sealing, setting } from "./lib.mjs";

const url = setting("BACKUP_DATABASE_URL", "the hms_backup connection address"), dir = path.resolve(setting("BACKUP_DIR", "the folder for backups, on another disk than the database")), key = backupKey();
const started = new Date(), name = `hms-${started.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "")}`;
const sync = async (f) => { const h = await open(f, "r"); try { await h.sync(); } finally { await h.close(); } };
await mkdir(path.join(dir, "database"), { recursive: true, mode: 0o700 });

async function database() {
  const file = path.join(dir, "database", `${name}.dump.sealed`), partial = `${file}.partial`, c = await connect(url);
  try {
    const role = (await c.query("SELECT rolbypassrls OR rolsuper AS all FROM pg_roles WHERE rolname = current_user")).rows[0];
    if (!role.all) throw new Error("this role cannot see every hospital's rows, so the backup would be refused or incomplete: use hms_backup (infra/postgres/bootstrap.sql)");
    // The dump and the counts look at the same moment, however busy the hospital is.
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const snapshot = (await c.query("SELECT pg_export_snapshot() AS s")).rows[0].s;
    const dump = pgTool("pg_dump", ["--format=custom", "--compress=6", `--snapshot=${snapshot}`, "--exclude-table-data=platform.rate_limits", "--no-owner"], url, ["ignore", "pipe", "pipe"]);
    const [measured] = await Promise.all([measure(c), pipeline(dump.child.stdout, sealing(key), createWriteStream(partial, { mode: 0o600 })), dump.done]);
    await c.query("COMMIT");
    const manifest = { made: started.toISOString(), server: (await c.query("SHOW server_version")).rows[0].server_version, database: new URL(url).pathname.slice(1), ...measured };
    await pipeline(Readable.from([JSON.stringify(manifest)]), sealing(key), createWriteStream(`${file}.manifest`, { mode: 0o600 }));
    await sync(partial); await sync(`${file}.manifest`); await rename(partial, file); // the final name appears only when the whole file is there
    return { file, bytes: (await stat(file)).size, rows: Object.values(measured.rows).reduce((a, b) => a + b, 0) };
  } catch (e) { await rm(partial, { force: true }); throw e; } finally { await c.end().catch(() => undefined); }
}

/** Files never change once written, except when their key is changed, so only new and changed ones are copied. They are encrypted already, with DOCUMENTS_KEY. */
async function documents(from) {
  const to = path.join(dir, "documents"); let files = 0, copied = 0, bytes = 0;
  const walk = async (rel) => {
    for (const e of await readdir(path.join(from, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) { await walk(r); continue; }
      if (!e.isFile() || r.endsWith(".tmp")) continue;
      const src = path.join(from, r), dst = path.join(to, r), s = await stat(src), d = await stat(dst).catch(() => null);
      files++; bytes += s.size;
      if (d && d.size === s.size && Math.abs(d.mtimeMs - s.mtimeMs) < 1000) continue;
      await mkdir(path.dirname(dst), { recursive: true, mode: 0o700 }); await copyFile(src, `${dst}.partial`); await utimes(`${dst}.partial`, s.atime, s.mtime); await rename(`${dst}.partial`, dst); copied++;
    }
  };
  await walk(""); return { files, copied, bytes };
}

/** Keeps every backup of the last days, then the newest of each week, then of each month. Never touches the newest one, and never deletes anything it did not name itself. */
async function tidy() {
  const keep = { d: Number(process.env.BACKUP_KEEP_DAYS ?? 14), w: Number(process.env.BACKUP_KEEP_WEEKS ?? 8), m: Number(process.env.BACKUP_KEEP_MONTHS ?? 12) };
  const all = (await readdir(path.join(dir, "database"))).map((f) => ({ f, m: /^hms-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z\.dump\.sealed$/.exec(f) })).filter((x) => x.m).map((x) => ({ f: x.f, at: Date.UTC(+x.m[1], +x.m[2] - 1, +x.m[3], +x.m[4], +x.m[5], +x.m[6]) })).sort((a, b) => b.at - a.at);
  const seen = new Set(), gone = [];
  all.forEach((b, i) => {
    const age = (Date.now() - b.at) / 86_400_000, week = `w${Math.floor((b.at / 86_400_000 + 3) / 7)}`, month = `m${new Date(b.at).toISOString().slice(0, 7)}`;
    let stay = i === 0 || age <= keep.d;
    if (!seen.has(week) && age <= keep.w * 7) stay = true; if (!seen.has(month) && age <= keep.m * 31) stay = true;
    if (stay) { seen.add(week); seen.add(month); } else gone.push(b.f);
  });
  for (const f of gone) { await rm(path.join(dir, "database", f)); await rm(path.join(dir, "database", `${f}.manifest`), { force: true }); }
  for (const f of await readdir(path.join(dir, "database"))) if (f.endsWith(".partial") && Date.now() - (await stat(path.join(dir, "database", f))).mtimeMs > 86_400_000) await rm(path.join(dir, "database", f));
  return { kept: all.length - gone.length, removed: gone.length };
}

let ok = true;
try {
  const r = await database(); const seconds = Math.round((Date.now() - started) / 100) / 10;
  await record(url, { kind: "DATABASE", ok: true, startedAt: started, sizeBytes: r.bytes, artifact: path.basename(r.file), details: { rows: r.rows, seconds } });
  log({ level: "info", msg: "database backed up", file: path.basename(r.file), bytes: r.bytes, rows: r.rows, seconds });
} catch (e) { ok = false; log({ level: "error", msg: `database backup failed: ${e.message}` }); await record(url, { kind: "DATABASE", ok: false, startedAt: started, details: { error: e.message.slice(0, 500) } }); }
if (process.env.DOCUMENTS_DIR && process.env.DOCUMENTS_STORE !== "s3") {
  const at = new Date();
  try { const r = await documents(path.resolve(process.env.DOCUMENTS_DIR)); await record(url, { kind: "DOCUMENTS", ok: true, startedAt: at, sizeBytes: r.bytes, details: { files: r.files, copied: r.copied } }); log({ level: "info", msg: "documents backed up", ...r }); }
  catch (e) { ok = false; log({ level: "error", msg: `documents backup failed: ${e.message}` }); await record(url, { kind: "DOCUMENTS", ok: false, startedAt: at, details: { error: e.message.slice(0, 500) } }); }
}
if (ok) log({ level: "info", msg: "old backups", ...(await tidy()) }); // after a failure nothing is thrown away
if (ok && process.env.BACKUP_COPY_COMMAND) {
  const code = await new Promise((r) => spawn(process.env.BACKUP_COPY_COMMAND, { shell: true, stdio: "inherit" }).on("close", r));
  log({ level: code === 0 ? "info" : "error", msg: code === 0 ? "copied to the other place" : `copying to the other place failed (${code})` });
  if (code !== 0) { ok = false; await record(url, { kind: "DATABASE", ok: false, startedAt: started, details: { error: "the backup is here, but the copy to the other place failed" } }); }
}
if (!ok) fail("The backup is not complete.");
