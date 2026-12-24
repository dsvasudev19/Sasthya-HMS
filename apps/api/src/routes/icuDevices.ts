import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { hashToken, newRefreshToken } from "@hms/auth";
import { FIELD } from "@hms/clinical-safety/icu";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { inScope } from "../authz";
import { platformFlags } from "../flags";
import { featureGate, moduleOn } from "../gates";
import { staff, staffGuard } from "../guards";
import { intensiveBeds } from "../icu/beds";
import { DEVICE_FIELDS, factorOf, receive, unitsFor, type Incoming } from "../icu/devices";
import { ackFor, Hl7Error, parseOru, type Oru } from "@hms/device-messages/hl7";
import { limit, throttleKey, type Rule } from "../throttle";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
/** A gateway that sends every few seconds is fine; one that has gone wild is not. */
const PER_DEVICE: Rule = { max: 120, windowS: 60, blockS: 60 }, WRONG_KEYS: Rule = { max: 30, windowS: 600, blockS: 600 };
const mapping = z.record(z.string().trim().min(1).max(80), z.object({ field: z.string().refine((f) => !!FIELD.get(f)?.device, "A device cannot send this reading"), unit: z.string().trim().max(20).optional() }).refine((m) => !m.unit || factorOf(m.field, m.unit) !== null, "That unit does not fit this reading")).refine((m) => Object.keys(m).length <= 100, "Too many codes");
const input = z.object({ name: z.string().trim().min(2).max(60), kind: z.enum(["MONITOR", "VENTILATOR", "OTHER"]), keepMinutes: z.union([z.literal(1), z.literal(5), z.literal(15), z.literal(30), z.literal(60)]).default(15), mapping: mapping.default({}) });

/**
 * Bedside devices, and the address their gateway sends to. A gateway sends JSON or HL7 v2 ORU^R01 over HTTPS with the device's own key:
 *
 *   POST /webhooks/icu-readings
 *   Authorization: Device <key>
 *   Content-Type: application/json
 *   { "messageId": "42", "bed": "ICU-01", "patientNo": "SUN-2026-00012",
 *     "readings": [ { "code": "pulse", "value": 88, "unit": "/min", "at": "2026-12-24T14:00:00+05:30" } ] }
 *
 * `bed` and `patientNo` may be left out. If they are there they must agree with the hospital's record, or nothing is kept. `code` is one of this chart's own
 * names (GET /icu/devices lists them) or a code from the device's mapping. The answer says how many were kept, how many were there already and what was left
 * out and why. As `application/hl7-v2` the body is one ORU^R01 and the answer an ACK. Only tested with a stand-in sender, not with a real monitor.
 */
