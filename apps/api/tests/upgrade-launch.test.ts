import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { hashPassword } from "@hms/auth";
import { OPTIONAL_FEATURES } from "@hms/billing-core";
import { createDb, type PrismaClient } from "@hms/db";
import { syncSystemRoles } from "@hms/db/access";
import { LAUNCH_RELEASE, launchHospital, migrate, runSql } from "@hms/db/migrate";
import pg from "pg";
import { buildApp } from "../src/app";
import { clearTenantCache } from "../src/gates";
import { APP_SECRET, auth, PASSWORD, provider, testStore } from "./helpers";

/**
 * A hospital that has been running on the launch version: its database is built from that version's migrations and holds the demonstration hospital that version
 * loaded (three months of visits, bills, stays, operations, stock and claims). Then it is brought up to date, and nothing it held may be missing or different.
 */
const own = process.env["MIGRATOR_DATABASE_URL"]!, name = `${new URL(own).pathname.slice(1)}_launch`;
const at = (url: string) => { const u = new URL(url); u.pathname = `/${name}`; return u.toString(); };
let db: PrismaClient, app: Awaited<ReturnType<typeof buildApp>>, tenant = "", kept: Kept, now: Kept;
const tokens: Record<string, string> = {};
interface Res { status: number; body: any } // eslint-disable-line @typescript-eslint/no-explicit-any
const call = async (who: string, method: string, url: string, payload?: object): Promise<Res> => {
  const r = await app.inject({ method: method as "GET", url, headers: auth(tokens[who]!), payload });
  return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.rawPayload };
};
const ok = async (p: Promise<Res>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };

/** Every table with how many rows it has and a fingerprint of them, over the columns it had then. */
type Kept = Record<string, { columns: string[]; rows: number; print: string }>;
async function contents(only?: Kept): Promise<Kept> {
  const c = new pg.Client({ connectionString: at(own).replace(/\?schema=.*$/, "") }), out: Kept = {};
  await c.connect();
  try {
    await c.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
    const cols = (await c.query(`SELECT table_schema || '.' || table_name AS t, array_agg(column_name::text ORDER BY column_name) AS c FROM information_schema.columns WHERE table_schema IN ('hms', 'platform') AND table_name IN (SELECT tablename FROM pg_tables WHERE schemaname IN ('hms', 'platform')) GROUP BY 1 ORDER BY 1`)).rows as { t: string; c: string[] }[];
    for (const { t, c: list } of cols) {
      if (only && !only[t]) continue;
      const columns = only?.[t]!.columns ?? list;
      for (const x of columns) assert.ok(list.includes(x), `${t}.${x} is still there`);
      const r = (await c.query(`SELECT count(*)::int AS n, COALESCE(md5(string_agg(h, '' ORDER BY h)), '') AS p FROM (SELECT md5(ROW(${columns.map((x) => `"${x}"`).join(", ")})::text) AS h FROM ${t}) x`)).rows[0] as { n: number; p: string };
      out[t] = { columns, rows: r.n, print: r.p };
    }
  } finally { await c.end(); }
  return out;
}

before(async () => {
  await runSql(own, [{ name: "drop", sql: `DROP DATABASE IF EXISTS ${name} WITH (FORCE)` }]); await runSql(own, [{ name: "create", sql: `CREATE DATABASE ${name}` }]);
  await migrate(at(own), { until: LAUNCH_RELEASE });
  const sql = launchHospital(); tenant = /app\.tenant_id', '([0-9a-f-]+)'/.exec(sql)![1]!;
  await runSql(at(own), [{ name: "launch-hospital.sql", sql: sql.replaceAll("$$HASH$$", await hashPassword(PASSWORD)) }]);
  kept = await contents();
  assert.ok((await migrate(at(own), { after: LAUNCH_RELEASE })).length >= 1);
  now = await contents(kept);
  db = createDb(at(process.env["DATABASE_URL"]!));
  await syncSystemRoles(db); // as server.ts does when it starts
  app = await buildApp(db, { jwtSecret: APP_SECRET, provider, store: testStore, rateLimit: false, systemLog: false, logger: false, devCodes: true, operatorSecondStep: false });
});
after(async () => { await app?.close(); await db?.$disconnect(); await runSql(own, [{ name: "drop", sql: `DROP DATABASE IF EXISTS ${name} WITH (FORCE)` }]); });

describe("a hospital of the launch version, after the upgrade", () => {
  it("still has every row it had, unchanged", () => {
    assert.ok(kept["hms.patients"]!.rows > 50 && kept["hms.invoices"]!.rows > 500 && kept["hms.admissions"]!.rows > 5 && kept["hms.surgeries"]!.rows > 0, "it was a hospital at work");
    assert.deepEqual(Object.keys(kept).filter((t) => !now[t]), []);
    assert.deepEqual(Object.keys(kept).filter((t) => now[t]!.rows !== kept[t]!.rows || now[t]!.print !== kept[t]!.print), []);
  });

  it("has the tables, rules and row security of today", async () => {
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../packages/db");
    for (const s of ["check-db-policy.ts", "check-schema-drift.ts"]) await promisify(execFile)(process.execPath, [...process.execArgv.filter((a) => !a.startsWith("--test")), `scripts/${s}`], { cwd: dir, env: { ...process.env, MIGRATOR_DATABASE_URL: at(own), DATABASE_URL: at(process.env["DATABASE_URL"]!) } });
  });

  it("lets its people sign in and work as before, and shows none of the new modules", async () => {
    for (const who of ["owner", "doctor", "nurse", "lab", "surgeon"]) {
      const r = await app.inject({ method: "POST", url: "/auth/login", payload: { email: `${who}@demo.invalid`, password: PASSWORD } }); assert.equal(r.statusCode, 200, r.body); tokens[who] = r.json().token;
      const me = await ok(call(who, "GET", "/me"));
      assert.deepEqual([...me.tenant.features, ...me.tenant.readOnlyFeatures].filter((f: string) => (OPTIONAL_FEATURES as readonly string[]).includes(f)), []);
    }
    const patients = await ok(call("doctor", "GET", "/patients")); assert.ok((patients.items ?? patients).length > 10);
    const bills = (await ok(call("owner", "GET", "/invoices"))) as { id: string }[]; assert.ok(bills.length > 10); await ok(call("owner", "GET", `/invoices/${bills[0]!.id}`));
    const beds = await ok(call("nurse", "GET", "/ipd/overview")); assert.ok(beds.wards.some((w: { beds: { admission: unknown }[] }) => w.beds.some((b) => b.admission)));
    await ok(call("surgeon", "GET", `/ot/schedule?date=${new Date().toISOString().slice(0, 10)}`)); await ok(call("nurse", "GET", "/er/board")); await ok(call("lab", "GET", "/lab/orders"));
  });

  it("can have each of them switched on", async () => {
    for (const feature of OPTIONAL_FEATURES) await runSql(at(own), [{ name: feature, sql: `INSERT INTO platform.tenant_feature_overrides (id, tenant_id, feature, enabled, set_by) VALUES (gen_random_uuid(), '${tenant}', '${feature}', true, (SELECT id FROM platform.identities LIMIT 1))` }]);
    clearTenantCache(tenant);
    const me = await ok(call("owner", "GET", "/me")); for (const f of OPTIONAL_FEATURES) assert.ok(me.tenant.features.includes(f), f);
    for (const url of ["/blood/units", "/blood/requests", "/diet/nbm", "/ambulance/trips", "/payroll/people", "/equipment/assets", "/cssd/sets", "/waste/bags", "/radiology/orders", "/records/files", "/abdm/consents"]) await ok(call("owner", "GET", url));
  });
});
