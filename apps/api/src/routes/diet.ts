import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { istDate, ymdSchema } from "@hms/contracts";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { inScope } from "../authz";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { staffNames } from "../names";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 08:00");
export interface Meal { key: string; label: string; time: string }
const MEALS: Meal[] = [{ key: "BREAKFAST", label: "Breakfast", time: "08:00" }, { key: "LUNCH", label: "Lunch", time: "13:00" }, { key: "TEA", label: "Evening tea", time: "16:30" }, { key: "DINNER", label: "Dinner", time: "20:00" }];
/** Names a hospital kitchen uses, and nothing about what is in them: portions and nutrients are the dietitian's to write. */
const COMMON: [string, string][] = [["NORMAL", "Normal"], ["SOFT", "Soft"], ["SEMI_SOLID", "Semi-solid"], ["LIQUID", "Full liquid"], ["CLEAR_LIQUID", "Clear liquid"], ["DIABETIC", "Diabetic"], ["LOW_SALT", "Low salt"], ["RENAL", "Renal"], ["HIGH_PROTEIN", "High protein"], ["TUBE", "Tube feed"]];
const SETTING = "diet";
const mealsOf = async (tx: TenantTx, tenantId: string) => ((await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: SETTING } } }))?.value as { meals?: Meal[] } | undefined)?.meals ?? MEALS;
const orderInput = z.object({
  kind: z.enum(["DIET", "NBM"]), dietTypeId: z.string().uuid().optional(), restrictions: z.array(z.string().trim().min(2).max(60)).max(12).default([]), instructions: z.string().trim().max(500).optional(), startsAt: z.coerce.date().optional(), expectedEnd: z.coerce.date().optional(),
}).superRefine((v, ctx) => {
  if (v.kind === "DIET" && !v.dietTypeId) ctx.addIssue({ code: "custom", path: ["dietTypeId"], message: "Choose the diet" });
  if (v.kind === "NBM" && (v.instructions ?? "").length < 3) ctx.addIssue({ code: "custom", path: ["instructions"], message: "Say why nothing may be given by mouth" });
});
/** An order in force at a moment. A stop in the future is a change already planned. */
const inForce = (o: { startsAt: Date; stoppedAt: Date | null }, t: Date) => o.startsAt <= t && (!o.stoppedAt || o.stoppedAt > t);

