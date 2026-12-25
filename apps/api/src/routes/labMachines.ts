import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { pageOf, pageParams } from "../paging";
import { newRefreshToken } from "@hms/auth";
import { AstmError, ordersFor } from "@hms/device-messages/astm";
import { ackFor, Hl7Error } from "@hms/device-messages/hl7";
import { labFromAstm, labFromHl7, LABEL_FIELDS, type LabelField, type LabMessage } from "@hms/device-messages/lab";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { inScope } from "../authz";
import { deviceAtDoor, HL7_TYPES, takesText } from "../deviceDoor";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { placeAgain, takeMessage, wanted, WHY, type Why } from "../labMachines";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() }), reasonInput = z.object({ reason: z.string().trim().min(3, "Say why").max(300) });
const input = z.object({ name: z.string().trim().min(2).max(60), model: z.string().trim().max(80).optional().nullable(), protocol: z.enum(["HL7", "ASTM"]), labelField: z.enum(LABEL_FIELDS).default("OBR-3") });
const codeInput = z.object({
  code: z.string().trim().min(1).max(80), testId: z.string().uuid().nullable(), ignored: z.boolean().default(false),
  /** The machine's own unit, and what its number is multiplied by to be in the unit of the test. */
  unit: z.string().trim().max(40).nullable().default(null), factor: z.number().positive().max(1e7).refine((v) => Number(v.toFixed(8)) === v, "Use at most 8 decimal places").nullable().default(null),
}).refine((c) => !(c.ignored && c.testId), "A code is either a test or not used").refine((c) => c.factor === null || (!!c.unit && !!c.testId), "A factor needs the unit of the machine and a test");
const BODY = 1024 * 1024;

/**
 * Analysers of the laboratory. Their results come through the small gateway in apps/lab-gateway, which speaks HL7 (MLLP) or ASTM E1381 to the machine and this to us:
 *
 *   POST /webhooks/lab-results
 *   Authorization: Device <key>
 *   Content-Type: application/hl7-v2 (ORU^R01 or OUL^R22) or text/x-astm (one ASTM E1394 message, H to L)
 *
 * HL7 is answered with an ACK, ASTM with what was kept. An ASTM question about a sample (Q) is answered with the tests that are wanted for it. A question in HL7 (QBP) is
 * not: it is refused like any other kind of message. What arrives is never a result by itself: a technician accepts it, and the second person releases it as always.
 * Tested with a stand-in analyser only.
 */
