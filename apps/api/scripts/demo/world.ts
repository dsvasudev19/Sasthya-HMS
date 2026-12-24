import type { FastifyInstance } from "fastify";
import { hashPassword, passwordProblem, primaryRole, temporaryPassword, type Role as RoleKey } from "@hms/auth";
import { createAdminDb, createDb, type PrismaClient, type TenantTx } from "@hms/db";
import { ConsoleProvider } from "@hms/notifications";
import { buildApp } from "../../src/app";
import { DEMO_KEY } from "../../src/demo";
import { provisionTenant } from "../../src/provision";
import { createFileStore, type FileStore } from "../../src/storage";
import { realNow, setClock } from "./clock";
import { STAFF, type Role } from "./data";

export const DAY = 86_400_000, MIN = 60_000, IST = 5.5 * 3_600_000;
export const MARK = "seed-demo"; // what the setting says, and what `pnpm db:reset:demo` looks for before it removes anything
export const ymd = (at: number) => new Date(at + IST).toISOString().slice(0, 10);
/** The moment that is hh:mm in India on the day `d` days from the one `at` falls in. */
export const clockTime = (at: number, d: number, hh: number, mm = 0) => Date.parse(`${ymd(at + d * DAY)}T00:00:00+05:30`) + (hh * 60 + mm) * MIN;
/** The same numbers every time (mulberry32), so every demonstration tells the same story. */
export function dice(seed: number) {
  let s = seed;
  const next = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1));
  return { next, int, chance: (p: number) => next() < p, pick: <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)]!, between: (a: number, b: number, places: number) => Number((a + next() * (b - a)).toFixed(places)) };
}

export interface Member { key: Role; id: string; sid: string; name: string; role: string; login: string; password: string; shows: string }
type Body = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Send = (who: Role, method: "GET" | "POST" | "PUT" | "PATCH", url: string, body?: object) => Promise<Body>;
export interface World { app: FastifyInstance; admin: PrismaClient; db: PrismaClient; store: FileStore; tenantId: string; branchId: string; staff: Record<Role, Member>; send: Send; upload: (who: Role, patientId: string, f: { kind: string; title: string; name: string; bytes: Buffer }) => Promise<Body>; raw: <T>(fn: (tx: TenantTx) => Promise<T>) => Promise<T>; close: () => Promise<void> }

/** An empty hospital with its people, and the API in this process to work with. Each person acts with their own permissions, as they would at a screen. */
export async function openWorld(o: { start: number; name: string; store?: FileStore; password?: string }): Promise<World> {
  const admin = createAdminDb(), db = createDb();
  // The address of a demonstration sign-in ends in .invalid, a name that can never exist (RFC 2606), so no mail reaches anyone.
  const taken = await admin.identity.findFirst({ where: { email: { in: STAFF.map((s) => `${s.login}@demo.invalid`) } }, select: { id: true } });
  if (taken) { await admin.$disconnect(); await db.$disconnect(); throw new Error("There is already a demonstration hospital here. Remove it first: pnpm db:reset:demo"); }
  const problem = o.password ? passwordProblem(o.password) : null;
  if (problem) throw new Error(`DEMO_PASSWORD: ${problem}`);
  const store = o.store ?? createFileStore();
  setClock(o.start);
  const app = await buildApp(db, { jwtSecret: "demo-loader-demo-loader-demo-loader-only", provider: new ConsoleProvider(), store, rateLimit: false, systemLog: false, logger: false, video: true });
  const tenant = await provisionTenant(admin, { name: o.name, kind: "HOSPITAL", planCode: "UNLIMITED", status: "ACTIVE", trialDays: 0, branchName: "Main branch" });
  const tenantId = tenant.id;
  const raw = <T>(fn: (tx: TenantTx) => Promise<T>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`; return fn(tx); }, { timeout: 60_000 });
  await admin.tenant.update({ where: { id: tenantId }, data: { slug: `demo-${tenantId.slice(-8)}` } });
  await raw(async (tx) => {
    await tx.tenantSetting.create({ data: { tenantId, key: DEMO_KEY, value: { madeBy: MARK } } });
    // Nothing is ever sent: the mark above sees to that, and every automatic message is off besides.
    await tx.tenantSetting.create({ data: { tenantId, key: "messaging", value: { appointmentConfirmed: false, appointmentReminder: false, followUpReminder: false, cardExpiry: false, reportReady: false } } });
  });
  const branchId = (await raw((tx) => tx.branch.findFirstOrThrow({ where: { isMain: true } }))).id;
  const staff = {} as Record<Role, Member>, far = new Date(realNow() + 2 * DAY);
  for (const s of STAFF) {
    const password = o.password ?? temporaryPassword(), login = `${s.login}@demo.invalid`;
    const i = await admin.identity.create({ data: { email: login, fullName: s.name, passwordHash: await hashPassword(password) } });
    await admin.tenantMembership.create({ data: { tenantId, identityId: i.id, role: s.role } });
    const session = await admin.session.create({ data: { identityId: i.id, tenantId, kind: "staff", client: "web", expiresAt: far, lastActiveAt: far, userAgent: "demo loader" } });
    staff[s.key] = { key: s.key, id: i.id, sid: session.id, name: s.name, role: s.role, login, password, shows: s.shows };
  }

  const tokens = new Map<Role, { t: string; until: number }>();
  const token = (k: Role) => {
    const had = tokens.get(k);
    if (had && had.until > Date.now() && had.until - Date.now() < 10 * MIN) return had.t;
    const m = staff[k], roles = [m.role as RoleKey];
    const t = app.jwt.sign({ kind: "staff", sub: m.id, tid: tenantId, role: primaryRole(roles), roles, sid: m.sid });
    tokens.set(k, { t, until: Date.now() + 10 * MIN });
    return t;
  };
  // Every step takes a person a few seconds, so nothing in the record happens at the same instant.
  const tick = () => setClock(Date.now() + 4_000);
  const answer = (who: Role, method: string, url: string, r: { statusCode: number; body: string; json: () => Body }) => {
    if (r.statusCode >= 300) throw new Error(`${ymd(Date.now())} ${staff[who].name}: ${method} ${url} answered ${r.statusCode} ${r.body.slice(0, 600)}`, { cause: r.json() });
    tick();
    return r.body ? r.json() : null;
  };
  const send: Send = async (who, method, url, body) => answer(who, method, url, await app.inject({ method, url, headers: { authorization: `Bearer ${token(who)}` }, payload: body }));
  const upload: World["upload"] = async (who, patientId, f) => {
    const b = "----demo-paper", url = `/patients/${patientId}/documents`, part = (n: string, v: string) => `--${b}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`;
    const payload = Buffer.concat([Buffer.from(`${part("kind", f.kind)}${part("title", f.title)}--${b}\r\nContent-Disposition: form-data; name="file"; filename="${f.name}"\r\nContent-Type: application/pdf\r\n\r\n`), f.bytes, Buffer.from(`\r\n--${b}--\r\n`)]);
    return answer(who, "POST", url, await app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token(who)}`, "content-type": `multipart/form-data; boundary=${b}` }, payload }));
  };
  const close = async () => { await admin.session.deleteMany({ where: { id: { in: Object.values(staff).map((s) => s.sid) } } }); await app.close(); await admin.$disconnect(); await db.$disconnect(); };
  return { app, admin, db, store, tenantId, branchId, staff, send, upload, raw, close };
}
