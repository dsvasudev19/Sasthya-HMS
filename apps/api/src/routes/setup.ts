import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { birthDateProblem, OLDEST_AGE, readBirth, ymdSchema } from "@hms/contracts";
import { withTenant, type PrismaClient } from "@hms/db";
import { hasPermission } from "../authz";
import { getProfile } from "../tax";
import { staff, staffGuard } from "../guards";
import { featureGate, moduleOn } from "../gates";
import { nextSeq } from "@hms/db";

interface Step { key: string; title: string; detail: string; done: boolean; href: string; /** Worth doing, but patients can be seen and billed without it. */ optional?: boolean }

const COLUMN: Record<string, string> = { fullName: "name", phone: "mobile number", gender: "gender", dateOfBirth: "date of birth", ageYears: "age", language: "language" };
/** What is wrong with a row of a spreadsheet, with the names its columns have there. */
function importProblem(issues: { path: PropertyKey[]; message: string; code?: string }[], row: Record<string, unknown>): string {
  return [...new Set(issues.map((x) => { const k = String(x.path[0] ?? ""); return x.code === "custom" ? x.message : row[k] === undefined || row[k] === "" ? `The ${COLUMN[k] ?? "row"} is missing` : k === "phone" ? "The mobile number is not a 10-digit Indian number" : `The ${COLUMN[k] ?? "row"} cannot be read: ${String(row[k]).slice(0, 40)}`; }))].join(". ");
}

