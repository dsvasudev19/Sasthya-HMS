import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { enqueue, messagingOn } from "@hms/notifications";
import { withTenant, type PrismaClient } from "@hms/db";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { listDoctors } from "../doctorList";
import { inUse } from "../patients";
import { httpError } from "../util";
import { pageOf, pageParams } from "../paging";

const publicUrl = () => (process.env["PUBLIC_WEB_URL"] ?? "http://localhost:5173").replace(/\/$/, "");

/** Asks patients how it went and tells the chairman. The patient's link needs no sign-in. Gated as the "feedback" feature. */
export default async function feedbackRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "feedback");

  app.post("/feedback/requests", { config: { care: "normal" }, preHandler: [gate, staffGuard("messages:write")] }, async (req, reply) => {
    const i = z.object({ patientId: z.string().uuid(), context: z.enum(["VISIT", "ADMISSION", "OTHER"]).default("VISIT"), doctorId: z.string().uuid().optional(), send: z.boolean().default(true) }).parse(req.body);
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    if (i.doctorId && !(await listDoctors(db, tenantId)).some((d) => d.id === i.doctorId)) throw httpError(404, "Doctor not found");
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      if (!(await tx.patient.findFirst({ where: { id: i.patientId, ...inUse } }))) throw httpError(404, "Patient not found");
      const token = randomBytes(12).toString("base64url");
      const f = await tx.feedback.create({ data: { tenantId, branchId: req.access!.branchId, patientId: i.patientId, token, context: i.context, doctorId: i.doctorId } });
      const url = `${publicUrl()}/f/${tenantId}/${token}`;
      const sent = i.send && (await messagingOn(tx, tenant)) ? await enqueue(tx, { tenantId, patientId: i.patientId, template: "FEEDBACK", dedupeKey: `feedback:${f.id}`, vars: () => ({ hospital: tenant.name, link: url }) }) : false;
      return { id: f.id, url, sent };
    }));
  });

  // What the patient sees. No sign-in; the long random token is the key, and it works once.
  app.get("/public/feedback/:tenantId/:token", async (req) => {
    const { tenantId, token } = z.object({ tenantId: z.string().uuid(), token: z.string().min(8).max(40) }).parse(req.params);
    const t = await db.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
    const f = t && (await withTenant(db, tenantId, (tx) => tx.feedback.findUnique({ where: { token } })));
    if (!t || !f) throw httpError(404, "This link is not valid");
    const doctor = f.doctorId ? (await db.identity.findUnique({ where: { id: f.doctorId }, select: { fullName: true } }))?.fullName ?? null : null;
    return { hospital: t.name, doctor, answered: !!f.answeredAt, context: f.context };
  });
  app.post("/public/feedback/:tenantId/:token", { config: { care: "open", rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const { tenantId, token } = z.object({ tenantId: z.string().uuid(), token: z.string().min(8).max(40) }).parse(req.params);
    const i = z.object({ score: z.number().int().min(0).max(10), comment: z.string().trim().max(1000).optional() }).parse(req.body);
    return withTenant(db, tenantId, async (tx) => {
      const r = await tx.feedback.updateMany({ where: { token, answeredAt: null }, data: { score: i.score, comment: i.comment || null, answeredAt: new Date() } });
      if (r.count === 0) throw httpError(409, "Thank you. This feedback was already given, or the link is not valid");
      return { thanks: true };
    });
  });

  app.get("/feedback", { config: { care: "commercial" }, preHandler: [gate, staffGuard("feedback:read")] }, async (req) => {
    const { days, ...p } = z.object({ days: z.coerce.number().int().min(7).max(365).default(90), ...pageParams }).parse(req.query);
    const since = new Date(Date.now() - days * 86_400_000), now = new Date();
    // Counted by the database: a year of answers is a few hundred lines of numbers, not every answer.
    const written = { createdAt: { gte: since }, score: { not: null }, comment: { not: null } };
    const { all, weekly, comments, total: commented } = await withTenant(db, staff(req).tid, async (tx) => ({
      all: await tx.$queryRaw<{ doctor_id: string | null; sent: number; n: number; sum: number; up: number; mid: number; down: number }[]>`
        SELECT doctor_id, count(*)::int AS sent, count(score)::int AS n, COALESCE(sum(score), 0)::int AS sum, count(*) FILTER (WHERE score >= 9)::int AS up, count(*) FILTER (WHERE score BETWEEN 7 AND 8)::int AS mid, count(*) FILTER (WHERE score <= 6)::int AS down
        FROM hms.feedback WHERE created_at >= ${since} GROUP BY doctor_id`,
      weekly: await tx.$queryRaw<{ ago: number; n: number; up: number; down: number }[]>`
        SELECT floor(extract(epoch FROM ${now}::timestamptz - answered_at) / 604800)::int AS ago, count(*)::int AS n, count(*) FILTER (WHERE score >= 9)::int AS up, count(*) FILTER (WHERE score <= 6)::int AS down
        FROM hms.feedback WHERE created_at >= ${since} AND score IS NOT NULL AND answered_at > ${new Date(now.getTime() - 84 * 86_400_000)} GROUP BY 1`,
      comments: await tx.feedback.findMany({ where: written, include: { patient: { select: { fullName: true } } }, orderBy: [{ score: "asc" }, { createdAt: "desc" }, { id: "desc" }], skip: p.page ? pageOf(p).skip : 0, take: p.page ? p.pageSize : 15 }),
      total: p.page ? await tx.feedback.count({ where: written }) : 0,
    }));
    const total = (k: "sent" | "n" | "sum" | "up" | "mid" | "down") => all.reduce((a, r) => a + r[k], 0), npsOf = (r: { n: number; up: number; down: number }) => (r.n ? Math.round(((r.up - r.down) / r.n) * 100) : null);
    const sent = total("sent"), n = total("n"), average = (r: { n: number; sum: number }) => (r.n ? Math.round((r.sum / r.n) * 10) / 10 : null);
    const who = new Map((await db.identity.findMany({ where: { id: { in: all.map((r) => r.doctor_id).filter((x): x is string => !!x) } }, select: { id: true, fullName: true } })).map((x) => [x.id, x.fullName]));
    const weeks = Array.from({ length: 12 }, (_, i) => { const w = weekly.find((r) => r.ago === 11 - i); return { weekEnding: new Date(now.getTime() - (11 - i) * 7 * 86_400_000 + 19_800_000).toISOString().slice(0, 10), responses: w?.n ?? 0, nps: w ? npsOf(w) : null }; });
    const shown = comments.map((r) => ({ id: r.id, score: r.score, comment: r.comment, patient: r.patient?.fullName ?? null, at: r.answeredAt, context: r.context }));
    return {
      days, sent, responses: n, responseRatePct: sent ? Math.round((n / sent) * 1000) / 10 : 0, nps: npsOf({ n, up: total("up"), down: total("down") }), average: average({ n, sum: total("sum") }), promoters: total("up"), passives: total("mid"), detractors: total("down"), weeks,
      byDoctor: all.filter((r) => r.doctor_id && r.n).map((r) => ({ doctorId: r.doctor_id, doctor: who.get(r.doctor_id!) ?? null, responses: r.n, nps: npsOf(r), average: average(r) })).sort((a, b) => (b.nps ?? -101) - (a.nps ?? -101)),
      ...(p.page ? { rows: shown, total: commented } : { comments: shown }),
    };
  });
}