/** Diet orders for inpatients and what the kitchen makes of them. Gated as the "diet" feature. */
export default async function dietRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "diet");
  const as = (...p: string[]) => ({ preHandler: [gate, staffGuard(...p)] });
  const run = <T>(req: FastifyRequest, fn: (tx: TenantTx) => Promise<T>) => withTenant(db, staff(req).tid, fn);
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId?: string, meta?: object) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });
  const stay = async (tx: TenantTx, req: FastifyRequest, id: string, open = false) => {
    const a = await tx.admission.findFirst({ where: { id, ...inScope(req) } });
    if (!a) throw httpError(404, "Admission not found");
    if (open && a.status !== "ADMITTED") throw httpError(409, "This patient has been discharged");
    return a;
  };

  // ── set-up ──
  app.get("/diet/setup", as("diet:read", "diet:serve"), async (req) => run(req, async (tx) => ({ types: await tx.dietType.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] }), meals: await mealsOf(tx, staff(req).tid) })));
  app.put("/diet/meals", { ...as("diet:write"), config: { care: "normal" } }, async (req) => {
    const { meals } = z.object({ meals: z.array(z.object({ key: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,19}$/), label: z.string().trim().min(2).max(40), time: hhmm })).min(1).max(8) }).refine((v) => new Set(v.meals.map((m) => m.key)).size === v.meals.length, "Each meal once").parse(req.body);
    const tenantId = staff(req).tid, value = { meals: [...meals].sort((a, b) => a.time.localeCompare(b.time)) };
    return run(req, async (tx) => { await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: SETTING } }, create: { tenantId, key: SETTING, value }, update: { value } }); await audit(tx, req, "diet.meals", "tenant_settings"); return value; });
  });
  app.post("/diet/types", { ...as("diet:write"), config: { care: "normal" } }, async (req, reply) => {
    const i = z.union([z.object({ common: z.literal(true) }), z.object({ name: z.string().trim().min(2).max(60), description: z.string().trim().max(300).optional() })]).parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await run(req, async (tx) => {
      if ("common" in i) await tx.dietType.createMany({ data: COMMON.map(([code, name]) => ({ tenantId, code, name, createdBy: sub })), skipDuplicates: true });
      else {
        if (await tx.dietType.findFirst({ where: { name: { equals: i.name, mode: "insensitive" } } })) throw httpError(409, "That diet is already on the list");
        const code = i.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").slice(0, 24), used = await tx.dietType.count({ where: { code: { startsWith: code } } });
        await tx.dietType.create({ data: { tenantId, code: used ? `${code}_${used + 1}` : code || "DIET", name: i.name, description: i.description, createdBy: sub } });
      }
      return tx.dietType.findMany({ orderBy: { name: "asc" } });
    }));
  });
  app.patch("/diet/types/:id", { ...as("diet:write"), config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ name: z.string().trim().min(2).max(60), description: z.string().trim().max(300), active: z.boolean() }).partial().parse(req.body);
    return run(req, async (tx) => { if (!(await tx.dietType.findUnique({ where: { id } }))) throw httpError(404, "Diet not found"); return tx.dietType.update({ where: { id }, data: i }); });
  });

  // ── one patient ──
  app.get("/diet/admissions/:id", as("diet:read"), async (req) => {
    const { id } = idParam.parse(req.params);
    const o = await run(req, async (tx) => {
      const a = await stay(tx, req, id);
      return {
        patient: await tx.patient.findUniqueOrThrow({ where: { id: a.patientId }, select: { id: true, fullName: true, patientNo: true, allergies: true, allergyStatus: true, chronicConditions: true } }), status: a.status,
        orders: await tx.dietOrder.findMany({ where: { admissionId: id }, include: { dietType: { select: { name: true } } }, orderBy: [{ startsAt: "desc" }, { createdAt: "desc" }] }),
        notes: await tx.dietNote.findMany({ where: { admissionId: id }, orderBy: { createdAt: "desc" } }), servings: await tx.dietServing.findMany({ where: { admissionId: id }, orderBy: [{ servedOn: "desc" }, { recordedAt: "desc" }], take: 40 }),
      };
    });
    const who = await staffNames(db, [...o.orders.flatMap((x) => [x.orderedBy, x.stoppedBy]), ...o.notes.map((n) => n.authorId), ...o.servings.map((s) => s.recordedBy)]), now = new Date();
    return { ...o, orders: o.orders.map(({ dietType, ...x }) => ({ ...x, diet: dietType?.name ?? null, orderedByName: who(x.orderedBy), stoppedByName: who(x.stoppedBy), state: inForce(x, now) ? "NOW" : x.startsAt > now ? "PLANNED" : "ENDED" })), notes: o.notes.map((n) => ({ ...n, authorName: who(n.authorId) })), servings: o.servings.map((s) => ({ ...s, servedOn: s.servedOn.toISOString().slice(0, 10), recordedByName: who(s.recordedBy) })) };
  });
  /** A new order takes over from the one before it at its start, so there is no moment with two and none without a clear answer. */
  app.post("/diet/admissions/:id/orders", { ...as("diet:write"), config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = orderInput.parse(req.body), now = new Date(), startsAt = i.startsAt && i.startsAt > now ? i.startsAt : now, { tid: tenantId, sub } = staff(req);
    if (startsAt.getTime() > now.getTime() + 7 * 86_400_000) throw httpError(400, "Plan a diet up to a week ahead");
    if (i.expectedEnd && i.expectedEnd <= startsAt) throw httpError(400, "It ends before it starts");
    return reply.code(201).send(await run(req, async (tx) => {
      const a = await stay(tx, req, id, true);
      await tx.$queryRaw`SELECT id FROM hms.admissions WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      if (i.dietTypeId && !(await tx.dietType.findFirst({ where: { id: i.dietTypeId, active: true } }))) throw httpError(404, "Diet not found");
      const open = await tx.dietOrder.findFirst({ where: { admissionId: id, stoppedAt: null } });
      // One that was planned for later than this one never starts.
      if (open) await tx.dietOrder.update({ where: { id: open.id }, data: { stoppedAt: open.startsAt > startsAt ? open.startsAt : startsAt, stoppedBy: sub, stopReason: open.startsAt > startsAt ? "Replaced before it started" : "Changed" } });
      const o = await tx.dietOrder.create({ data: { tenantId, branchId: a.branchId, admissionId: id, patientId: a.patientId, kind: i.kind, dietTypeId: i.kind === "DIET" ? i.dietTypeId : null, restrictions: i.kind === "DIET" ? i.restrictions : [], instructions: i.instructions || null, startsAt, expectedEnd: i.expectedEnd, orderedBy: sub } });
      await audit(tx, req, "diet.order", "diet_order", o.id, { kind: i.kind });
      return o;
    }));
  });
  app.post("/diet/orders/:id/stop", { ...as("diet:write"), config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: z.string().trim().min(3).max(200) }).parse(req.body);
    return run(req, async (tx) => {
      const o = await tx.dietOrder.findFirst({ where: { id, ...inScope(req) } }), now = new Date();
      if (!o) throw httpError(404, "Diet order not found");
      if (o.stoppedAt && o.stoppedAt <= now) throw httpError(409, "This order has already ended");
      await audit(tx, req, "diet.stop", "diet_order", id, { reason });
      return tx.dietOrder.update({ where: { id }, data: { stoppedAt: o.startsAt > now ? o.startsAt : now, stoppedBy: staff(req).sub, stopReason: reason } });
    });
  });
  app.post("/diet/admissions/:id/notes", { ...as("diet:write"), config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), { text } = z.object({ text: z.string().trim().min(3).max(2000) }).parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await run(req, async (tx) => { const a = await stay(tx, req, id); return tx.dietNote.create({ data: { tenantId, branchId: a.branchId, patientId: a.patientId, admissionId: id, text, authorId: sub } }); }));
  });

  // ── the round ──
  interface Tray { admissionId: string; patientId: string; orderId: string | null; ward: string; bed: string; patient: string; patientNo: string; kind: "DIET" | "NBM" | "NONE"; diet: string | null; restrictions: string[]; instructions: string | null; allergies: string[]; allergyStatus: string; expectedEnd: Date | null; serving: { status: string; note: string | null } | null }
  const trays = async (tx: TenantTx, req: FastifyRequest, date: string, meal: Meal): Promise<Tray[]> => {
    // At the time of the meal, or now if that has passed today: an order changed after breakfast changes lunch, not breakfast.
    const planned = new Date(`${date}T${meal.time}:00+05:30`), t = date === istDate() && planned < new Date() ? new Date() : planned;
    const [stays, servings] = [await tx.admission.findMany({ where: { ...inScope(req), status: "ADMITTED" }, include: { patient: { select: { id: true, fullName: true, patientNo: true, allergies: true, allergyStatus: true } }, bed: { include: { ward: { select: { name: true } } } }, dietOrders: { where: { startsAt: { lte: t }, OR: [{ stoppedAt: null }, { stoppedAt: { gt: t } }] }, include: { dietType: { select: { name: true } } }, orderBy: { startsAt: "desc" }, take: 1 } } }), await tx.dietServing.findMany({ where: { ...inScope(req), servedOn: new Date(date), meal: meal.key } })];
    return stays.map((a): Tray => { const o = a.dietOrders[0], s = servings.find((x) => x.admissionId === a.id); return { admissionId: a.id, patientId: a.patientId, orderId: o?.id ?? null, ward: a.bed?.ward.name ?? "No bed", bed: a.bed?.code ?? "", patient: a.patient.fullName, patientNo: a.patient.patientNo, kind: (o?.kind as "DIET" | "NBM" | undefined) ?? "NONE", diet: o?.dietType?.name ?? null, restrictions: o?.restrictions ?? [], instructions: o?.instructions ?? null, allergies: a.patient.allergies, allergyStatus: a.patient.allergyStatus, expectedEnd: o?.expectedEnd ?? null, serving: s ? { status: s.status, note: s.note } : null }; })
      .sort((a, b) => a.ward.localeCompare(b.ward) || a.bed.localeCompare(b.bed, "en", { numeric: true }));
  };
  const roundQuery = z.object({ date: ymdSchema.default(istDate()), meal: z.string().trim().max(20).optional() });
  const pick = (meals: Meal[], key?: string): Meal => { if (key) { const m = meals.find((x) => x.key === key); if (!m) throw httpError(404, "That meal is not on the list"); return m; } const now = new Date(Date.now() + 19_800_000).toISOString().slice(11, 16); return meals.find((m) => m.time >= now) ?? meals.at(-1)!; };
  app.get("/diet/round", as("diet:serve", "diet:read"), async (req) => {
    const q = roundQuery.extend({ ward: z.string().trim().max(80).optional() }).parse(req.query);
    return run(req, async (tx) => {
      const meals = await mealsOf(tx, staff(req).tid), meal = pick(meals, q.meal), list = await trays(tx, req, q.date, meal), counts = new Map<string, { diet: string; trays: number; wards: Record<string, number>; special: number }>();
      for (const t of list.filter((x) => x.kind === "DIET")) { const c = counts.get(t.diet!) ?? { diet: t.diet!, trays: 0, wards: {}, special: 0 }; c.trays++; c.wards[t.ward] = (c.wards[t.ward] ?? 0) + 1; if (t.restrictions.length || t.allergies.length || t.instructions) c.special++; counts.set(t.diet!, c); }
      return { date: q.date, meal, meals, wards: [...new Set(list.map((t) => t.ward))], trays: q.ward ? list.filter((t) => t.ward === q.ward) : list, kitchen: [...counts.values()].sort((a, b) => b.trays - a.trays), toCook: list.filter((t) => t.kind === "DIET").length, nbm: list.filter((t) => t.kind === "NBM").length, noOrder: list.filter((t) => t.kind === "NONE").length, done: list.filter((t) => t.serving).length };
    });
  });
  app.post("/diet/admissions/:id/servings", { ...as("diet:serve"), config: { care: "always" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ date: ymdSchema.default(istDate()), meal: z.string().trim().max(20), status: z.enum(["DELIVERED", "REFUSED", "HELD"]), note: z.string().trim().max(200).optional() }).refine((v) => v.status === "DELIVERED" || (v.note ?? "").length >= 3, { message: "Say why it was not eaten", path: ["note"] }).parse(req.body), { tid: tenantId, sub } = staff(req);
    if (i.date > istDate()) throw httpError(400, "This meal has not been served yet");
    if (Date.parse(istDate()) - Date.parse(i.date) > 2 * 86_400_000) throw httpError(409, "A meal can be recorded up to two days later");
    return reply.code(201).send(await run(req, async (tx) => {
      const a = await stay(tx, req, id, true), meal = pick(await mealsOf(tx, tenantId), i.meal), t = (await trays(tx, req, i.date, meal)).find((x) => x.admissionId === id);
      // Read again at this moment: an order for nothing by mouth may have come while the trolley was on its way.
      if (i.status === "DELIVERED" && t?.kind === "NBM") throw httpError(409, "Nothing by mouth is ordered for this patient. Do not give this tray", { code: "NBM" });
      if (!t?.orderId) throw httpError(409, "No diet is ordered for this patient. Ask the nurse first", { code: "NO_ORDER" });
      const data = { status: i.status, note: i.note || null, recordedBy: sub, recordedAt: new Date(), orderId: t.orderId, dietName: t.diet ?? "Nil by mouth" };
      return tx.dietServing.upsert({ where: { tenantId_admissionId_servedOn_meal: { tenantId, admissionId: id, servedOn: new Date(i.date), meal: meal.key } }, create: { tenantId, branchId: a.branchId, admissionId: id, patientId: a.patientId, servedOn: new Date(i.date), meal: meal.key, ...data }, update: data });
    }));
  });
  /** Who may have nothing by mouth right now: for the ward's bed board. */
  app.get("/diet/nbm", as("diet:read", "ipd:read"), async (req) => {
    const now = new Date();
    return run(req, async (tx) => (await tx.dietOrder.findMany({ where: { ...inScope(req), kind: "NBM", startsAt: { lte: now }, OR: [{ stoppedAt: null }, { stoppedAt: { gt: now } }], admission: { status: "ADMITTED" } }, select: { admissionId: true, expectedEnd: true, startsAt: true } })));
  });
}
