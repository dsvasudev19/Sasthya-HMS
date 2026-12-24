import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { abhaInput } from "@hms/contracts";
import { withTenant, type Patient, type PrismaClient } from "@hms/db";
import { buildFhirDocumentBundle } from "../abdm/fhir";
import { recordAbha } from "../abha";
import { inScope } from "../authz";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { IN_ORDER } from "../safety";
import { seal } from "../sealed";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const text = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === "" ? null : v));
const configInput = z.object({
  hfrFacilityId: text(50), facilityName: text(100), hipId: text(50), clientId: text(100),
  /** Left out: keep the stored one. Null: forget it. */
  clientSecret: z.string().trim().min(1, "Type the client secret, or leave it as it is").max(500).nullable().optional(),
  sandbox: z.boolean().optional(),
  active: z.boolean().optional(),
});
const abhaView = (p: Patient) => ({ id: p.id, abhaNumber: p.abhaNumber, abhaAddress: p.abhaAddress, abhaStatus: p.abhaStatus, abhaCapturedAt: p.abhaCapturedAt });

/** ABHA capture, the visit export and the hospital's ABDM settings. What the national gateway itself calls is in abdmGateway.ts. */
export default async function abdmRoutes(app: FastifyInstance, { db, secret, gatewayAvailable }: { db: PrismaClient; secret: string; gatewayAvailable: boolean }) {
  // ── ABHA, as the patient gave it ──
  app.put("/patients/:id/abha", { config: { care: "normal" }, preHandler: staffGuard("patients:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = abhaInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => abhaView(await recordAbha(tx, { tenantId, actorId: staff(req).sub, patientId: id, ...input, source: "patient_page" })));
  });

  app.delete("/patients/:id/abha", { config: { care: "normal" }, preHandler: staffGuard("patients:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => abhaView(await recordAbha(tx, { tenantId, actorId: staff(req).sub, patientId: id, abhaNumber: null, abhaAddress: null, source: "patient_page" })));
  });

  // ── one visit as a FHIR file ──
  app.get("/consultations/:id/fhir", { preHandler: [staffGuard("clinical:read"), staffGuard("abdm:write")] }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const profile = await db.tenantProfile.findUnique({ where: { tenantId } });
    const out = await withTenant(db, tenantId, async (tx) => {
      const c = await tx.consultation.findFirst({ where: { id, appointment: inScope(req) }, include: { appointment: true, patient: true, doctor: { select: { fullName: true } }, items: { orderBy: IN_ORDER } } });
      if (!c) throw httpError(404, "Consultation not found");
      const config = await tx.abdmFacilityConfig.findUnique({ where: { tenantId }, select: { hfrFacilityId: true } });
      const dp = c.doctorId ? await tx.doctorProfile.findUnique({ where: { tenantId_identityId: { tenantId, identityId: c.doctorId } } }) : null;
      const doctorName = dp?.displayName ?? c.doctor?.fullName;
      const bundle = buildFhirDocumentBundle({
        hospital: { id: tenant.id, name: tenant.name, hfrId: config?.hfrFacilityId, registrationNo: profile?.registrationNo, address: profile ? { line1: profile.addressLine1, city: profile.city, state: profile.state, pincode: profile.pincode } : null },
        patient: c.patient,
        doctor: c.doctorId && doctorName ? { id: c.doctorId, name: doctorName, registrationNo: dp?.registrationNo, hprId: dp?.hprId } : null,
        visit: { id: c.appointment.id, status: c.appointment.status, channel: c.appointment.channel },
        consultation: { ...c, startedAt: c.createdAt },
      });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "consultation.export_fhir", entity: "consultation", entityId: id, meta: { patientId: c.patientId, bundleId: bundle.id, signed: c.completedAt !== null } } });
      return { bundle, name: c.rxNo ?? `draft-${c.id.slice(0, 8)}` };
    });
    return reply.header("content-type", "application/fhir+json").header("content-disposition", `attachment; filename="${out.name}.fhir.json"`).header("cache-control", "private, no-store").send(out.bundle);
  });

  // ── the hospital's own registration details ──
  type Config = NonNullable<Awaited<ReturnType<PrismaClient["abdmFacilityConfig"]["findUnique"]>>>;
  const configView = (c: Config | null) => ({
    hfrFacilityId: c?.hfrFacilityId ?? null, facilityName: c?.facilityName ?? null, hipId: c?.hipId ?? null, clientId: c?.clientId ?? null,
    clientSecretSet: !!c?.clientSecretEnc, sandbox: c?.sandbox ?? true, active: !!c?.active && gatewayAvailable, gatewayAvailable,
  });

  app.get("/abdm/facility-config", { preHandler: staffGuard("abdm:read") }, async (req) => {
    const tenantId = staff(req).tid;
    return configView(await withTenant(db, tenantId, (tx) => tx.abdmFacilityConfig.findUnique({ where: { tenantId } })));
  });

  app.put("/abdm/facility-config", { config: { care: "normal" }, preHandler: [featureGate(db, "abdm"), staffGuard("settings:write")] }, async (req) => {
    const { clientSecret, ...plain } = configInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const before = await tx.abdmFacilityConfig.findUnique({ where: { tenantId } });
      const active = plain.active ?? before?.active ?? false, hipId = plain.hipId === undefined ? before?.hipId : plain.hipId;
      if (plain.active && !gatewayAvailable) throw httpError(409, "This system has no connection to the ABDM gateway, so it cannot be switched on");
      if (active && !hipId) throw httpError(409, "Enter the HIP ID before switching the connection on, or switch it off first");
      const data = { ...plain, ...(clientSecret === undefined ? {} : { clientSecretEnc: clientSecret && seal(secret, "abdm-client-secret", clientSecret) }), updatedBy: staff(req).sub };
      const saved = await tx.abdmFacilityConfig
        .upsert({ where: { tenantId }, create: { tenantId, ...data, hipId, active }, update: data }) // the created row is checked even when the update wins, so it must be complete
        .catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "Another hospital on this system already uses that HIP ID. Contact support") : e; });
      const changed = (Object.keys(plain) as (keyof typeof plain)[]).filter((k) => plain[k] !== undefined && plain[k] !== (before?.[k] ?? (k === "sandbox" ? true : k === "active" ? false : null)));
      // That the secret changed is on record; what it was or is never goes anywhere.
      if (changed.length || clientSecret !== undefined) await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "abdm.settings", entity: "abdm_facility_config", entityId: tenantId, meta: { changed, ...(clientSecret === undefined ? {} : { clientSecret: clientSecret ? "set" : "cleared" }) } } });
      return configView(saved);
    });
  });
}
