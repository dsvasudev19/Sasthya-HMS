import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { allergyTerms, describeAllergy, readSelector, REFERENCE_VERSION } from "@hms/clinical-safety";
import { allergiesInput, interactionRuleInput, interactionRulePatch, posSafetyCheckInput, safetyCheckInput } from "@hms/contracts";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { allergyView, prescriberReasons, runCheck, setAllergies, view } from "../safety";
import { httpError } from "../util";
import { pageOf, pageParams, searchParam } from "../paging";

const idParam = z.object({ id: z.string().uuid() });

/** Allergies, live checks while prescribing or selling, and the hospital's own interaction rules. */
export default async function safetyRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  // ── allergies ──
  app.get("/safety/terms", { preHandler: staffGuard("patients:read") }, async () => ({ reference: REFERENCE_VERSION, terms: allergyTerms() }));

  app.get("/patients/:id/allergies", { preHandler: staffGuard("patients:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const v = await withTenant(db, staff(req).tid, (tx) => allergyView(tx, id));
    return { ...v, allergies: v.allergies.map((a) => ({ ...a, note: describeAllergy(a.text).note })) };
  });

  // Whoever takes the vitals asks about allergies, so the same permission records both.
  app.put("/patients/:id/allergies", { config: { care: "always" }, preHandler: staffGuard("vitals:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = allergiesInput.parse(req.body);
    const tenantId = staff(req).tid;
    const v = await withTenant(db, tenantId, async (tx) => {
      await setAllergies(tx, { tenantId, patientId: id, by: staff(req).sub, status: input.status, entries: input.allergies, basedOn: input.basedOn });
      return allergyView(tx, id);
    });
    return { ...v, allergies: v.allergies.map((a) => ({ ...a, note: describeAllergy(a.text).note })) };
  });

  // ── live feedback; the same check runs again, and decides, when the visit is completed or the sale is made ──
  app.post("/appointments/:id/safety-check", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { items } = safetyCheckInput.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const a = await tx.appointment.findFirst({ where: { id, branchId: { in: req.access!.branchIds } }, select: { patientId: true, consultation: { select: { id: true } } } });
      if (!a) throw httpError(404, "Appointment not found");
      const meds = await tx.medicine.findMany({ where: { id: { in: items.map((i) => i.medicineId).filter(Boolean) as string[] } } });
      return view(await runCheck(tx, { stage: "PRESCRIBE", patientId: a.patientId, consultationId: a.consultation?.id, lines: items.map((i) => ({ name: i.name, medicine: meds.find((m) => m.id === i.medicineId) ?? null })) }));
    });
  });

  app.post("/pos/safety-check", { config: { care: "always" }, preHandler: [featureGate(db, "pharmacy"), staffGuard("pharmacy:pos")] }, async (req) => {
    const input = posSafetyCheckInput.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      if (input.consultationId && !(await tx.consultation.findFirst({ where: { id: input.consultationId, patientId: input.patientId ?? undefined, completedAt: { not: null } } }))) throw httpError(404, "Prescription not found for this patient");
      const meds = await tx.medicine.findMany({ where: { id: { in: input.items.map((i) => i.medicineId) } } });
      const r = await runCheck(tx, { stage: "DISPENSE", patientId: input.patientId ?? null, consultationId: input.consultationId, lines: meds.map((m) => ({ name: [m.name, m.strength].filter(Boolean).join(" "), medicine: m })) });
      return { ...view(r), prescriber: input.consultationId ? await prescriberReasons(tx, input.consultationId) : [] };
    });
  });

  // ── interaction rules ──
  const withNames = async (tx: TenantTx, rows: Awaited<ReturnType<TenantTx["interactionRule"]["findMany"]>>) => {
    const names = new Map((await tx.identity.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.enteredBy, r.reviewedBy]).filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
    return rows.map((r) => ({ ...r, enteredByName: names.get(r.enteredBy) ?? null, reviewedByName: r.reviewedBy ? names.get(r.reviewedBy) ?? null : null }));
  };
  const sides = (a: string, b: string) => {
    const read = (raw: string) => readSelector(raw.replace(/^(atc|ingredient):/, "")) ?? (() => { throw httpError(400, `"${raw}" is not an ingredient or ATC group this system knows, so the rule could never warn anyone. Use a generic name such as warfarin, or an ATC group such as M01A.`); })();
    const x = read(a), y = read(b);
    if (x.value === y.value && x.value.startsWith("ingredient:")) throw httpError(400, "Choose two different medicines. The same ingredient twice is always flagged.");
    return { a: x.value, b: y.value, aLabel: x.label, bLabel: y.label };
  };

  app.get("/safety/rules", { preHandler: staffGuard("clinical:read") }, async (req) => {
    const f = z.object({ ...pageParams, q: searchParam }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const orderBy = [{ active: "desc" as const }, { createdAt: "desc" as const }, { id: "desc" as const }];
      if (!f.page) return withNames(tx, await tx.interactionRule.findMany({ orderBy, take: 500 }));
      // Every word typed has to be somewhere in the rule.
      const where = { AND: (f.q ?? "").split(/\s+/).filter(Boolean).map((w) => ({ OR: (["aLabel", "bLabel", "advice", "source"] as const).map((k) => ({ [k]: { contains: w, mode: "insensitive" as const } })) })) };
      const rows = await withNames(tx, await tx.interactionRule.findMany({ where, orderBy, ...pageOf(f) }));
      return { rows, total: await tx.interactionRule.count({ where }), on: await tx.interactionRule.count({ where: { active: true } }), all: await tx.interactionRule.count() };
    });
  });

  app.post("/safety/rules", { config: { care: "always" }, preHandler: staffGuard("clinical:safety") }, async (req, reply) => {
    const input = interactionRuleInput.parse(req.body);
    const tenantId = staff(req).tid;
    const s = sides(input.a, input.b);
    const rule = await withTenant(db, tenantId, async (tx) => {
      const r = await tx.interactionRule.create({ data: { tenantId, ...s, severity: input.severity, advice: input.advice, source: input.source, enteredBy: staff(req).sub } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "safety_rule.create", entity: "interaction_rule", entityId: r.id, meta: { a: s.a, b: s.b, severity: input.severity, advice: input.advice, source: input.source } } });
      return (await withNames(tx, [r]))[0]!;
    });
    return reply.code(201).send(rule);
  });

  app.patch("/safety/rules/:id", { config: { care: "always" }, preHandler: staffGuard("clinical:safety") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = interactionRulePatch.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const old = await tx.interactionRule.findUnique({ where: { id } });
      if (!old) throw httpError(404, "Rule not found");
      const s = input.a !== undefined || input.b !== undefined ? sides(input.a ?? old.a, input.b ?? old.b) : {};
      const { active, severity, advice, source } = input;
      const content = { ...s, ...(severity ? { severity } : {}), ...(advice ? { advice } : {}), ...(source ? { source } : {}) };
      const before = Object.fromEntries(Object.keys(content).map((k) => [k, old[k as keyof typeof old]])) as object;
      // A review covers the words that were reviewed: changing them asks for a new one.
      const r = await tx.interactionRule.update({ where: { id }, data: { ...content, ...(active === undefined ? {} : { active }), ...(Object.keys(content).length ? { enteredBy: staff(req).sub, reviewedBy: null, reviewedAt: null } : {}) } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "safety_rule.update", entity: "interaction_rule", entityId: id, meta: { before, after: content, ...(active === undefined ? {} : { active }) } } });
      return (await withNames(tx, [r]))[0]!;
    });
  });

  app.post("/safety/rules/:id/review", { config: { care: "always" }, preHandler: staffGuard("clinical:safety") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const old = await tx.interactionRule.findUnique({ where: { id } });
      if (!old) throw httpError(404, "Rule not found");
      if (old.enteredBy === staff(req).sub) throw httpError(409, "Someone other than the person who wrote this rule has to review it");
      const r = await tx.interactionRule.update({ where: { id }, data: { reviewedBy: staff(req).sub, reviewedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "safety_rule.review", entity: "interaction_rule", entityId: id } });
      return (await withNames(tx, [r]))[0]!;
    });
  });
}
