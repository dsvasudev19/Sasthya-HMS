// The people and places of a busy day, for scripts/load-day.mjs: on top of `seed:volume`, a 100-bed hospital with 120 staff, and 20 small clinics.
//   pnpm --filter @hms/db seed:day       adds them to the newest volume hospital; writes the sign-ins to VOLUME_LOGINS as JSON
// Only into a database whose name says that it is for this ("load" or "volume" in it).
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { hashPassword } from "@hms/auth";
import { createAdminDb, type TenantTx } from "../src";
import { ensureMainBranch, ensureSystemRoles } from "../src/access";
import { ensureDefaultFeeItems, ensureDefaultLabTests } from "../src/defaults";
import { inTenant, refuseProduction } from "./seed-people";

refuseProduction("The day seed");
const name = new URL(process.env["MIGRATOR_DATABASE_URL"] ?? "postgresql://x/none").pathname.slice(1);
if (!/load|volume/.test(name)) { console.error(`The database is called ${name}. Make one for this with "load" or "volume" in its name.`); process.exit(1); }
const db = createAdminDb(), CLINICS = Number(process.env["VOLUME_CLINICS"] ?? 20);
const HOSPITAL = { DOCTOR: 30, NURSE: 30, RECEPTIONIST: 20, PHARMACIST: 10, CASHIER: 8, LAB_TECH: 10, PATHOLOGIST: 4, ADMIN: 4, OWNER: 1 }, CLINIC = { OWNER: 1, DOCTOR: 1, RECEPTIONIST: 1, PHARMACIST: 1 };

async function main() {
  const tag = Date.now().toString(36).slice(-4), password = randomBytes(12).toString("base64url"), passwordHash = await hashPassword(password); // one for everyone: these accounts exist only here
  const logins: { tenantId: string; clinic: boolean; role: string; login: string; password: string }[] = [];
  const staff = async (tenantId: string, clinic: boolean, counts: Record<string, number>, prefix: string) => {
    const doctors: string[] = [];
    for (const [role, n] of Object.entries(counts)) for (let i = 1; i <= n; i++) {
      const email = `${prefix}-${role.toLowerCase().replace("_", "")}${i}.${tag}@load.invalid`;
      const { id } = await db.identity.create({ data: { email, fullName: `${role === "DOCTOR" ? "Dr " : ""}${role[0]}${role.slice(1).toLowerCase().replace("_", " ")} ${i} Load`, passwordHash } });
      await db.tenantMembership.create({ data: { tenantId, identityId: id, role } });
      logins.push({ tenantId, clinic, role, login: email, password });
      if (role === "DOCTOR") doctors.push(id);
    }
    return doctors;
  };
  /** Every doctor sees someone every five minutes, day and night, so the test can run at any hour. */
  const timetable = async (tx: TenantTx, tenantId: string, branchId: string, doctors: string[]) => {
    for (const [i, identityId] of doctors.entries()) {
      const p = await tx.doctorProfile.create({ data: { tenantId, identityId, displayName: `Dr Load ${i + 1}`, specialty: "General medicine", feeInPersonPaise: 50_000, feeTelePaise: 30_000, slotMinutes: 5 } });
      await tx.doctorSchedule.createMany({ data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ tenantId, doctorId: p.id, branchId, weekday, startMinute: 0, endMinute: 1440 })) });
    }
  };
  /** Medicines that will not run out, received the proper way: a batch and its row in the stock ledger. */
  const stock = (tx: TenantTx, tenantId: string, branchId: string, n: number) => tx.$executeRaw`
    WITH m AS (INSERT INTO hms.medicines (id, tenant_id, name, generic_name, strength, price_paise, reorder_level, created_at, updated_at)
        SELECT gen_random_uuid(), ${tenantId}::uuid, 'Daymed ' || i, 'Daygeneric ' || i, '10 mg', 100 + i * 7, 50, now(), now() FROM generate_series(1, ${n}::int) i RETURNING id, price_paise),
      b AS (INSERT INTO hms.stock_batches (id, tenant_id, branch_id, medicine_id, batch_no, expiry_date, qty_received, qty_on_hand, cost_paise)
        SELECT gen_random_uuid(), ${tenantId}::uuid, ${branchId}::uuid, m.id, 'D' || n, current_date + 200 * n, 5000, 5000, m.price_paise / 2 FROM m, generate_series(1, 3) n RETURNING id, medicine_id)
    INSERT INTO hms.stock_movements (id, tenant_id, branch_id, medicine_id, batch_id, type, qty, note, created_at) SELECT gen_random_uuid(), ${tenantId}::uuid, ${branchId}::uuid, medicine_id, id, 'RECEIPT', 5000, 'Made-up opening stock', now() FROM b`;

  const big = await db.tenant.findFirstOrThrow({ where: { slug: { startsWith: "volume-" } }, orderBy: { createdAt: "desc" } });
  const doctors = await staff(big.id, false, HOSPITAL, "h");
  await inTenant(db, big.id, async (tx) => {
    const { id: branchId } = await tx.branch.findFirstOrThrow({ where: { isMain: true } });
    await timetable(tx, big.id, branchId, doctors);
    await stock(tx, big.id, branchId, 60);
    for (let w = 1; w <= 5; w++) { const ward = await tx.ward.create({ data: { tenantId: big.id, branchId, name: `Ward ${w} (${tag})`, kind: w === 5 ? "PRIVATE" : "GENERAL", dailyRatePaise: w === 5 ? 300_000 : 100_000 } }); await tx.bed.createMany({ data: Array.from({ length: 20 }, (_, i) => ({ tenantId: big.id, wardId: ward.id, code: `${w}-${i + 1}` })) }); }
  });
  for (let c = 1; c <= CLINICS; c++) {
    const t = await db.tenant.create({ data: { slug: `c${String(c).padStart(2, "0")}-clinic-${tag}`, name: `Load Clinic ${c} (made-up data)`, kind: "CLINIC", status: "ACTIVE", planCode: "UNLIMITED" } });
    await ensureSystemRoles(db, t.id);
    const ids = await staff(t.id, true, CLINIC, `c${c}`);
    await inTenant(db, t.id, async (tx) => {
      const { id: branchId } = await ensureMainBranch(tx, t.id, "Clinic"); await ensureDefaultFeeItems(tx, t.id); await ensureDefaultLabTests(tx, t.id);
      await timetable(tx, t.id, branchId, ids); await stock(tx, t.id, branchId, 40);
      await tx.$executeRaw`INSERT INTO hms.patients (id, tenant_id, patient_no, full_name, gender, phone, reminder_opt_out, allergy_status, created_at, updated_at)
        SELECT gen_random_uuid(), ${t.id}::uuid, 'CL-' || lpad(i::text, 6, '0'), 'Clinic Sample ' || i, 'FEMALE', '6' || lpad((${c}::int * 1000000 + i)::text, 9, '0'), true, 'NONE_KNOWN', now() - interval '1 year' * (1 - i / 2000.0), now() FROM generate_series(1, 2000) i`;
      await tx.counter.create({ data: { tenantId: t.id, key: "patient", value: 2000 } });
    });
  }
  await db.$executeRawUnsafe("ANALYZE");
  const file = process.env["VOLUME_LOGINS"] ?? "logins-day.json";
  writeFileSync(file, JSON.stringify(logins, null, 2), { mode: 0o600 });
  console.log(`${big.name}: ${Object.values(HOSPITAL).reduce((a, b) => a + b, 0)} more staff and 100 beds; ${CLINICS} clinics. The sign-ins are in ${file}`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => db.$disconnect());
