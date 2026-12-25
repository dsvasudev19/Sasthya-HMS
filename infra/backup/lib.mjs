import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Transform } from "node:stream";
import { fileURLToPath } from "node:url";

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const pg = createRequire(path.join(root, "packages/db/package.json"))("pg");
export const log = (o) => console.log(JSON.stringify({ time: new Date().toISOString(), service: "backup", ...o }));
export const fail = (message) => { console.error(message); process.exit(1); };

export function setting(name, why) { const v = process.env[name]; if (!v) fail(`${name} is not set: ${why}`); return v; }
/** Its own key, kept away from this server: a backup whose key burned down with the hospital is no backup. */
export function backupKey() {
  const k = process.env.BACKUP_KEY_FILE ? readFileSync(process.env.BACKUP_KEY_FILE, "utf8").trim() : setting("BACKUP_KEY", "make one with openssl rand -hex 32, and keep a copy in a safe outside this building");
  if (!/^[0-9a-f]{64}$/i.test(k)) fail("BACKUP_KEY must be 64 hex characters");
  return Buffer.from(k, "hex");
}

/**
 * A backup file: "HMSBK1\n", 7 random bytes, then pieces of up to 1 MiB, each as length (4) + tag (16) + AES-256-GCM ciphertext. The nonce is the random
 * bytes, the piece's number, and whether it is the last one, so pieces cannot be changed, swapped, repeated or cut off at the end without it showing.
 */
const MAGIC = Buffer.from("HMSBK1\n"), PIECE = 1024 * 1024;
const nonce = (salt, n, last) => { const b = Buffer.alloc(12); salt.copy(b); b.writeUInt32BE(n, 7); b[11] = last ? 1 : 0; return b; };
export function sealing(key) {
  const salt = randomBytes(7); let have = [], size = 0, n = 0, begun = false;
  const piece = (buf, last) => { const c = createCipheriv("aes-256-gcm", key, nonce(salt, n++, last)), body = Buffer.concat([c.update(buf), c.final()]), len = Buffer.alloc(4); len.writeUInt32BE(body.length); return Buffer.concat([len, c.getAuthTag(), body]); };
  const start = (t) => { if (!begun) { begun = true; t.push(Buffer.concat([MAGIC, salt])); } };
  return new Transform({
    transform(chunk, _e, done) { start(this); have.push(chunk); size += chunk.length; if (size > PIECE) { let all = Buffer.concat(have); while (all.length > PIECE) { this.push(piece(all.subarray(0, PIECE), false)); all = all.subarray(PIECE); } have = [all]; size = all.length; } done(); },
    flush(done) { start(this); this.push(piece(Buffer.concat(have), true)); done(); },
  });
}
export function opening(key) {
  let buf = Buffer.alloc(0), salt = null, n = 0, ended = false;
  const bad = (why) => new Error(`This backup cannot be opened: ${why}`);
  return new Transform({
    transform(chunk, _e, done) {
      try {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        if (!salt) { if (buf.length < MAGIC.length + 7) return done(); if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw bad("it is not one of our backup files"); salt = Buffer.from(buf.subarray(MAGIC.length, MAGIC.length + 7)); buf = buf.subarray(MAGIC.length + 7); }
        while (buf.length >= 20) {
          const len = buf.readUInt32BE(0); if (len > PIECE) throw bad("it is damaged"); if (buf.length < 20 + len) break; if (ended) throw bad("there is something after its end");
          const tag = buf.subarray(4, 20), body = buf.subarray(20, 20 + len); let plain = null;
          for (const last of [false, true]) { const d = createDecipheriv("aes-256-gcm", key, nonce(salt, n, last), { authTagLength: 16 }); d.setAuthTag(tag); try { plain = Buffer.concat([d.update(body), d.final()]); ended = last; break; } catch { /* the other kind */ } }
          if (!plain) throw bad(n === 0 ? "the key is not the one it was made with, or it is damaged" : "it is damaged");
          n++; this.push(plain); buf = buf.subarray(20 + len);
        }
        done();
      } catch (e) { done(e); }
    },
    flush(done) { done(ended && buf.length === 0 ? null : bad("the end is missing")); },
  });
}
export const openFile = (file, key) => { const o = opening(key); createReadStream(file, { highWaterMark: 1 << 20 }).on("error", (e) => o.destroy(e)).pipe(o); return o; };
export const readSealed = async (file, key) => { const parts = []; for await (const c of openFile(file, key)) parts.push(c); return Buffer.concat(parts); };

/** Runs one of PostgreSQL's own programs. The address goes in the environment, where a list of running programs does not show the password. */
export function pgTool(cmd, args, url, stdio) {
  const u = new URL(url), child = spawn(cmd, args, { stdio, env: { ...process.env, PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.slice(1), ...(u.searchParams.get("sslmode") ? { PGSSLMODE: u.searchParams.get("sslmode") } : {}) } });
  let err = ""; child.stderr?.on("data", (d) => { err = (err + d).slice(-4000); });
  const done = new Promise((yes, no) => { child.on("error", (e) => no(new Error(`${cmd} could not be started (${e.code}): install the PostgreSQL client programs`))); child.on("close", (code) => (code === 0 ? yes() : no(new Error(`${cmd} ended with ${code}: ${err.trim()}`)))); });
  return { child, done, errors: () => err };
}
export async function connect(url, name = "hms-backup") { const u = new URL(url); u.searchParams.delete("schema"); const c = new pg.Client({ connectionString: u.toString(), application_name: name }); await c.connect(); return c; }
export const withDatabase = (url, name) => { const u = new URL(url); u.pathname = `/${name}`; return u.toString(); };