export default async function icuDeviceRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const manage = { preHandler: [featureGate(db, "icu"), staffGuard("icu:manage")], config: { care: "normal" as const } };
  const select = { id: true, name: true, kind: true, mapping: true, keepMinutes: true, lastSeenAt: true, problem: true, problemAt: true, createdAt: true, beds: { where: { toAt: null }, select: { fromAt: true, bed: { select: { id: true, code: true, ward: { select: { name: true } } } } } } } as const;
  const mine = async (tx: TenantTx, req: FastifyRequest, id: string) => { const d = await tx.icuDevice.findFirst({ where: { id, endedAt: null, ...inScope(req) }, select }); if (!d) throw httpError(404, "Device not found"); return d; };
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, id: string, meta?: object) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity: "icu_device", entityId: id, meta: meta as never } });

  app.get("/icu/devices", { preHandler: manage.preHandler }, async (req) => ({
    devices: (await withTenant(db, staff(req).tid, (tx) => tx.icuDevice.findMany({ where: { endedAt: null, ...inScope(req) }, select, orderBy: { name: "asc" } }))).map(({ beds, ...d }) => ({ ...d, bed: beds[0] ? { id: beds[0].bed.id, name: `${beds[0].bed.ward.name}, bed ${beds[0].bed.code}`, since: beds[0].fromAt } : null })),
    fields: DEVICE_FIELDS.map((f) => ({ key: f.key, label: f.label, unit: f.unit, units: unitsFor(f.key) })), address: "/webhooks/icu-readings",
  }));
  app.post("/icu/devices", manage, async (req, reply) => {
    const i = input.parse(req.body), { tid: tenantId, sub } = staff(req), key = newRefreshToken();
    return reply.code(201).header("cache-control", "no-store").send(await withTenant(db, tenantId, async (tx) => {
      const d = await tx.icuDevice.create({ data: { tenantId, branchId: req.access!.branchId, createdBy: sub, keyHash: key.hash, ...i }, select });
      await audit(tx, req, "icu.device_add", d.id, { name: d.name });
      // Shown once: only a hash is kept.
      return { device: d, key: `${tenantId}.${key.token}` };
    }));
  });
  app.patch("/icu/devices/:id", manage, async (req) => {
    const { id } = idParam.parse(req.params), i = input.partial().parse(req.body), sent = Object.keys(req.body as object);
    return withTenant(db, staff(req).tid, async (tx) => { await mine(tx, req, id); await tx.icuDevice.updateMany({ where: { id }, data: Object.fromEntries(Object.entries(i).filter(([k]) => sent.includes(k))) }); await audit(tx, req, "icu.device_change", id, { changed: sent }); return mine(tx, req, id); });
  });
  app.post("/icu/devices/:id/key", manage, async (req, reply) => {
    const { id } = idParam.parse(req.params), key = newRefreshToken();
    await withTenant(db, staff(req).tid, async (tx) => { await mine(tx, req, id); await tx.icuDevice.updateMany({ where: { id }, data: { keyHash: key.hash } }); await audit(tx, req, "icu.device_key", id); });
    return reply.header("cache-control", "no-store").send({ key: `${staff(req).tid}.${key.token}` });
  });
  // Moving a device from bed to bed is a nurse's everyday work, and has to be possible at once.
  app.post("/icu/devices/:id/bed", { preHandler: [featureGate(db, "icu"), staffGuard("icu:chart", "icu:manage")], config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), { bedId } = z.object({ bedId: z.string().uuid().nullable() }).parse(req.body), { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      await mine(tx, req, id);
      await tx.$queryRaw`SELECT id FROM hms.icu_devices WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      if (bedId && !(await tx.bed.count({ where: { id: bedId, active: true, ward: { ...inScope(req) }, ...intensiveBeds } }))) throw httpError(404, "Intensive care bed not found");
      const now = new Date(), was = await tx.icuDeviceBed.findFirst({ where: { deviceId: id, toAt: null } });
      if (was?.bedId !== bedId) {
        if (was) await tx.icuDeviceBed.update({ where: { id: was.id }, data: { toAt: now } });
        if (bedId) await tx.icuDeviceBed.create({ data: { tenantId, deviceId: id, bedId, fromAt: now, setBy: sub } });
        await tx.icuDevice.updateMany({ where: { id }, data: { problem: null, problemAt: null } });
        await audit(tx, req, "icu.device_bed", id, { from: was?.bedId ?? null, to: bedId });
      }
      return { ok: true };
    });
  });
  app.get("/icu/devices/at-beds", { preHandler: [featureGate(db, "icu"), staffGuard("icu:read", "icu:manage")] }, async (req) => withTenant(db, staff(req).tid, async (tx) => ({
    devices: (await tx.icuDevice.findMany({ where: { endedAt: null, ...inScope(req) }, select: { id: true, name: true, kind: true, lastSeenAt: true, problem: true, beds: { where: { toAt: null }, select: { bedId: true } } }, orderBy: { name: "asc" } })).map(({ beds, ...d }) => ({ ...d, bedId: beds[0]?.bedId ?? null })),
  })));
  app.delete("/icu/devices/:id", manage, async (req) => {
    const { id } = idParam.parse(req.params), now = new Date(), { sub } = staff(req);
    return withTenant(db, staff(req).tid, async (tx) => { await mine(tx, req, id); await tx.icuDeviceBed.updateMany({ where: { deviceId: id, toAt: null }, data: { toAt: now } }); await tx.icuDevice.updateMany({ where: { id }, data: { endedAt: now, endedBy: sub } }); await audit(tx, req, "icu.device_end", id); return { ended: true }; });
  });

  // ── what the gateway sends to ──
  await app.register(async (own) => {
    for (const type of ["application/hl7-v2", "application/hl7-v2+er7", "x-application/hl7-v2+er7"]) own.addContentTypeParser(type, { parseAs: "string", bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));
    const json = z.object({ messageId: z.string().max(100).optional(), bed: z.string().max(40).optional(), patientNo: z.string().max(40).optional(), readings: z.array(z.object({ code: z.string().min(1).max(80), value: z.union([z.number(), z.string().max(40)]), unit: z.string().max(20).default(""), at: z.string().datetime({ offset: true }) })).min(1).max(500) });
    own.post("/webhooks/icu-readings", { bodyLimit: 256 * 1024, config: { care: "open" } }, async (req, reply: FastifyReply) => {
      reply.header("cache-control", "no-store");
      const key = /^Device ([0-9a-f-]{36})\.([\w-]{20,100})$/i.exec(req.headers.authorization ?? ""), tenantId = z.string().uuid().safeParse(key?.[1]).data?.toLowerCase();
      const tenant = tenantId ? await db.tenant.findUnique({ where: { id: tenantId }, select: { status: true } }) : null;
      const d = tenantId && tenant && tenant.status !== "CLOSED" ? await withTenant(db, tenantId, (tx) => tx.icuDevice.findUnique({ where: { tenantId_keyHash: { tenantId, keyHash: hashToken(key![2]!) } } })) : null;
      if (!d || d.endedAt) { await limit(db, throttleKey("icu-key", req.ip), WRONG_KEYS); throw httpError(401, "This key is not known or has ended"); }
      await limit(db, throttleKey("icu-device", d.id), PER_DEVICE, "Too many messages");
      const maint = (await platformFlags(db)).get("maintenance_mode");
      if (maint?.enabled) throw httpError(503, "Maintenance. Send this again later.", { code: "MAINTENANCE" });
      if (!(await moduleOn(db, d.tenantId, "icu"))) throw httpError(403, "The intensive care module is not switched on for this hospital", { code: "DISABLED" });
      const hl7 = typeof req.body === "string";
      let oru: Oru | null = null, m: Incoming;
      const say = (status: number, code: "AA" | "AE" | "AR", words: string) => reply.code(status).header("content-type", "application/hl7-v2; charset=utf-8").send(ackFor(oru, code, words));
      const note = (problem: string | null) => withTenant(db, d.tenantId, (tx) => tx.icuDevice.updateMany({ where: { id: d.id }, data: { lastSeenAt: new Date(), ...(problem === null ? {} : { problem: problem.slice(0, 300), problemAt: new Date() }) } }));
      if (hl7) {
        try { oru = parseOru(req.body as string); } catch (e) { if (!(e instanceof Hl7Error)) throw e; await note(e.message); return say(400, "AR", e.message); }
        m = { messageId: oru.controlId, bed: oru.bed, patientIds: oru.patientIds, readings: oru.observations };
      } else { const j = json.parse(req.body); m = { messageId: j.messageId, bed: j.bed, patientIds: j.patientNo ? [j.patientNo] : [], readings: j.readings.map((r) => ({ ...r, at: new Date(r.at) })) }; }
      try {
        const done = await withTenant(db, d.tenantId, (tx) => receive(tx, d, m));
        const left = done.leftOut.length ? `${done.leftOut.length} left out: ${done.leftOut.slice(0, 3).map((x) => `${x.code} (${x.why})`).join(", ")}` : "";
        await note(done.kept + done.already === 0 && left ? left : null);
        return hl7 ? say(200, done.kept + done.already === 0 && left ? "AE" : "AA", left || `${done.kept} kept`) : reply.send(done);
      } catch (e) {
        const x = e as { statusCode?: number; message: string; extra?: { code?: string } };
        if (x.statusCode !== 409) throw e;
        await note(x.message);
        if (x.extra?.code !== "NO_BED") await withTenant(db, d.tenantId, (tx) => tx.auditLog.create({ data: { tenantId: d.tenantId, action: "icu.device_refused", entity: "icu_device", entityId: d.id, meta: { code: x.extra?.code } } }));
        return hl7 ? say(409, "AR", x.message) : Promise.reject(e);
      }
    });
  });
}
