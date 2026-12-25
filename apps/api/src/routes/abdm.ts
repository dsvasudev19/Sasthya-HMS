import type { FastifyInstance } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import { abhaInput } from "@hms/contracts";
import { withTenant, type Patient, type TenantTx } from "@hms/db";
import { asHttp, call, forgetSession, hospitalOf, NOT_SET_UP, type Abdm } from "../abdm/client";
import { CALLBACK_ROOT, confirmedStatus, PATH } from "../abdm/config";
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
/** A facility's number in the Health Facility Registry: IN and ten digits. ABDM uses the same number as the HIP and HIU id. */
const hfrId = z.string().trim().toUpperCase().regex(/^IN\d{10}$/, "A Health Facility Registry ID is IN followed by 10 digits").nullable().optional().or(z.literal("").transform(() => null));
const configInput = z.object({
  hfrFacilityId: hfrId, facilityName: text(100), hipId: z.string().trim().max(50).regex(/^[\w.-]*$/, "Letters, digits, dots and dashes only").nullable().optional().transform((v) => (v === "" ? null : v)), clientId: text(100),
  /** Left out: keep the stored one. Null: forget it. */
  clientSecret: z.string().trim().min(1, "Type the client secret, or leave it as it is").max(500).nullable().optional(),
  sandbox: z.boolean().optional(),
});
export const abhaView = (p: Patient) => ({ id: p.id, abhaNumber: p.abhaNumber, abhaAddress: p.abhaAddress, abhaStatus: p.abhaStatus, abhaCapturedAt: p.abhaCapturedAt, abhaVerifiedAt: p.abhaVerifiedAt, abhaVerifiedVia: p.abhaVerifiedVia, abhaSharingAgreedAt: p.abhaSharingAgreedAt });