/** Every table counted, and the sums that must agree for money and stock to be right, hospital by hospital. Read in one snapshot. */
export async function measure(c) {
  const tables = (await c.query(`SELECT quote_ident(n.nspname) || '.' || quote_ident(r.relname) AS t FROM pg_class r JOIN pg_namespace n ON n.oid = r.relnamespace WHERE n.nspname IN ('hms', 'platform') AND r.relkind IN ('r', 'p') AND r.relpersistence = 'p' ORDER BY 1`)).rows.map((r) => r.t);
  const rows = {}; for (const t of tables) rows[t] = Number((await c.query(`SELECT count(*) AS n FROM ${t}`)).rows[0].n);
  const sums = {};
  const sum = async (name, sql) => { sums[name] = (await c.query(`SELECT coalesce(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS h, count(*)::int AS n FROM (${sql}) x`)).rows[0]; };
  await sum("invoices", "SELECT tenant_id, status::text, count(*), sum(total_paise), sum(tax_paise), sum(paid_paise) FROM hms.invoices GROUP BY 1, 2");
  await sum("payments", "SELECT tenant_id, method::text, count(*), sum(amount_paise) FROM hms.payments GROUP BY 1, 2");
  await sum("refunds", "SELECT tenant_id, count(*), sum(amount_paise) FROM hms.refunds GROUP BY 1");
  await sum("deposits", "SELECT tenant_id, count(*), sum(amount_paise) FROM hms.patient_advances GROUP BY 1");
  await sum("deposits used", "SELECT tenant_id, count(*), sum(amount_paise) FROM hms.advance_allocations GROUP BY 1");
  await sum("credit notes", "SELECT tenant_id, count(*), sum(total_paise) FROM hms.credit_notes GROUP BY 1");
  await sum("claims", "SELECT tenant_id, status::text, count(*), sum(claimed_paise) FROM hms.claims GROUP BY 1, 2");
  await sum("stock", "SELECT tenant_id, medicine_id, sum(qty_on_hand) FROM hms.stock_batches GROUP BY 1, 2");
  await sum("subscriptions", "SELECT tenant_id, status::text, count(*), sum(total_paise) FROM platform.platform_invoices GROUP BY 1, 2");
  return { rows, sums };
}
export function compare(was, now) {
  const out = [];
  for (const t of new Set([...Object.keys(was.rows), ...Object.keys(now.rows)])) if (was.rows[t] !== now.rows[t]) out.push(`${t}: ${was.rows[t] ?? "no table"} rows when it was made, ${now.rows[t] ?? "no table"} after restoring`);
  for (const k of Object.keys(was.sums)) if (was.sums[k].h !== now.sums[k]?.h) out.push(`the ${k} do not add up to what they were`);
  return out;
}
/** Leaves a line for the operator's System page and the alerts. A backup that worked is not spoilt by a line that could not be written. */
export async function record(url, r) {
  try { const c = await connect(url); try { await c.query("INSERT INTO platform.backup_runs (kind, ok, started_at, finished_at, size_bytes, artifact, details) VALUES ($1, $2, $3, now(), $4, $5, $6)", [r.kind, r.ok, r.startedAt, r.sizeBytes ?? null, r.artifact ?? null, r.details ?? null]); } finally { await c.end(); } }
  catch (e) { log({ level: "warn", msg: `could not record this run (${e.message}). Once, as the owner: GRANT INSERT ON platform.backup_runs TO hms_backup` }); }
}

/** Which backups may go: every one of the last days stays, then the newest of each week, then of each month. Never the newest one, and never a file with a name that is not ours. */
export function outdated(files, now, keep) {
  const all = files.map((f) => ({ f, m: /^hms-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z\.dump\.sealed$/.exec(f) })).filter((x) => x.m).map((x) => ({ f: x.f, at: Date.UTC(+x.m[1], +x.m[2] - 1, +x.m[3], +x.m[4], +x.m[5], +x.m[6]) })).sort((a, b) => b.at - a.at);
  const seen = new Set(), gone = [];
  all.forEach((b, i) => {
    const age = (now - b.at) / 86_400_000, week = `w${Math.floor((b.at / 86_400_000 + 3) / 7)}`, month = `m${new Date(b.at).toISOString().slice(0, 7)}`;
    if (i === 0 || age <= keep.days || (!seen.has(week) && age <= keep.weeks * 7) || (!seen.has(month) && age <= keep.months * 31)) { seen.add(week); seen.add(month); } else gone.push(b.f);
  });
  return gone;
}
