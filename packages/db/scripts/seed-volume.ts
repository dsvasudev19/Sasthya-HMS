// Made-up volume for load tests: one hospital with about 100,000 patients, 300,000 visits, 500,000 bills, stock and laboratory work.
//   pnpm --filter @hms/db seed:volume            full size (a few minutes, about 1.5 GB)
//   VOLUME_SCALE=0.1 pnpm --filter ...           a tenth of it
// Only into a database whose name says that it is for this ("load" or "volume" in it). Writes the sign-ins to VOLUME_LOGINS as JSON for scripts/load.mjs.
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { createAdminDb } from "../src";
import { hospitalWithStaff, inTenant, printPeople, refuseProduction } from "./seed-people";

refuseProduction("The volume seed");
const name = new URL(process.env["MIGRATOR_DATABASE_URL"] ?? "postgresql://x/none").pathname.slice(1);
if (!/load|volume/.test(name)) { console.error(`The database is called ${name}. Make one for this with "load" or "volume" in its name.`); process.exit(1); }
const scale = Number(process.env["VOLUME_SCALE"] ?? 1), N = { patients: Math.round(100_000 * scale), visits: Math.round(300_000 * scale), pharmacyBills: Math.round(200_000 * scale), medicines: Math.max(200, Math.round(5_000 * scale)), labOrders: Math.round(80_000 * scale), messages: Math.round(300_000 * scale), documents: Math.round(50_000 * scale) };
const db = createAdminDb();