export default async function labMachineRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const both = [featureGate(db, "lab_machines"), featureGate(db, "lab")];
  const manage = { preHandler: [...both, staffGuard("lab:machines")], config: { care: "normal" as const } }, see = { preHandler: [...both, staffGuard("lab:read"), staffGuard("lab:machines", "lab:write", "lab:verify")] }, work = { preHandler: [...both, staffGuard("lab:write")], config: { care: "always" as const } };
  const select = { id: true, name: true, model: true, protocol: true, labelField: true, lastSeenAt: true, problem: true, problemAt: true, createdAt: true, branch: { select: { name: true } } } as const;
  const mine = async (tx: TenantTx, req: FastifyRequest, id: string) => { const m = await tx.labMachine.findFirst({ where: { id, endedAt: null, ...inScope(req) }, select }); if (!m) throw httpError(404, "Analyser not found"); return m; };
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, id: string, meta?: object, entity = "lab_machine") => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId: id, meta: meta as never } });

  app.get("/lab/machines", see, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const machines = await tx.labMachine.findMany({ where: { endedAt: null, ...inScope(req) }, select, orderBy: { name: "asc" } });
    const unknown = await tx.labMachineCode.groupBy({ by: ["machineId"], where: { machineId: { in: machines.map((m) => m.id) }, testId: null, ignored: false }, _count: true });
    return { machines: machines.map((m) => ({ ...m, unknownCodes: unknown.find((u) => u.machineId === m.id)?._count ?? 0 })), exceptions: await tx.labMachineResult.count({ where: { status: "EXCEPTION", ...inScope(req) } }), address: "/webhooks/lab-results" };
  }));
  app.post("/lab/machines", manage, async (req, reply) => {
    const i = input.parse(req.body), { tid: tenantId, sub } = staff(req), key = newRefreshToken();
    return reply.code(201).header("cache-control", "no-store").send(await withTenant(db, tenantId, async (tx) => {
      const machine = await tx.labMachine.create({ data: { tenantId, branchId: req.access!.branchId, createdBy: sub, keyHash: key.hash, ...i }, select });
      await audit(tx, req, "lab.machine_add", machine.id, { name: machine.name });
      // Shown once: only a hash is kept.
      return { machine, key: `${tenantId}.${key.token}` };
    }));
  });
  app.patch("/lab/machines/:id", manage, async (req) => {
    const { id } = idParam.parse(req.params), i = input.partial().parse(req.body), sent = Object.keys(req.body as object);
    return withTenant(db, staff(req).tid, async (tx) => { await mine(tx, req, id); await tx.labMachine.updateMany({ where: { id }, data: Object.fromEntries(Object.entries(i).filter(([k]) => sent.includes(k))) }); await audit(tx, req, "lab.machine_change", id, { changed: sent }); return mine(tx, req, id); });
  });
  app.post("/lab/machines/:id/key", manage, async (req, reply) => {
    const { id } = idParam.parse(req.params), key = newRefreshToken();
    await withTenant(db, staff(req).tid, async (tx) => { await mine(tx, req, id); await tx.labMachine.updateMany({ where: { id }, data: { keyHash: key.hash } }); await audit(tx, req, "lab.machine_key", id); });
    return reply.header("cache-control", "no-store").send({ key: `${staff(req).tid}.${key.token}` });
  });
  app.delete("/lab/machines/:id", manage, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => { await mine(tx, req, id); await tx.labMachine.updateMany({ where: { id }, data: { endedAt: new Date(), endedBy: staff(req).sub } }); await audit(tx, req, "lab.machine_end", id); return { ended: true }; });
  });

  // ── which code is which test ──
  app.get("/lab/machines/:id/codes", see, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => { await mine(tx, req, id); return (await tx.labMachineCode.findMany({ where: { machineId: id }, include: { test: { select: { name: true, unit: true } } }, orderBy: { code: "asc" } })).map(({ tenantId: _t, factor, ...c }) => ({ ...c, factor: factor === null ? null : Number(factor) })); });
  });
  app.put("/lab/machines/:id/codes", manage, async (req) => {
    const { id } = idParam.parse(req.params), i = codeInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      await mine(tx, req, id);
      await tx.$queryRaw`SELECT id FROM hms.lab_machines WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      if (i.testId && !(await tx.labTest.count({ where: { id: i.testId, active: true } }))) throw httpError(404, "Test not found");
      const { code, ...what } = i, set = { ...what, setBy: sub, setAt: new Date() }, key = { tenantId_machineId_code: { tenantId, machineId: id, code } }, before = await tx.labMachineCode.findUnique({ where: key });
      await tx.labMachineCode.upsert({ where: key, update: set, create: { tenantId, machineId: id, code, ...set } });
      await audit(tx, req, "lab.machine_code", id, { code, from: before && { testId: before.testId, unit: before.unit, factor: before.factor && Number(before.factor), ignored: before.ignored }, to: what });
      // Values that wait were placed by what the code meant until now, so they are placed anew. What somebody has accepted already is theirs.
      await tx.labMachineResult.updateMany({ where: { machineId: id, code, status: "WAITING" }, data: { status: "EXCEPTION", why: "CODE", itemId: null, resultValue: null, resultText: null } });
      const open = { machineId: id, code, status: "EXCEPTION" };
      if (i.ignored) await tx.labMachineResult.updateMany({ where: open, data: { status: "DISMISSED", reason: "The code is not used here", decidedBy: sub, decidedAt: new Date() } });
      return { placed: i.testId ? await placeAgain(tx, await tx.labMachine.findUniqueOrThrow({ where: { id } }), await tx.labMachineResult.findMany({ where: open, orderBy: [{ observedAt: "asc" }, { id: "asc" }], take: 500 })) : 0 };
    });
  });

  // ── what belongs nowhere yet ──
  app.get("/lab/machine-results", see, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const { view, ...p } = z.object({ view: z.enum(["open", "done"]).default("open"), ...pageParams }).parse(req.query);
    const where = { status: view === "open" ? "EXCEPTION" : { in: ["DISMISSED", "REPEAT"] }, ...inScope(req) };
    const rows = await tx.labMachineResult.findMany({ where, include: { machine: { select: { name: true, endedAt: true } }, order: { select: { orderNo: true } } }, orderBy: [{ receivedAt: "desc" }, { id: "desc" }], ...(p.page ? pageOf(p) : { skip: 0, take: 200 }) });
    const names = await tx.labMachineCode.findMany({ where: { machineId: { in: [...new Set(rows.map((r) => r.machineId))] } }, select: { machineId: true, code: true, seenName: true } });
    const results = rows.map(({ tenantId: _t, fingerprint: _f, machine, order, ...r }) => ({ ...r, machine: machine.name, machineEnded: !!machine.endedAt, orderNo: order?.orderNo ?? null, codeName: names.find((n) => n.machineId === r.machineId && n.code === r.code)?.seenName ?? null, words: r.why ? WHY[r.why as Why] : null }));
    return p.page ? { rows: results, total: await tx.labMachineResult.count({ where }) } : { more: rows.length === 200, results };
  }));
  const one = async (tx: TenantTx, req: FastifyRequest, status: string) => {
    const { id } = idParam.parse(req.params), r = await tx.labMachineResult.findFirst({ where: { id, ...inScope(req) } });
    if (!r) throw httpError(404, "Value not found");
    if (r.status !== status) throw httpError(409, "Somebody has dealt with this value already");
    return r;
  };
  app.post("/lab/machine-results/:id/retry", work, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const r = await one(tx, req, "EXCEPTION"), placed = await placeAgain(tx, await tx.labMachine.findUniqueOrThrow({ where: { id: r.machineId } }), [r]), now = await tx.labMachineResult.findUniqueOrThrow({ where: { id: r.id } });
    return { placed: placed > 0, orderId: now.status === "WAITING" ? now.orderId : null, words: now.why ? WHY[now.why as Why] : null };
  }));
  const settle = (from: string, to: "DISMISSED" | "REPEAT", action: string) => async (req: FastifyRequest) => {
    const { reason } = reasonInput.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const r = await one(tx, req, from), done = await tx.labMachineResult.updateMany({ where: { id: r.id, status: from }, data: { status: to, reason, decidedBy: staff(req).sub, decidedAt: new Date() } });
      if (!done.count) throw httpError(409, "Somebody has dealt with this value already");
      await audit(tx, req, action, r.id, { orderId: r.orderId, code: r.code, reason }, "lab_machine_result");
      return { ok: true };
    });
  };
  app.post("/lab/machine-results/:id/dismiss", work, settle("EXCEPTION", "DISMISSED", "lab.machine_dismiss"));
  /** Not accepted: the technician runs the sample again, and the machine sends a new value. */
  app.post("/lab/machine-results/:id/repeat", work, settle("WAITING", "REPEAT", "lab.machine_repeat"));

  // ── what the gateway sends to ──
  await app.register(async (own) => {
    takesText(own, BODY, [...HL7_TYPES, "text/x-astm"]);
    own.post("/webhooks/lab-results", { bodyLimit: BODY, config: { care: "open" } }, async (req, reply) => {
      reply.header("cache-control", "no-store");
      const m = await deviceAtDoor(db, req, { kind: "lab", feature: "lab_machines", perMinute: 600, off: "The connection of analysers is not switched on for this hospital", find: (tx, tenantId, keyHash) => tx.labMachine.findUnique({ where: { tenantId_keyHash: { tenantId, keyHash } } }) });
      const text = req.body, hl7 = m.protocol === "HL7", type = String(req.headers["content-type"] ?? "");
      const seen = (problem: string | null) => withTenant(db, m.tenantId, (tx) => tx.labMachine.updateMany({ where: { id: m.id }, data: { lastSeenAt: new Date(), problem: problem?.slice(0, 300) ?? null, problemAt: problem ? new Date() : null } }));
      if (typeof text !== "string" || hl7 !== /hl7/i.test(type)) { const why = `This analyser is set up for ${hl7 ? "HL7" : "ASTM"}, and something else arrived`; await seen(why); throw httpError(415, why); }
      const ack = (status: number, code: "AA" | "AE" | "AR", words: string, x: ReturnType<typeof labFromHl7> | null) => reply.code(status).header("content-type", "application/hl7-v2; charset=utf-8").send(ackFor(x?.oru ?? null, code, words, new Date(), x?.event));
      let message: LabMessage, x: ReturnType<typeof labFromHl7> | null = null;
      try { message = hl7 ? (x = labFromHl7(text, m.labelField as LabelField)) : labFromAstm(text); } catch (e) {
        if (!(e instanceof Hl7Error || e instanceof AstmError)) throw e;
        await seen(e.message);
        if (hl7) return ack(400, "AR", e.message, null);
        throw httpError(400, e.message);
      }
      const done = await withTenant(db, m.tenantId, (tx) => takeMessage(tx, m, message, text));
      await seen(null);
      if (message.questions.length) return reply.header("content-type", "text/x-astm; charset=utf-8").send(ordersFor(await withTenant(db, m.tenantId, async (tx) => { const out = []; for (const label of message.questions.slice(0, 50)) out.push({ label, codes: await wanted(tx, m, label) }); return out; })));
      return hl7 ? ack(200, "AA", `${done.kept} kept`, x) : reply.send(done);
    });
  });
}