/** ABHA as the patient gave it, the visit export and the hospital's own ABDM connection. Creating and checking an ABHA is in abdmAbha.ts, records and consents in abdmRecords.ts. */
export default async function abdmRoutes(app: FastifyInstance, { db, secret, x }: { db: Abdm["db"]; secret: string; /** Null: this installation has no connection at all. */ x: Abdm | null }) {
  // Writing down an ABHA number and the FHIR file of a visit need no connection. Everything else is the optional module.
  const gate = featureGate(db, "abdm");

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

  // ── the hospital's own connection ──
  type Config = NonNullable<Awaited<ReturnType<Abdm["db"]["abdmFacilityConfig"]["findUnique"]>>>;
  /** Everything the settings page shows as done is a fact from this row: the "last worked" times are written only when the other side answered (abdm/client.ts). */
  const configView = async (tx: TenantTx, tenantId: string, c: Config | null) => {
    const sandbox = c?.sandbox ?? true, doctors = await tx.doctorProfile.findMany({ where: { active: true }, select: { registrationNo: true, hprId: true } });
    return {
      hfrFacilityId: c?.hfrFacilityId ?? null, facilityName: c?.facilityName ?? null, hipId: c?.hipId ?? null, clientId: c?.clientId ?? null, clientSecretSet: !!c?.clientSecretEnc, sandbox, active: !!c?.active && !!x, gatewayAvailable: !!x,
      /** What an ABHA confirmed through this connection is called: VERIFIED only for the national service itself. */
      confirms: x ? confirmedStatus(x.platform, sandbox) : null,
      lastOkAt: c?.lastOkAt ?? null, lastOkCall: c?.lastOkCall ?? null, lastErrorAt: c?.lastErrorAt ?? null, lastErrorCall: c?.lastErrorCall ?? null, lastErrorText: c?.lastErrorText ?? null, clockOffsetMs: c?.clockOffsetMs ?? null,
      callback: { address: x?.platform.publicUrl ? `${x.platform.publicUrl}${CALLBACK_ROOT}` : null, registered: c?.callbackUrl ?? null, registeredAt: c?.callbackSetAt ?? null, trusted: !!x?.platform.trust(sandbox) }, consentSignature: x?.platform.consentSignature ?? null,
      facility: { roles: c?.facilityRoles ?? [], checkedAt: c?.facilityCheckedAt ?? null }, liveAt: c?.active ? c.liveAt : null, messages: x?.messagingLive ?? false,
      doctors: { total: doctors.length, registered: doctors.filter((d) => d.registrationNo).length, hpr: doctors.filter((d) => d.hprId).length },
    };
  };
  const readConfig = (tenantId: string) => withTenant(db, tenantId, async (tx) => configView(tx, tenantId, await tx.abdmFacilityConfig.findUnique({ where: { tenantId } })));
  const connected = async (tenantId: string) => { if (!x) throw httpError(409, "This system has no connection to ABDM"); const h = await hospitalOf(x, tenantId); if (!h) throw httpError(409, NOT_SET_UP); return { x, h }; };

  app.get("/abdm/facility-config", { preHandler: [gate, staffGuard("abdm:read")] }, async (req) => readConfig(staff(req).tid));

  app.put("/abdm/facility-config", { config: { care: "normal" }, preHandler: [gate, staffGuard("settings:write")] }, async (req) => {
    const { clientSecret, ...plain } = configInput.parse(req.body), tenantId = staff(req).tid;
    const out = await withTenant(db, tenantId, async (tx) => {
      const before = await tx.abdmFacilityConfig.findUnique({ where: { tenantId } });
      const isNew = (k: keyof typeof plain, none: unknown) => plain[k] !== undefined && plain[k] !== (before?.[k] ?? none);
      const changed = (Object.keys(plain) as (keyof typeof plain)[]).filter((k) => isNew(k, k === "sandbox" ? true : null));
      // Another account or environment is another connection: nothing that was true of the old one is carried over, and the hospital is no longer live.
      const fresh = clientSecret !== undefined || changed.some((k) => k === "clientId" || k === "sandbox" || k === "hipId");
      if (fresh && before?.active) throw httpError(409, "Switch ABDM off before changing the connection");
      const data = { ...plain, ...(clientSecret === undefined ? {} : { clientSecretEnc: clientSecret && seal(secret, "abdm-client-secret", clientSecret) }), updatedBy: staff(req).sub, ...(fresh ? { lastOkAt: null, lastOkCall: null, lastErrorAt: null, lastErrorCall: null, lastErrorText: null, clockOffsetMs: null, callbackUrl: null, callbackSetAt: null, facilityRoles: [], facilityCheckedAt: null } : {}) };
      const saved = await tx.abdmFacilityConfig.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
      // That the secret changed is on record; what it was or is never goes anywhere.
      if (changed.length || clientSecret !== undefined) await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "abdm.settings", entity: "abdm_facility_config", entityId: tenantId, meta: { changed, ...(clientSecret === undefined ? {} : { clientSecret: clientSecret ? "set" : "cleared" }) } } });
      return configView(tx, tenantId, saved);
    });
    forgetSession(tenantId);
    return out;
  });

  /** Signs in to ABDM with the saved credentials and asks which facilities they cover. */
  app.post("/abdm/connection/check", { config: { care: "normal" }, preHandler: [gate, staffGuard("settings:write")] }, async (req) => {
    const tenantId = staff(req).tid, { x, h } = await connected(tenantId);
    const { body } = await call(x, h, { name: "services", method: "GET", path: PATH.services, repeatable: true }).catch(asHttp) as Awaited<ReturnType<typeof call>>;
    const services = (Array.isArray(body["services"]) ? body["services"] : []) as { id?: unknown; types?: unknown; active?: unknown }[], url = (body["bridge"] as { url?: unknown } | undefined)?.url;
    const mine = h.hipId ? services.find((s) => s?.id === h.hipId && s.active !== false) : undefined;
    await withTenant(db, tenantId, async (tx) => {
      await tx.abdmFacilityConfig.update({ where: { tenantId }, data: { facilityRoles: mine && Array.isArray(mine.types) ? mine.types.map(String).slice(0, 10) : [], facilityCheckedAt: new Date(), callbackUrl: typeof url === "string" && url ? url.slice(0, 300) : null } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "abdm.check", entity: "abdm_facility_config", entityId: tenantId, meta: { facilities: services.length, found: !!mine } } });
    });
    return readConfig(tenantId);
  });

  /** Tells ABDM where to reach this system. */
  app.post("/abdm/connection/callback", { config: { care: "normal" }, preHandler: [gate, staffGuard("settings:write")] }, async (req) => {
    const tenantId = staff(req).tid, { x, h } = await connected(tenantId);
    if (!x.platform.publicUrl) throw httpError(409, "The public address of this system is not set. Whoever runs the server sets ABDM_PUBLIC_URL");
    const url = `${x.platform.publicUrl}${CALLBACK_ROOT}`;
    await call(x, h, { name: "callback address", method: "PATCH", path: PATH.bridgeUrl, body: { url } }).catch(asHttp);
    await withTenant(db, tenantId, async (tx) => {
      await tx.abdmFacilityConfig.update({ where: { tenantId }, data: { callbackUrl: url, callbackSetAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "abdm.callback", entity: "abdm_facility_config", entityId: tenantId, meta: { url } } });
    });
    return readConfig(tenantId);
  });

  /** The switch that lets patient records move. It is the owner's, and it turns on only what has been shown to work. */
  app.post("/abdm/live", { config: { care: "normal" }, preHandler: [gate, staffGuard("abdm:golive")] }, async (req) => {
    const { on } = z.object({ on: z.boolean() }).parse(req.body), tenantId = staff(req).tid;
    if (on) {
      await connected(tenantId);
      const c = await readConfig(tenantId);
      const missing = [
        !c.hfrFacilityId && "the Health Facility Registry ID", !c.hipId && "the HIP ID", !c.lastOkAt && "a successful connection check", !c.facility.roles.length && "this facility on your ABDM account",
        !c.callback.trusted && "the keys that prove a message is from ABDM (set on the server)", !(c.callback.registered && c.callback.registered === c.callback.address) && "the callback address, registered with ABDM",
      ].filter(Boolean);
      if (missing.length) throw httpError(409, `Still missing: ${missing.join("; ")}`, { code: "ABDM_NOT_READY", missing });
    }
    return withTenant(db, tenantId, async (tx) => {
      const saved = await tx.abdmFacilityConfig.update({ where: { tenantId }, data: on ? { active: true, liveBy: staff(req).sub, liveAt: new Date() } : { active: false } })
        .catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "Another hospital on this system already uses that HIP ID. Contact support") : (e as { code?: string }).code === "P2025" ? httpError(409, NOT_SET_UP) : e; });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: on ? "abdm.live" : "abdm.off", entity: "abdm_facility_config", entityId: tenantId, meta: { sandbox: saved.sandbox } } });
      return configView(tx, tenantId, saved);
    });
  });

  /** The code a counter puts up for "scan and share". */
  app.get("/abdm/counter-qr", { preHandler: [gate, staffGuard("abdm:read")] }, async (req, reply) => {
    const { counter } = z.object({ counter: z.string().trim().regex(/^[A-Za-z0-9]{1,20}$/, "Letters and digits only, 20 at most") }).parse(req.query);
    const { h } = await connected(staff(req).tid);
    if (!h.active || !h.hipId) throw httpError(409, "Switch ABDM on first: until then nobody would receive what is shared");
    const url = `${h.endpoints.shareQr}?hip-id=${encodeURIComponent(h.hipId)}&counter-id=${counter}`;
    return reply.header("content-type", "image/svg+xml").header("cache-control", "private, no-store").header("content-disposition", `inline; filename="abdm-counter-${counter}.svg"`).send(await QRCode.toString(url, { type: "svg", margin: 2, errorCorrectionLevel: "M" }));
  });
}