async function main() {
  const tag = Date.now().toString(36).slice(-4), h = await hospitalWithStaff(db, { slug: `volume-${tag}`, name: `Volume Hospital ${tag.toUpperCase()} (made-up data)`, tag });
  const T = h.tenantId, B = h.branchId, ids = (r: string) => h.people.filter((p) => p.role === r).map((p) => p.id), doctors = ids("DOCTOR"), desk = ids("RECEPTIONIST")[0]!;
  const step = async (what: string, sql: string, ...args: unknown[]) => { const t = Date.now(); const n = await inTenant(db, T, (tx) => tx.$executeRawUnsafe(sql.replace(/uuid7\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g, "(lpad(to_hex((extract(epoch FROM $1) * 1000)::bigint), 12, '0') || '7' || substr(md5(random()::text), 1, 3) || '8' || substr(md5(random()::text), 1, 15))::uuid"), ...args)); console.log(`${what}: ${n} in ${((Date.now() - t) / 1000).toFixed(1)} s`); };
  // Ids that begin with the time, as the application makes them, so that the indexes look like real ones.
  await inTenant(db, T, async (tx) => { for (const [i, id] of doctors.entries()) await tx.doctorProfile.create({ data: { tenantId: T, identityId: id, displayName: `Dr Volume ${i + 1}`, specialty: "General medicine", feeInPersonPaise: 50_000 } }); });
  await step("patients", `INSERT INTO hms.patients (id, tenant_id, patient_no, full_name, gender, date_of_birth, phone, reminder_opt_out, allergy_status, created_at, updated_at)
    SELECT uuid7(c.at), $1::uuid, 'VOL-' || lpad(c.i::text, 6, '0'),
      (ARRAY['Asha','Bharat','Chitra','Dinesh','Esha','Farhan','Gita','Harish','Indu','Jatin','Kavya','Lokesh','Meera','Naveen','Ojas','Pooja','Qadir','Rekha','Suresh','Tara'])[1 + (c.i * 7) % 20] || ' ' || (ARRAY['Sample','Example','Madeup','Testing','Volume','Fiction','Nobody','Pretend','Invented','Dummy'])[1 + (c.i / 20) % 10] || ' ' || c.i,
      (CASE WHEN c.i % 2 = 0 THEN 'MALE' ELSE 'FEMALE' END)::hms."Gender", date '1940-01-01' + (c.i * 37) % 30000, '6' || lpad((c.i * 11)::text, 9, '0'), true, 'NONE_KNOWN', c.at, c.at
    FROM (SELECT i, now() - interval '3 years' * (1 - i::float8 / $2::int) AS at FROM generate_series(1, $2::int) i) c`, T, N.patients);
  await step("visits", `INSERT INTO hms.appointments (id, tenant_id, branch_id, patient_id, doctor_id, scheduled_at, token_no, status, reason, created_at, updated_at)
    SELECT uuid7(c.at), $1::uuid, $3::uuid, p.id, ($4::uuid[])[1 + c.i % 2], c.at, 1 + c.i % 300, (CASE WHEN c.at < date_trunc('day', now()) THEN (CASE WHEN c.i % 12 = 0 THEN 'NO_SHOW' ELSE 'COMPLETED' END) WHEN c.i % 3 = 0 THEN 'CHECKED_IN' ELSE 'SCHEDULED' END)::hms."AppointmentStatus", 'Made-up reason', c.at - interval '2 days', c.at
    FROM (SELECT i, date_trunc('minute', now() + interval '1 day' - interval '3 years' * (1 - i::float8 / $2::int)) AS at FROM generate_series(1, $2::int) i) c
    JOIN (SELECT id, row_number() OVER (ORDER BY id) AS n FROM hms.patients WHERE tenant_id = $1::uuid) p ON p.n = 1 + (c.i::bigint * 7919) % $5::int`, T, N.visits, B, doctors, N.patients);
  await step("consultations", `INSERT INTO hms.consultations (id, tenant_id, appointment_id, patient_id, doctor_id, complaints, diagnosis, advice, vitals, completed_at, created_at, updated_at, follow_up_on)
    SELECT uuid7(a.scheduled_at), $1::uuid, a.id, a.patient_id, a.doctor_id, 'Made-up complaint', (ARRAY['Viral fever','Cold','Back pain','Healthy','Gastritis'])[1 + a.token_no % 5], 'Rest', '{"pulse": 72, "bpSystolic": 120, "bpDiastolic": 80}', a.scheduled_at + interval '12 minutes', a.scheduled_at, a.scheduled_at, CASE WHEN a.token_no % 4 = 0 THEN (a.scheduled_at + interval '14 days')::date END
    FROM hms.appointments a WHERE a.tenant_id = $1::uuid AND a.status = 'COMPLETED'`, T);
  await step("medicines", `INSERT INTO hms.medicines (id, tenant_id, name, generic_name, strength, price_paise, reorder_level, barcode, created_at, updated_at)
    SELECT uuid7(now()), $1::uuid, (ARRAY['Madeupcin','Samplemol','Fictazole','Pretendil','Demoxin','Testatin','Nullipril','Voluprofen'])[1 + i % 8] || ' ' || i, 'Generic ' || (i % 400), (ARRAY['5 mg','10 mg','250 mg','500 mg'])[1 + i % 4], 100 + (i * 13) % 9000, 50, '890' || lpad(i::text, 10, '0'), now(), now() FROM generate_series(1, $2::int) i`, T, N.medicines);
  await step("batches", `INSERT INTO hms.stock_batches (id, tenant_id, branch_id, medicine_id, batch_no, expiry_date, qty_received, qty_on_hand, cost_paise)
    SELECT uuid7(now()), $1::uuid, $2::uuid, m.id, 'V' || b, current_date + (b * 97 + m.price_paise) % 700, 500, (m.price_paise * b) % 500, m.price_paise / 2 FROM hms.medicines m, generate_series(1, 4) b WHERE m.tenant_id = $1::uuid`, T, B);
  // A bill for every visit that took place, and the counter sales of the pharmacy.
  await step("visit bills", `INSERT INTO hms.invoices (id, tenant_id, branch_id, invoice_no, patient_id, appointment_id, source, status, subtotal_paise, total_paise, paid_paise, created_by, created_at)
    SELECT uuid7(a.scheduled_at), $1::uuid, $2::uuid, 'VOL-' || row_number() OVER (ORDER BY a.scheduled_at), a.patient_id, a.id, 'MANUAL', (CASE WHEN a.token_no % 25 = 0 THEN 'UNPAID' ELSE 'PAID' END)::hms."InvoiceStatus", 50000, 50000, CASE WHEN a.token_no % 25 = 0 THEN 0 ELSE 50000 END, $3::uuid, a.scheduled_at
    FROM hms.appointments a WHERE a.tenant_id = $1::uuid AND a.scheduled_at < now()`, T, B, desk);
  await step("pharmacy bills", `INSERT INTO hms.invoices (id, tenant_id, branch_id, invoice_no, customer_name, source, status, subtotal_paise, total_paise, paid_paise, created_by, created_at)
    SELECT uuid7(c.at), $1::uuid, $2::uuid, 'VOP-' || c.i, 'Walk-in', 'PHARMACY', 'PAID', 20000, 20000, 20000, $3::uuid, c.at FROM (SELECT i, now() - interval '3 years' * (1 - i::float8 / $4::int) AS at FROM generate_series(1, $4::int) i) c`, T, B, desk, N.pharmacyBills);
  await step("bill lines", `INSERT INTO hms.invoice_lines (id, tenant_id, invoice_id, kind, description, quantity, unit_paise, amount_paise) SELECT uuid7(i.created_at), $1::uuid, i.id, (CASE WHEN i.source = 'PHARMACY' THEN 'MEDICINE' ELSE 'CONSULTATION' END)::hms."LineKind", 'Made-up item ' || n, 1, i.subtotal_paise / 2, i.subtotal_paise / 2 FROM hms.invoices i, generate_series(1, 2) n WHERE i.tenant_id = $1::uuid`, T);
  await step("payments", `INSERT INTO hms.payments (id, tenant_id, branch_id, business_date, invoice_id, amount_paise, method, received_by, received_at) SELECT uuid7(i.created_at), $1::uuid, i.branch_id, (i.created_at AT TIME ZONE 'Asia/Kolkata')::date, i.id, i.paid_paise, (ARRAY['CASH','UPI','CARD'])[1 + (i.paid_paise / 100 + extract(minute FROM i.created_at)::int) % 3]::hms."PaymentMethod", i.created_by, i.created_at FROM hms.invoices i WHERE i.tenant_id = $1::uuid AND i.paid_paise > 0`, T);
  await step("laboratory orders", `INSERT INTO hms.lab_orders (id, tenant_id, branch_id, order_no, patient_id, status, created_at, collected_at, released_at, ordered_by)
    SELECT uuid7(c.at), $1::uuid, $2::uuid, 'VOL-L-' || c.i, p.id, (CASE WHEN c.at < now() - interval '1 day' THEN 'RELEASED' WHEN c.i % 2 = 0 THEN 'COLLECTED' ELSE 'ORDERED' END)::hms."LabOrderStatus", c.at, CASE WHEN c.i % 2 = 0 OR c.at < now() - interval '1 day' THEN c.at END, CASE WHEN c.at < now() - interval '1 day' THEN c.at + interval '4 hours' END, $4::uuid
    FROM (SELECT i, now() - interval '3 years' * (1 - i::float8 / $3::int) AS at FROM generate_series(1, $3::int) i) c JOIN (SELECT id, row_number() OVER (ORDER BY id) AS n FROM hms.patients WHERE tenant_id = $1::uuid) p ON p.n = 1 + (c.i::bigint * 6007) % $5::int`, T, B, N.labOrders, doctors[0], N.patients);
  await step("laboratory tests ordered", `INSERT INTO hms.lab_order_items (id, tenant_id, order_id, test_id, test_name, price_paise) SELECT uuid7(o.created_at), $1::uuid, o.id, t.id, t.name, t.price_paise FROM hms.lab_orders o, (SELECT id, name, price_paise FROM hms.lab_tests WHERE tenant_id = $1::uuid AND code IN ('HB', 'FBS')) t WHERE o.tenant_id = $1::uuid`, T);
  await step("messages", `INSERT INTO hms.messages (id, tenant_id, patient_id, to_phone, template, body, status, sent_at, dedupe_key, created_at) SELECT uuid7(a.created_at), $1::uuid, a.patient_id, '6000000000', 'APPOINTMENT_CONFIRMED', 'Made-up message', 'DELIVERED', a.created_at, 'vol:' || a.id, a.created_at FROM hms.appointments a WHERE a.tenant_id = $1::uuid LIMIT $2::int`, T, N.messages);
  await step("audit entries", `INSERT INTO hms.audit_logs (id, tenant_id, actor_identity_id, action, entity, entity_id, created_at) SELECT uuid7(a.created_at), $1::uuid, $2::uuid, 'patient.view', 'patient', a.patient_id::text, a.created_at FROM hms.appointments a WHERE a.tenant_id = $1::uuid`, T, desk);
  await inTenant(db, T, (tx) => tx.counter.createMany({ data: [{ tenantId: T, key: "patient", value: N.patients }], skipDuplicates: true }));
  await db.$executeRawUnsafe("ANALYZE");
  if (process.env["VOLUME_LOGINS"]) writeFileSync(process.env["VOLUME_LOGINS"], JSON.stringify(h.people.map(({ role, login, password }) => ({ role, login, password })), null, 2), { mode: 0o600 });
  console.log(`\nVolume Hospital ${tag.toUpperCase()}:`); printPeople(h.people);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => db.$disconnect());
