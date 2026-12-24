import { hashPassword, temporaryPassword } from "@hms/auth";
import type { PrismaClient, TenantTx } from "../src";
import { ensureMainBranch, ensureSystemRoles } from "../src/access";
import { ensureDefaultCardPlans, ensureDefaultFeeItems, ensureDefaultLabTests } from "../src/defaults";

/** Made-up data belongs on a developer's own machine. Anything that looks like a real installation is refused. */
export function refuseProduction(what: string) {
  const url = process.env["MIGRATOR_DATABASE_URL"] ?? "", host = /@([^:/?]+)/.exec(url)?.[1] ?? "";
  if (process.env["NODE_ENV"] === "production") { console.error(`${what} never runs with NODE_ENV=production.`); process.exit(1); }
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host) && process.env["SEED_REMOTE_IS_NOT_PRODUCTION"] !== "yes") { console.error(`${what} runs only against a database on this computer, not ${host || "an unknown one"}. For a test server, set SEED_REMOTE_IS_NOT_PRODUCTION=yes.`); process.exit(1); }
}
export const inTenant = <T>(db: PrismaClient, tenantId: string, fn: (tx: TenantTx) => Promise<T>) => db.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`; return fn(tx); }, { timeout: 60 * 60_000, maxWait: 30_000 });

export interface Person { id: string; name: string; role: string; login: string; password: string }
/** A hospital with its roles, price list, tests, one branch and one person for each role. Passwords are made here and shown once. */
export async function hospitalWithStaff(db: PrismaClient, o: { slug: string; name: string; tag: string }): Promise<{ tenantId: string; branchId: string; people: Person[] }> {
  const t = await db.tenant.create({ data: { slug: o.slug, name: o.name, kind: "HOSPITAL", status: "ACTIVE", planCode: "UNLIMITED" } });
  await ensureSystemRoles(db, t.id);
  const branchId = await inTenant(db, t.id, async (tx) => { await ensureMainBranch(tx, t.id, "Main branch"); await ensureDefaultCardPlans(tx, t.id); await ensureDefaultFeeItems(tx, t.id); await ensureDefaultLabTests(tx, t.id); return (await tx.branch.findFirstOrThrow({ where: { isMain: true } })).id; });
  const people: Person[] = [];
  for (const [role, name] of [["OWNER", "Omkar Demo"], ["ADMIN", "Aditi Demo"], ["DOCTOR", "Dr Dev Demo"], ["DOCTOR", "Dr Diya Demo"], ["NURSE", "Nisha Demo"], ["RECEPTIONIST", "Ravi Demo"], ["PHARMACIST", "Priya Demo"], ["CASHIER", "Chetan Demo"], ["PATHOLOGIST", "Dr Padma Demo"], ["LAB_TECH", "Lata Demo"]] as const) {
    const login = `${name.toLowerCase().replace(/^dr /, "").replace(/ .*/, "")}.${o.tag}@demo.invalid`, password = temporaryPassword();
    const i = await db.identity.create({ data: { email: login, fullName: name, passwordHash: await hashPassword(password) } });
    await db.tenantMembership.create({ data: { tenantId: t.id, identityId: i.id, role } });
    people.push({ id: i.id, name, role, login, password });
  }
  return { tenantId: t.id, branchId, people };
}
export function printPeople(people: Person[]) { for (const p of people) console.log(`  ${p.role.padEnd(13)} ${p.login.padEnd(34)} ${p.password}`); }