/** Day-one readiness: what a new hospital still has to set up, worked out from its own data so it can never go stale. */
export default async function setupRoutes(app: FastifyInstance, { db, messagingLive, paymentsLive }: { db: PrismaClient; messagingLive: boolean; paymentsLive: boolean }) {
  app.get("/setup/status", { preHandler: staffGuard() }, async (req) => {
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const pharmacy = await moduleOn(db, tenantId, "pharmacy"), messaging = await moduleOn(db, tenantId, "messaging");
    const members = new Set((await db.tenantMembership.findMany({ where: { tenantId } })).map((m) => m.identityId)).size;
    const data = await withTenant(db, tenantId, async (tx) => ({
      profile: await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "profile" } } }),
      bills: await getProfile(tx, tenantId, tenant.name),
      patients: await tx.patient.count(),
      visits: await tx.appointment.count({ where: { invoice: { status: { not: "VOID" } } } }),
      sales: await tx.dispense.count({ where: { voidedAt: null } }),
      doctors: await tx.doctorSchedule.count(),
      medicines: await tx.medicine.count(),
      stock: await tx.stockBatch.count(),
    }));
    const p = (data.profile?.value ?? {}) as { address?: string; phone?: string; upiVpa?: string; drugLicence?: string };
    const store = tenant.kind === "PHARMACY";
    // The shortest way to a first patient seen and billed comes first, in the order it is done.
    const steps: Step[] = [
      { key: "profile", title: `Your ${store ? "shop" : tenant.kind === "CLINIC" ? "clinic" : "hospital"}'s details`, detail: `The name, address and phone printed on every bill${store ? "" : " and prescription"}.`, done: !!p.address && !!p.phone, href: "/settings?tab=profile" },
      { key: "gst", title: "GST", detail: "Say whether you are registered for GST. Until then every bill is a plain receipt without GST.", done: !!data.bills.gstin || data.bills.gstStatus === "UNREGISTERED", href: "/settings?tab=tax" },
      ...(store ? [] : [{ key: "doctors", title: "Doctors, their hours and fees", detail: "The days and times each doctor sees patients, and the consultation fee.", done: data.doctors > 0, href: "/settings?tab=doctors" }]),
      ...(pharmacy ? [{ key: "medicines", title: "Medicines and opening stock", detail: "Bring them in from a spreadsheet with batch, expiry and quantity.", done: data.medicines > 0 && data.stock > 0, href: "/pharmacy/inventory", optional: !store }] : []),
      store ? { key: "first", title: "Your first sale", detail: "Open the counter, sell one medicine and print the bill.", done: data.sales > 0, href: "/pharmacy/pos" }
        : { key: "first", title: "Your first patient and bill", detail: "At the front desk, press New patient. They are registered, given a token and billed in one step.", done: data.visits > 0, href: "/checkin" },
      { key: "staff", title: "Your team", detail: "Give every person their own sign-in and a role.", done: members > 1, href: "/staff", optional: tenant.kind !== "HOSPITAL" },
      ...(store ? [] : [{ key: "patients", title: "Your patient register", detail: "Bring the patients you already have in from a spreadsheet.", done: data.patients > 0, href: "/patients", optional: true }]),
      ...(pharmacy ? [{ key: "licence", title: "Drug licence on medicine bills", detail: "The licence number is printed on every medicine bill.", done: !!p.drugLicence, href: "/settings?tab=licence", optional: true }] : []),
      { key: "payments", title: "Take payments by UPI", detail: paymentsLive ? "Online payment links are switched on." : "Add your UPI id, and a QR code for the exact amount shows while you take a payment. Payment links need a payment gateway account.", done: !!p.upiVpa || paymentsLive, href: "/settings?tab=profile", optional: true },
      ...(messaging ? [{ key: "messages", title: "Text messages to patients", detail: messagingLive ? "Messages go out through your SMS service." : "No SMS service is connected to this installation, so patients receive nothing yet. Whoever runs the server connects one.", done: messagingLive, href: "/messages", optional: true }] : []),
    ];
    const required = steps.filter((s) => !s.optional);
    return { steps, percent: Math.round((required.filter((s) => s.done).length / required.length) * 100), ready: required.every((s) => s.done), manage: hasPermission(req, "settings:write") || hasPermission(req, "team:manage") };
  });

  // ── bring an existing patient register across ──
  const patientRow = z.object({
    fullName: z.string().trim().min(2).max(100),
    phone: z.string().regex(/^[6-9]\d{9}$/).optional(),
    gender: z.enum(["MALE", "FEMALE", "OTHER"]).optional(),
    dateOfBirth: ymdSchema.superRefine((d, ctx) => { const problem = birthDateProblem(d); if (problem) ctx.addIssue({ code: "custom", message: problem }); }).optional(),
    // An old register often has an age instead of a birthday.
    ageYears: z.coerce.number().int().min(0).max(OLDEST_AGE).optional(),
    language: z.enum(["en", "hi"]).optional(),
  });
  app.post("/patients/import", { config: { care: "normal" }, preHandler: [featureGate(db, "imports"), staffGuard("patients:write")] }, async (req) => {
    const { rows, dryRun } = z.object({ rows: z.array(z.record(z.string(), z.unknown())).min(1).max(500), dryRun: z.boolean().default(false) }).parse(req.body);
    const tenantId = staff(req).tid;
    const prefix = (await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).slug.slice(0, 3).toUpperCase();
    const out = { created: 0, duplicates: 0, errors: [] as { row: number; name?: string; message: string }[] };
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      const seen = new Set<string>();
      for (const [i, raw] of rows.entries()) {
        const parsed = patientRow.safeParse(raw);
        if (!parsed.success) { out.errors.push({ row: i + 1, name: typeof raw["fullName"] === "string" ? raw["fullName"] : undefined, message: importProblem(parsed.error.issues, raw) }); continue; }
        const r = parsed.data;
        // The same person twice (same phone and name, in the file or already registered) is not added again.
        const key = `${r.fullName.toLowerCase()}|${r.phone ?? ""}`;
        const dup = seen.has(key) || (r.phone ? !!(await tx.patient.findFirst({ where: { mergedIntoId: null, phone: r.phone, fullName: { equals: r.fullName, mode: "insensitive" } } })) : false);
        if (dup) { out.duplicates++; continue; }
        seen.add(key);
        if (!dryRun) { const n = await nextSeq(tx, tenantId, "patient"); await tx.patient.create({ data: { tenantId, patientNo: `${prefix}-${String(n).padStart(6, "0")}`, fullName: r.fullName, phone: r.phone, gender: r.gender, ...readBirth(r.dateOfBirth ? { dateOfBirth: new Date(`${r.dateOfBirth}T00:00:00Z`) } : { ageYears: r.ageYears }), language: r.language } }); }
        out.created++;
      }
      if (!dryRun) await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "patients.import", entity: "patient", meta: { rows: rows.length, created: out.created, duplicates: out.duplicates, errors: out.errors.length } } });
    }, { timeout: 120_000, maxWait: 20_000 });
    return { ...out, dryRun };
  });
}
