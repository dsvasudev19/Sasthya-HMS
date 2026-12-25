import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AMOUNT_UNITS, DOSE_UNITS, FIELD, LINES, mixProblem, VENTILATION, type LineKind, type VentKind } from "@hms/clinical-safety/icu";
import { SOFA_CREDIT, SYSTEMS, type System } from "@hms/clinical-safety/sofa";
import { ageOn } from "@hms/clinical-safety/news2";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { getWardSettings } from "@hms/db/ward";
import { inScope, may } from "../authz";
import { onceFromPhone } from "../deviceEntries";
import { featureGate } from "../gates";
import { staff, staffGuard, todayIst } from "../guards";
import { intensiveBeds, isIntensive, settleVentilator } from "../icu/beds";
import { correctValue, minute, timeFor, writeValues, type IcuStay } from "../icu/chart";
import { icuChartPdf } from "../icu/chartPdf";
import { balance, dayFrom, dayOf, flowsheet, icuTimes, lineView, runView, ventView } from "../icu/flow";
import { doseOf, infusionsOf } from "../icu/fluids";
import { latestValues, limitsInForce, patientLimits, settleLimits } from "../icu/limits";
import { sofaOf } from "../icu/score";
import { getIcuSettings, labFactor, limitList, saveIcuSettings, settingsInput, type IcuSettings } from "../icu/settings";
import { alertView, closedStay, holdStay } from "../observations";
import { noteView } from "../patients";
import { headOf } from "../tax";
import { httpError } from "../util";
import { noNewAllergy, readSecond } from "../wardMedicines";

const idParam = z.object({ id: z.string().uuid() }), when = z.coerce.date().optional();
const why = z.string().trim().min(3, "Say why").max(300), words = (min: number, max: number) => z.string().trim().min(min).max(max);
const kinds = <T extends string>(o: Record<T, unknown>) => z.enum(Object.keys(o) as [T, ...T[]]);
const OUT = ["URINE", "VOMIT", "DRAIN", "STOOL", "ASPIRATE", "OTHER"], IN = ["ORAL", "IV", "BLOOD", "TUBE_FEED", "OTHER"];
const SHIFT = z.enum(["MORNING", "EVENING", "NIGHT"]);
const conflict = (message: string) => (e: unknown): never => { throw (e as { code?: string }).code === "P2002" ? httpError(409, message) : e; };
/** The four medicines the SOFA score names, by the names they go by. */
const agentIn = (name: string) => (/nor[- ]?(adrenalin|epinephrin)/i.test(name) ? "NORADRENALINE" : /\b(adrenalin|epinephrin)/i.test(name) ? "ADRENALINE" : /dobutamin/i.test(name) ? "DOBUTAMINE" : /dopamin/i.test(name) ? "DOPAMINE" : null);

/** Intensive care: the board, the hourly chart, infusions, lines, ventilation, limits, checklists, goals and the SOFA score. Gated as the "icu" feature. */
export default async function icuRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "icu");
  const read = { preHandler: [gate, staffGuard("icu:read"), staffGuard("clinical:read")] };
  const nurse = { preHandler: [gate, staffGuard("icu:chart")], config: { care: "always" as const } };
  const pump = { preHandler: [gate, staffGuard("icu:chart"), staffGuard("ipd:medicines")], config: { care: "always" as const } };
  const doctor = { preHandler: [gate, staffGuard("icu:read"), staffGuard("clinical:write")], config: { care: "always" as const } };
  const manage = { preHandler: [gate, staffGuard("icu:manage")], config: { care: "normal" as const } };
  const names = async (ids: (string | null | undefined)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId?: string, meta?: object) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta: meta && JSON.parse(JSON.stringify(meta)) } });
  const include = { patient: { select: { id: true, fullName: true, patientNo: true, dateOfBirth: true, dobEstimated: true, gender: true, allergies: true, allergyStatus: true } }, bed: { select: { id: true, code: true, intensive: true, ward: { select: { name: true, kind: true } } } }, stays: { orderBy: { fromAt: "asc" as const } } };
  const stay = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const a = await tx.admission.findFirst({ where: { id, ...inScope(req) }, include });
    if (!a) throw httpError(404, "Admission not found");
    return a;
  };
  /** The stay, held, so that two people charting one patient take turns. */
  const held = async (tx: TenantTx, req: FastifyRequest, id: string) => { await stay(tx, req, id); await holdStay(tx, id); return stay(tx, req, id); };
  const open = (a: { status: string }) => { if (a.status !== "ADMITTED") throw closedStay(); };

  // ── what the hospital decides ──
  app.get("/icu/settings", { preHandler: [gate, staffGuard("icu:read", "icu:manage")] }, async (req) => withTenant(db, staff(req).tid, async (tx) => ({
    settings: await getIcuSettings(tx, staff(req).tid), bundles: await tx.icuBundle.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }], select: { id: true, name: true, items: true, onlyWith: true, active: true } }),
    beds: (await tx.bed.findMany({ where: { active: true, ward: { ...inScope(req), active: true } }, include: { ward: { select: { name: true, kind: true } } }, orderBy: [{ ward: { name: "asc" } }, { code: "asc" }] })).map((b) => ({ id: b.id, code: b.code, ward: b.ward.name, byWard: isIntensive({ intensive: false, ward: b.ward }), intensive: isIntensive(b), taken: b.status === "OCCUPIED" })),
    fees: await tx.feeItem.findMany({ where: { active: true, pricePaise: { gt: 0 } }, select: { id: true, name: true, pricePaise: true }, orderBy: { name: "asc" } }),
    // Only tests with a number in a unit that can be turned into the score's own.
    tests: (await tx.labTest.findMany({ where: { active: true, unit: { not: null } }, select: { id: true, name: true, unit: true }, orderBy: { name: "asc" } })).map((t) => ({ ...t, fits: (["platelets", "bilirubin", "creatinine"] as const).filter((k) => labFactor(k, t.unit) !== null) })),
    may: { manage: may(req, "icu:manage") },
  })));
  app.put("/icu/settings", manage, async (req) => {
    const s: IcuSettings = settingsInput.parse(req.body), { tid: tenantId } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      for (const [kind, id] of Object.entries(s.labTests)) { const t = id && (await tx.labTest.findFirst({ where: { id } })); if (id && !t) throw httpError(404, "That laboratory test is no longer on the list"); if (t && labFactor(kind as keyof IcuSettings["labTests"], t.unit) === null) throw httpError(400, `${t.name} is reported in ${t.unit ?? "no unit"}, which cannot be used for ${kind}`); }
      for (const f of Object.values(s.ventilatorFees)) if (f && !(await tx.feeItem.count({ where: { id: f.feeItemId, active: true } }))) throw httpError(404, "That item is no longer on the price list");
      const before = await getIcuSettings(tx, tenantId);
      await saveIcuSettings(tx, tenantId, s);
      await audit(tx, req, "icu.settings", "settings", undefined, { before, after: s });
      return s;
    });
  });
  app.put("/icu/beds/:id", manage, async (req) => {
    const { id } = idParam.parse(req.params), { intensive } = z.object({ intensive: z.boolean() }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const b = await tx.bed.findFirst({ where: { id, ward: { ...inScope(req) } }, include: { ward: true } });
      if (!b) throw httpError(404, "Bed not found");
      if (isIntensive({ intensive: false, ward: b.ward })) throw httpError(409, `Every bed of ${b.ward.name} is intensive care, because the ward is`);
      // The stay in it keeps what the bed was when the patient came, so a change here never rewrites a chart or a bill.
      if ((await tx.bed.updateMany({ where: { id, status: { not: "OCCUPIED" } }, data: { intensive } })).count !== 1) throw httpError(409, "A patient is in this bed. Change it when the bed is free.");
      await audit(tx, req, "icu.bed", "bed", id, { code: b.code, intensive });
      return { ok: true };
    });
  });
  const bundleInput = z.object({ name: words(2, 80), items: z.array(words(2, 200)).min(1, "Write at least one item").max(30).refine((i) => new Set(i).size === i.length, "The same item is there twice"), onlyWith: z.array(z.enum(["VENTILATED", ...(Object.keys(LINES) as LineKind[])])).max(14).default([]) });
  app.post("/icu/bundles", manage, async (req, reply) => {
    const i = bundleInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => { const b = await tx.icuBundle.create({ data: { tenantId, createdBy: sub, ...i } }).catch(conflict("There is a checklist with that name already")); await audit(tx, req, "icu.bundle", "icu_bundle", b.id, i); return b; }));
  });
  app.patch("/icu/bundles/:id", manage, async (req) => {
    const { id } = idParam.parse(req.params), i = bundleInput.partial().extend({ active: z.boolean().optional() }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      if (!(await tx.icuBundle.findFirst({ where: { id } }))) throw httpError(404, "Checklist not found");
      const data = Object.fromEntries(Object.entries(i).filter(([k]) => (req.body as Record<string, unknown>)[k] !== undefined));
      const b = await tx.icuBundle.update({ where: { id }, data }).catch(conflict("There is a checklist with that name already"));
      await audit(tx, req, "icu.bundle", "icu_bundle", id, data);
      return b;
    });
  });

  // ── all beds at a glance ──
  const SHOWN = ["pulse", "map", "spo2", "respRate", "temperatureC", "fio2", "peep", "gcsE", "gcsV", "gcsM", "lactate"];
  app.get("/icu/board", read, async (req) => {
    const { tid: tenantId } = staff(req), now = new Date();
    const out = await withTenant(db, tenantId, async (tx) => {
      const settings = await getIcuSettings(tx, tenantId), ward = await getWardSettings(tx, tenantId);
      const beds = await tx.bed.findMany({ where: { active: true, ward: { ...inScope(req), active: true }, ...intensiveBeds }, include: { ward: { select: { name: true, kind: true } } } });
      const stays = await tx.admission.findMany({ where: { ...inScope(req), status: "ADMITTED", stays: { some: { intensive: true } } }, include }), ids = stays.map((s) => s.id);
      const values = await latestValues(tx, ids, new Date(now.getTime() - 24 * 3_600_000)), runs = await infusionsOf(tx, ids);
      const vents = await tx.icuVentilation.findMany({ where: { admissionId: { in: ids }, endedAt: null, withdrawnBy: null } }), lines = await tx.icuLine.findMany({ where: { admissionId: { in: ids }, removedAt: null, withdrawnBy: null } });
      const alerts = await tx.deteriorationAlert.findMany({ where: { admissionId: { in: ids }, status: "OPEN" }, orderBy: [{ level: "desc" }, { since: "asc" }] });
      const goals = await tx.icuGoal.groupBy({ by: ["admissionId"], where: { admissionId: { in: ids }, outcome: null }, _count: true });
      const waiting = await tx.icuDeviceReading.groupBy({ by: ["admissionId"], where: { admissionId: { in: ids }, status: "WAITING", observedAt: { gte: new Date(now.getTime() - 24 * 3_600_000) } }, _count: true });
      const scores = await tx.icuScore.findMany({ where: { admissionId: { in: ids } }, orderBy: [{ toAt: "asc" }, { createdAt: "asc" }], select: { admissionId: true, total: true, atLeast: true, toAt: true } });
      const from = dayFrom(dayOf(now, ward.fluidDayStartsAt), ward.fluidDayStartsAt);
      const patients = [];
      for (const s of stays) {
        const v = values.get(s.id)!, mine = runs.filter((r) => r.i.admissionId === s.id), times = icuTimes(s.stays), here = !!s.stays.at(-1)?.intensive, vent = vents.find((x) => x.admissionId === s.id), limits = here ? await limitsInForce(tx, tenantId, s.id) : [];
        const running = mine.filter((r) => !r.ended), last = [...v.values()].reduce<Date | null>((m, x) => (!m || x.at > m ? x.at : m), null), b = await balance(tx, s.id, from, times[0]!.from, mine);
        patients.push({
          id: s.id, admissionNo: s.admissionNo, patient: s.patient, doctorId: s.doctorId, bedId: s.bedId, bed: s.bed ? `${s.bed.ward.name}, bed ${s.bed.code}` : null, here, icuDay: times.length ? Math.floor((now.getTime() - times.at(-1)!.from.getTime()) / 86_400_000) + 1 : null,
          values: Object.fromEntries(SHOWN.flatMap((k) => { const x = v.get(k), l = limits.find((y) => y.field === k); return x ? [[k, { value: x.value, choice: x.choice, at: x.at, ...(x.fromCuff ? { fromCuff: true } : {}), out: !!l && x.value !== null && ((l.low !== undefined && x.value < l.low) || (l.high !== undefined && x.value > l.high)) }]] : []; })),
          lastAt: last, late: here && now.getTime() - (last ?? times.at(-1)!.from).getTime() > (settings.everyMinutes + 15) * 60_000,
          vent: vent ? ventView(vent, now) : null, infusions: running.map((r) => { const x = runView(r, now); return { id: x.id, name: x.name, dose: x.dose, doseUnit: x.doseUnit, rateMlH: x.rateMlH, orderStopped: !!x.orderStopped }; }),
          lines: lines.filter((l) => l.admissionId === s.id).map((l) => { const x = lineView(l, now); return { kind: x.kind, label: x.label, day: x.day }; }).sort((x, y) => y.day - x.day),
          balanceMl: b.balanceMl, outMl: b.outMl, alerts: alerts.filter((x) => x.admissionId === s.id).map((x) => alertView(x, ward, now)), goalsOpen: goals.find((g) => g.admissionId === s.id)?._count ?? 0, waiting: waiting.find((w) => w.admissionId === s.id)?._count ?? 0,
          score: scores.filter((x) => x.admissionId === s.id).at(-1) ?? null,
        });
      }
      return { beds, patients };
    });
    const who = await names(out.patients.map((p) => p.doctorId)), byBed = new Map(out.patients.map((p) => [p.bedId, p.id]));
    const patients = out.patients.map((p) => ({ ...p, doctorName: who.get(p.doctorId) ?? null }));
    return {
      now, beds: out.beds.map((b) => ({ id: b.id, code: b.code, ward: b.ward.name, status: b.status, admissionId: byBed.get(b.id) ?? null })).sort((x, y) => x.ward.localeCompare(y.ward) || x.code.localeCompare(y.code, "en", { numeric: true })),
      patients: patients.filter((p) => p.here),
      // Moved out of intensive care, or to a bed that is none, with a pump or a ventilator still on the chart.
      stillRunning: patients.filter((p) => !p.here && (p.vent || p.infusions.length)),
      may: { manage: may(req, "icu:manage") },
    };
  });

  // ── one patient ──
  app.get("/icu/admissions/:id", read, async (req) => {
    const { id } = idParam.parse(req.params), { tid: tenantId } = staff(req), now = new Date();
    const v = await withTenant(db, tenantId, async (tx) => {
      const a = await stay(tx, req, id), end = a.dischargedAt ?? now;
      await noteView(tx, req, "icu.view", "admission", id);
      const ward = await getWardSettings(tx, tenantId), settings = await getIcuSettings(tx, tenantId), own = await patientLimits(tx, id);
      return {
        a, end, settings, own, limits: await limitsInForce(tx, tenantId, id), runs: await infusionsOf(tx, [id]),
        orders: await tx.medicineOrder.findMany({ where: { admissionId: id, kind: "INFUSION", stoppedAt: null }, select: { id: true, name: true, dose: true, route: true, instructions: true, secondCheck: true, stopAt: true, medicine: { select: { genericName: true } } }, orderBy: { createdAt: "asc" } }),
        lines: await tx.icuLine.findMany({ where: { admissionId: id }, orderBy: [{ removedAt: { sort: "desc", nulls: "first" } }, { insertedAt: "asc" }] }), vents: await tx.icuVentilation.findMany({ where: { admissionId: id }, orderBy: { startedAt: "desc" } }),
        alerts: (await tx.deteriorationAlert.findMany({ where: { admissionId: id, status: { in: ["OPEN", "ACKNOWLEDGED"] } }, orderBy: { raisedAt: "desc" }, take: 40 })).map((x) => ({ ...alertView(x, ward, now), status: x.status, by: x.acknowledgedBy, at: x.acknowledgedAt, action: x.actionTaken })),
        goals: await tx.icuGoal.findMany({ where: { admissionId: id }, orderBy: [{ day: "desc" }, { createdAt: "asc" }], take: 100 }), rounds: await tx.admissionNote.findMany({ where: { admissionId: id, kind: "ROUND", withdrawn: false, correctedBy: { is: null } }, orderBy: { createdAt: "desc" }, take: 20 }),
        bundles: await tx.icuBundle.findMany({ where: { active: true }, orderBy: { name: "asc" } }), checks: await tx.icuBundleCheck.findMany({ where: { admissionId: id, correctedBy: { is: null } }, orderBy: { createdAt: "desc" }, take: 60 }),
        scores: await tx.icuScore.findMany({ where: { admissionId: id }, orderBy: [{ toAt: "desc" }, { createdAt: "desc" }], take: 40 }), weight: (await latestValues(tx, [id], a.admittedAt)).get(id)!.get("weight")?.value ?? null,
        ventCharge: may(req, "billing:read") ? await tx.admissionCharge.findMany({ where: { admissionId: id, sourceType: { in: ["VENT_DAY", "VENT_HOUR"] } }, select: { description: true, quantity: true, unitPaise: true, status: true } }) : [],
      };
    });
    const { a, end } = v, who = await names([a.doctorId, v.own?.setBy, ...v.runs.flatMap((r) => [r.i.startedBy, r.i.secondBy]), ...v.lines.flatMap((l) => [l.recordedBy, l.removedBy, l.withdrawnBy]), ...v.vents.flatMap((x) => [x.startedBy, x.endedBy, x.withdrawnBy]), ...v.alerts.map((x) => x.by), ...v.goals.flatMap((g) => [g.setBy, g.closedBy]), ...v.rounds.map((r) => r.authorId), ...v.checks.map((c) => c.recordedBy), ...v.scores.map((s) => s.recordedBy)]);
    const by = (x: string | null | undefined) => (x ? who.get(x) ?? null : null), nowOpen = a.status === "ADMITTED";
    return {
      id: a.id, admissionNo: a.admissionNo, status: a.status, admittedAt: a.admittedAt, dischargedAt: a.dischargedAt, patient: a.patient, doctorId: a.doctorId, doctorName: by(a.doctorId), bed: a.bed ? { code: a.bed.code, ward: a.bed.ward.name } : null, here: nowOpen && !!a.stays.at(-1)?.intensive,
      times: icuTimes(a.stays), weightKg: v.weight, settings: { sedation: v.settings.sedation, againMinutes: v.settings.againMinutes },
      limits: { inForce: v.limits, own: v.own ? { limits: v.own.limits, by: by(v.own.setBy), at: v.own.createdAt, reason: v.own.reason } : null, hospital: v.settings.limits },
      alerts: v.alerts.map(({ by: b, ...x }) => ({ ...x, by: by(b) })),
      infusionOrders: v.orders.map(({ medicine, ...o }) => ({ ...o, agent: agentIn(`${o.name} ${medicine?.genericName ?? ""}`), running: v.runs.some((r) => r.i.orderId === o.id && !r.ended) })),
      infusions: v.runs.map((r) => ({ ...runView(r, end), startedBy: by(r.i.startedBy), secondBy: by(r.i.secondBy) })).reverse(),
      lines: v.lines.map((l) => ({ ...lineView(l, end), by: by(l.recordedBy), removedBy: by(l.removedBy), withdrawn: l.withdrawnBy ? { by: by(l.withdrawnBy), reason: l.withdrawnReason } : null })),
      ventilation: v.vents.map((x) => ({ ...ventView(x, end), by: by(x.startedBy), endedBy: by(x.endedBy), withdrawn: x.withdrawnBy ? { by: by(x.withdrawnBy), reason: x.withdrawnReason } : null })), ventCharge: v.ventCharge,
      goals: v.goals.map((g) => ({ id: g.id, day: g.day.toISOString().slice(0, 10), text: g.text, by: by(g.setBy), outcome: g.outcome, note: g.outcomeNote, closedBy: by(g.closedBy), closedAt: g.closedAt })), rounds: v.rounds.map((r) => ({ id: r.id, text: r.text, at: r.recordedAt ?? r.createdAt, by: by(r.authorId) })),
      bundles: v.bundles.map((b) => ({ id: b.id, name: b.name, items: b.items, applies: !b.onlyWith.length || b.onlyWith.some((k) => (k === "VENTILATED" ? v.vents.some((x) => !x.endedAt && !x.withdrawnBy) : v.lines.some((l) => l.kind === k && !l.removedAt && !l.withdrawnBy))), onlyWith: b.onlyWith })),
      checks: v.checks.map((c) => ({ id: c.id, bundleId: c.bundleId, name: c.bundleName, shift: c.shift, shiftDate: c.shiftDate.toISOString().slice(0, 10), answers: c.answers, by: by(c.recordedBy), at: c.createdAt, corrected: c.reason })),
      scores: v.scores.map((s) => ({ id: s.id, from: s.fromAt, to: s.toAt, total: s.total, atLeast: s.atLeast, by: by(s.recordedBy), at: s.createdAt, parts: (s.detail as { parts: unknown }).parts })),
      may: { chart: nowOpen && may(req, "icu:chart"), pump: nowOpen && may(req, "icu:chart") && may(req, "ipd:medicines"), decide: nowOpen && may(req, "clinical:write") },
    };
  });

  app.get("/icu/admissions/:id/flowsheet", read, async (req) => {
    const { id } = idParam.parse(req.params), { day } = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query);
    const { f, waiting } = await withTenant(db, staff(req).tid, async (tx) => {
      const a = await stay(tx, req, id);
      return { f: await flowsheet(tx, a, day), waiting: a.status === "ADMITTED" ? await tx.icuDeviceReading.findMany({ where: { admissionId: id, status: "WAITING", observedAt: { gte: new Date(Date.now() - 23.5 * 3_600_000) } }, include: { device: { select: { name: true } }, bed: { select: { code: true } } }, orderBy: { observedAt: "desc" }, take: 2000 }) : [] };
    });
    const who = await names([...f.cells.flatMap((c) => [c.by, c.corrected?.by]), ...f.fluids.flatMap((x) => [x.by, x.corrected?.by]), ...f.infusions.flatMap((i) => i.rates.flatMap((r) => [r.by, r.corrected?.by])), f.limitsBy?.by]);
    const by = <T extends { by: string; corrected?: { by: string } | null }>(x: T) => ({ ...x, by: who.get(x.by) ?? null, ...(x.corrected ? { corrected: { ...x.corrected, by: who.get(x.corrected.by) ?? null } } : {}) });
    return { ...f, cells: f.cells.map(by), fluids: f.fluids.map(by), infusions: f.infusions.map((i) => ({ ...i, rates: i.rates.map(by) })), limitsBy: f.limitsBy && by(f.limitsBy), waiting: waiting.map((w) => ({ id: w.id, field: w.field, value: Number(w.value), at: minute(w.observedAt), device: w.device.name, bed: w.bed.code })), may: { chart: may(req, "icu:chart") } };
  });
  app.get("/icu/admissions/:id/chart.pdf", read, async (req, reply: FastifyReply) => {
    const { id } = idParam.parse(req.params), { day } = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query);
    const { a, f, hospital } = await withTenant(db, staff(req).tid, async (tx) => { const a = await stay(tx, req, id); await noteView(tx, req, "icu.chart", "admission", id); return { a, f: await flowsheet(tx, a, day), hospital: await headOf(tx, staff(req).tid, a.branchId) }; });
    const who = await names([a.doctorId, ...f.cells.map((c) => c.by), ...f.fluids.map((x) => x.by), ...f.infusions.flatMap((i) => i.rates.map((r) => r.by))]);
    const bytes = await icuChartPdf({ hospital, admissionNo: a.admissionNo, bed: a.bed ? `${a.bed.ward.name}, bed ${a.bed.code}` : "", doctor: who.get(a.doctorId) ?? "", patient: a.patient, f, names: who });
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${a.admissionNo}-icu-${f.day}.pdf"`).header("cache-control", "private, no-store").send(bytes);
  });

  // ── writing the chart ──
  const fluid = z.object({ direction: z.enum(["IN", "OUT"]), kind: z.string(), ml: z.number().int().min(0).max(10_000, "That is more than ten litres. Check the number."), note: z.string().trim().max(200).optional() })
    .refine((f) => (f.direction === "IN" ? IN : OUT).includes(f.kind), { message: "Choose what it was", path: ["kind"] }).refine((f) => f.ml > 0 || f.direction === "OUT", { message: "Write how much was given", path: ["ml"] });
  app.post("/icu/admissions/:id/readings", nurse, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ at: when, values: z.record(z.string(), z.union([z.number(), z.string().max(20)])).default({}), fluids: z.array(fluid).max(20).default([]) }).refine((x) => Object.keys(x.values).length + x.fluids.length > 0, "Enter at least one reading").parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, (tx) => onceFromPhone(tx, req, "ICU_READINGS", { recordedAt: i.at }, async () => {
      const a: IcuStay = await held(tx, req, id), at = timeFor(a, i.at);
      if (Object.keys(i.values).length) await writeValues(tx, req, a, at, i.values);
      if (i.fluids.length) await tx.fluidEntry.createMany({ data: i.fluids.map((f) => ({ tenantId: a.tenantId, admissionId: id, direction: f.direction, kind: f.kind, ml: f.ml, measuredZero: f.ml === 0, at, note: f.note, recordedBy: staff(req).sub })) });
      await settleVentilator(tx, req, id);
      return { id: randomUUID() };
    }, async (rid) => ({ id: rid }))));
  });
  app.post("/icu/admissions/:id/readings/correct", nurse, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ source: z.enum(["ICU", "WARD"]), id: z.string().uuid(), field: z.string().refine((f) => FIELD.has(f), "This chart has no such reading"), value: z.union([z.number(), z.string().max(20)]).nullable(), reason: z.string().trim().min(3, "Say what was wrong").max(300) }).parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => { await correctValue(tx, req, await held(tx, req, id), i); return { ok: true }; }));
  });
  // What a device sent becomes part of the chart only here, under the name of the person who looked at it.
  app.post("/icu/admissions/:id/device-readings", nurse, async (req) => {
    const { id } = idParam.parse(req.params), i = z.discriminatedUnion("action", [z.object({ action: z.literal("ACCEPT"), ids: z.array(z.string().uuid()).min(1).max(60) }), z.object({ action: z.literal("REFUSE"), ids: z.array(z.string().uuid()).min(1).max(2000), reason: why })]).parse(req.body), { sub } = staff(req);
    return withTenant(db, staff(req).tid, async (tx) => {
      const a: IcuStay = await held(tx, req, id), rows = await tx.icuDeviceReading.findMany({ where: { id: { in: i.ids }, admissionId: id, status: "WAITING" }, orderBy: { observedAt: "asc" } });
      if (rows.length !== new Set(i.ids).size) throw httpError(409, "Somebody has already dealt with some of these readings. Look at the list again.", { code: "ALREADY_DECIDED" });
      const decided = { decidedBy: sub, decidedAt: new Date() };
      if (i.action === "REFUSE") { await tx.icuDeviceReading.updateMany({ where: { id: { in: i.ids }, status: "WAITING" }, data: { status: "REFUSED", reason: i.reason, ...decided } }); return { refused: rows.length }; }
      for (const t of new Set(rows.map((r) => minute(r.observedAt).getTime()))) {
        const mine = rows.filter((r) => minute(r.observedAt).getTime() === t);
        if (new Set(mine.map((r) => r.field)).size !== mine.length) throw httpError(409, "Two devices sent the same reading for the same time. Choose one.", { code: "TWO_DEVICES" });
        const made = await writeValues(tx, req, a, timeFor(a, mine[0]!.observedAt), Object.fromEntries(mine.map((r) => [r.field, Number(r.value)])));
        for (const r of mine) await tx.icuDeviceReading.update({ where: { id: r.id }, data: { status: "ACCEPTED", ...decided, ...(made.readings.has(r.field) ? { readingId: made.readings.get(r.field) } : { noteId: made.noteId }) } });
      }
      return { accepted: rows.length };
    });
  });

  // ── limits: the hospital's own hold until a doctor sets others for this patient ──
  app.post("/icu/admissions/:id/limits", doctor, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ limits: limitList, reason: why }).parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const a = await held(tx, req, id); open(a);
      const row = await tx.icuLimit.create({ data: { tenantId: a.tenantId, admissionId: id, limits: JSON.parse(JSON.stringify(i.limits)), reason: i.reason, setBy: staff(req).sub } });
      await audit(tx, req, "icu.limits", "admission", id, i);
      await settleLimits(tx, a);
      return row;
    }));
  });

  // ── infusions ──
  app.post("/icu/admissions/:id/infusions", pump, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ orderId: z.string().uuid(), amount: z.number().min(0.0001).max(1_000_000).optional(), amountUnit: z.enum(AMOUNT_UNITS).optional(), volumeMl: z.number().min(1).max(5000), doseUnit: kinds(DOSE_UNITS), weightKg: z.number().min(0.3).max(400).optional(), rateMlH: z.number().min(0.01).max(2000), at: when, second: z.string().max(400).optional() }).parse(req.body);
    const bad = mixProblem(i);
    if (bad) throw httpError(400, bad);
    const { sub } = staff(req);
    return reply.code(201).send(await withTenant(db, staff(req).tid, (tx) => onceFromPhone(tx, req, "ICU_INFUSION", { recordedAt: i.at }, async () => {
      const a: IcuStay = await held(tx, req, id), at = timeFor(a, i.at);
      const o = await tx.medicineOrder.findFirst({ where: { id: i.orderId, admissionId: id, kind: "INFUSION" }, include: { overrides: { select: { alertKey: true } }, medicine: true } });
      if (!o) throw httpError(404, "The order for this infusion was not found");
      if (o.stoppedAt) throw httpError(409, "The doctor has stopped this medicine. Do not start it.", { code: "ORDER_STOPPED" });
      if (o.stopAt && at >= o.stopAt) throw httpError(409, "This course is finished. Ask the doctor before giving more.", { code: "ORDER_ENDED" });
      let secondBy: string | null = null;
      if (o.secondCheck && !(secondBy = readSecond(a.tenantId, o.id, sub, i.second))) throw httpError(409, "A second person has to check this infusion before it is started", { code: "SECOND_CHECK" });
      await noNewAllergy(tx, a.patientId, o);
      const { orderId, rateMlH, amount, amountUnit, volumeMl, doseUnit, weightKg } = i;
      const inf = await tx.icuInfusion.create({ data: { tenantId: a.tenantId, admissionId: id, orderId, name: o.name, ...(doseUnit === "ML_H" && !amount ? {} : { amount, amountUnit }), volumeMl, doseUnit, weightKg, agent: agentIn(`${o.name} ${o.medicine?.genericName ?? ""}`), startedBy: sub, secondBy } });
      await tx.icuInfusionRate.create({ data: { tenantId: a.tenantId, infusionId: inf.id, at, rateMlH, dose: doseOf(inf, rateMlH)?.dose, recordedBy: sub } });
      await audit(tx, req, "icu.infusion_start", "admission", id, { infusionId: inf.id, name: o.name, rateMlH });
      return { id: inf.id };
    }, async (rid) => ({ id: rid }))));
  });
  const runOf = async (tx: TenantTx, req: FastifyRequest, infusionId: string) => {
    const x = await tx.icuInfusion.findFirst({ where: { id: infusionId, admission: { ...inScope(req) } }, select: { admissionId: true } });
    if (!x) throw httpError(404, "Infusion not found");
    const a: IcuStay = await held(tx, req, x.admissionId);
    return { a, run: (await infusionsOf(tx, [a.id])).find((r) => r.i.id === infusionId)! };
  };
  app.post("/icu/infusions/:id/rates", pump, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ rateMlH: z.number().min(0).max(2000), end: z.boolean().default(false), at: when, note: z.string().trim().max(200).optional() }).refine((x) => !x.end || x.rateMlH === 0, "An infusion that ends has the rate 0").parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, (tx) => onceFromPhone(tx, req, "ICU_RATE", { recordedAt: i.at }, async () => {
      const { a, run } = await runOf(tx, req, id), at = timeFor(a, i.at, { intensive: false });
      if (run.ended) throw httpError(409, "This infusion has ended. Start a new one.", { code: "ENDED" });
      if (at < run.rates[0]!.at) throw httpError(400, "The infusion had not started at that time");
      if (i.end && run.rates.some((r) => r.at > at)) throw httpError(400, "A later rate is on the chart already. The end must come after it.");
      if (i.rateMlH > 0 && run.i.order.stoppedAt && at >= run.i.order.stoppedAt) throw httpError(409, "The doctor has stopped this medicine. Record when the pump was stopped.", { code: "ORDER_STOPPED" });
      return tx.icuInfusionRate.create({ data: { tenantId: a.tenantId, infusionId: id, at, rateMlH: i.rateMlH, dose: i.end ? null : doseOf(run.i, i.rateMlH)?.dose, ended: i.end, note: i.note, recordedBy: staff(req).sub } });
    }, (rid) => tx.icuInfusionRate.findUniqueOrThrow({ where: { id: rid } }))));
  });
  app.post("/icu/infusion-rates/:id/correct", pump, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ rateMlH: z.number().min(0).max(2000), at: when, reason: z.string().trim().min(3, "Say what was wrong").max(300) }).parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const r = await tx.icuInfusionRate.findFirst({ where: { id, infusion: { admission: { ...inScope(req) } } } });
      if (!r) throw httpError(404, "Entry not found");
      const { a, run } = await runOf(tx, req, r.infusionId), at = i.at ? timeFor(a, i.at, { intensive: false }) : r.at;
      if (a.billStatus === "BILLED") throw httpError(409, "This stay is finished, so its chart can no longer be corrected");
      if (!run.rates.some((x) => x.id === id)) throw httpError(409, "Somebody has already corrected this. Look at the newest value.", { code: "ALREADY_CORRECTED" });
      if (r.ended && i.rateMlH > 0) throw httpError(400, "This entry is the end of the infusion. Correct its time, not its rate.");
      return tx.icuInfusionRate.create({ data: { tenantId: a.tenantId, infusionId: r.infusionId, at, rateMlH: i.rateMlH, dose: r.ended ? null : doseOf(run.i, i.rateMlH)?.dose, ended: r.ended, note: r.note, recordedBy: staff(req).sub, correctsId: id, reason: i.reason } }).catch(conflict("Somebody has just corrected this"));
    }));
  });

  // ── ventilation, lines and tubes ──
  app.post("/icu/admissions/:id/ventilation", nurse, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ kind: kinds(VENTILATION), at: when }).parse(req.body), { sub } = staff(req);
    return reply.code(201).send(await withTenant(db, staff(req).tid, (tx) => onceFromPhone(tx, req, "ICU_VENT", { recordedAt: i.at }, async () => {
      const a: IcuStay = await held(tx, req, id), at = timeFor(a, i.at);
      const now = await tx.icuVentilation.findFirst({ where: { admissionId: id, endedAt: null, withdrawnBy: null } });
      if (now?.kind === i.kind) throw httpError(409, "This is running already");
      if (await tx.icuVentilation.count({ where: { admissionId: id, withdrawnBy: null, endedAt: { gt: at } } }) || (now && now.startedAt >= at)) throw httpError(400, "Another kind of breathing support was recorded for that time");
      // A change from one to another: the first ends when the second begins.
      if (now) await tx.icuVentilation.update({ where: { id: now.id }, data: { endedAt: at, endedBy: sub, endNote: `Changed to: ${VENTILATION[i.kind as VentKind]}` } });
      const v = await tx.icuVentilation.create({ data: { tenantId: a.tenantId, admissionId: id, kind: i.kind, startedAt: at, startedBy: sub } });
      await settleVentilator(tx, req, id);
      return v;
    }, (rid) => tx.icuVentilation.findUniqueOrThrow({ where: { id: rid } }))));
  });
  const ventOf = async (tx: TenantTx, req: FastifyRequest, id: string) => { const v = await tx.icuVentilation.findFirst({ where: { id, admission: { ...inScope(req) } } }); if (!v) throw httpError(404, "Entry not found"); const a: IcuStay = await held(tx, req, v.admissionId); open(a); return { a, v: await tx.icuVentilation.findUniqueOrThrow({ where: { id } }) }; };
  app.post("/icu/ventilation/:id/end", nurse, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ at: when, note: words(3, 200) }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const { a, v } = await ventOf(tx, req, id), at = timeFor(a, i.at, { intensive: false });
      if (v.endedAt || v.withdrawnBy) throw httpError(409, "This was already ended");
      if (at < v.startedAt) throw httpError(400, "It had not started at that time");
      await tx.icuVentilation.update({ where: { id }, data: { endedAt: at, endedBy: staff(req).sub, endNote: i.note } });
      await settleVentilator(tx, req, a.id);
      return { ok: true };
    });
  });
  app.post("/icu/ventilation/:id/withdraw", nurse, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: why }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const { a, v } = await ventOf(tx, req, id);
      if (v.withdrawnBy) throw httpError(409, "This was already taken out");
      await tx.icuVentilation.update({ where: { id }, data: { withdrawnBy: staff(req).sub, withdrawnReason: reason } });
      await audit(tx, req, "icu.ventilation_withdraw", "admission", a.id, { id, reason });
      await settleVentilator(tx, req, a.id);
      return { ok: true };
    });
  });
  app.post("/icu/admissions/:id/lines", nurse, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ kind: kinds(LINES), site: words(2, 80), detail: z.string().trim().max(120).optional(), insertedAt: when, elsewhere: z.boolean().default(false) }).parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, (tx) => onceFromPhone(tx, req, "ICU_LINE", {}, async () => {
      const a = await held(tx, req, id), now = new Date(), at = i.insertedAt ?? now; open(a);
      if (at.getTime() > now.getTime() + 120_000) throw httpError(400, "The time on this entry is in the future");
      // One that came with the patient may be older than the stay; its days count from when it went in. One put in here cannot be.
      if (at < minute(a.admittedAt) && !i.elsewhere) throw httpError(400, "That is before the patient was admitted. Say that it was already there on arrival.", { code: "ELSEWHERE" });
      if (now.getTime() - at.getTime() > 366 * 86_400_000) throw httpError(400, "That is more than a year ago. Check the date.");
      return tx.icuLine.create({ data: { tenantId: a.tenantId, admissionId: id, kind: i.kind, site: i.site, detail: i.detail || null, insertedAt: at, elsewhere: i.elsewhere, recordedBy: staff(req).sub } });
    }, (rid) => tx.icuLine.findUniqueOrThrow({ where: { id: rid } }))));
  });
  const lineOf = async (tx: TenantTx, req: FastifyRequest, id: string) => { const l = await tx.icuLine.findFirst({ where: { id, admission: { ...inScope(req) } } }); if (!l) throw httpError(404, "Entry not found"); const a = await held(tx, req, l.admissionId); open(a); return tx.icuLine.findUniqueOrThrow({ where: { id } }); };
  app.post("/icu/lines/:id/remove", nurse, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ at: when, why: words(3, 200) }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const l = await lineOf(tx, req, id), at = i.at ?? new Date();
      if (l.removedAt || l.withdrawnBy) throw httpError(409, "This is already out");
      if (at < l.insertedAt || at.getTime() > Date.now() + 120_000) throw httpError(400, "It cannot have come out at that time");
      await tx.icuLine.update({ where: { id }, data: { removedAt: at, removedBy: staff(req).sub, removedWhy: i.why } });
      return { ok: true };
    });
  });
  app.post("/icu/lines/:id/withdraw", nurse, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: why }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      if ((await lineOf(tx, req, id)).withdrawnBy) throw httpError(409, "This was already taken out");
      await tx.icuLine.update({ where: { id }, data: { withdrawnBy: staff(req).sub, withdrawnReason: reason } });
      return { ok: true };
    });
  });

  // ── checklists, goals and the score ──
  app.post("/icu/admissions/:id/checks", nurse, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ bundleId: z.string().uuid(), shift: SHIFT, answers: z.array(z.object({ item: z.string().max(200), answer: z.enum(["DONE", "NOT_DONE", "NOT_NEEDED"]), note: z.string().trim().max(200).optional() }).refine((x) => x.answer !== "NOT_DONE" || (x.note?.length ?? 0) >= 3, { message: "Say why it was not done", path: ["note"] })).min(1).max(30), correctsId: z.string().uuid().optional(), reason: why.optional() }).refine((x) => !x.correctsId || !!x.reason, { message: "Say what was wrong", path: ["reason"] }).parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const a = await held(tx, req, id); open(a);
      const was = i.correctsId ? await tx.icuBundleCheck.findFirst({ where: { id: i.correctsId, admissionId: id, bundleId: i.bundleId } }) : null;
      if (i.correctsId && !was) throw httpError(404, "Entry not found");
      const b = await tx.icuBundle.findFirst({ where: { id: i.bundleId, ...(was ? {} : { active: true }) } });
      if (!b) throw httpError(404, "Checklist not found");
      const asked = was ? (was.answers as { item: string }[]).map((x) => x.item) : b.items;
      if (asked.length !== i.answers.length || asked.some((x, n) => i.answers[n]!.item !== x)) throw httpError(409, "The checklist has changed since you opened it. Open it again.", { code: "CHANGED" });
      // A night shift that ends in the morning belongs to the day it began, as in the handover.
      const day = i.shift === "NIGHT" ? new Date(Date.now() + 19_800_000 - 12 * 3_600_000).toISOString().slice(0, 10) : todayIst();
      return tx.icuBundleCheck.create({ data: { tenantId: a.tenantId, admissionId: id, bundleId: b.id, bundleName: was?.bundleName ?? b.name, shift: was?.shift ?? i.shift, shiftDate: was?.shiftDate ?? new Date(day), answers: JSON.parse(JSON.stringify(i.answers)), recordedBy: staff(req).sub, ...(was ? { correctsId: was.id, reason: i.reason } : {}) } })
        .catch(conflict(was ? "Somebody has already corrected this" : "This checklist is done for this shift already. Correct it there."));
    }));
  });
  app.post("/icu/admissions/:id/goals", doctor, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ goals: z.array(words(3, 200)).min(1).max(12) }).parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, (tx) => onceFromPhone(tx, req, "ICU_GOALS", {}, async () => {
      const a = await held(tx, req, id); open(a);
      await tx.icuGoal.createMany({ data: i.goals.map((text) => ({ tenantId: a.tenantId, admissionId: id, day: new Date(todayIst()), text, setBy: staff(req).sub })) });
      return { id: randomUUID() };
    }, async (rid) => ({ id: rid }))));
  });
  app.post("/icu/goals/:id/close", { ...nurse, preHandler: [gate, staffGuard("icu:chart", "clinical:write")] }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ outcome: z.enum(["MET", "NOT_MET", "DROPPED"]), note: z.string().trim().max(300).optional() }).refine((x) => x.outcome === "MET" || (x.note?.length ?? 0) >= 3, { message: "Say why", path: ["note"] }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      if (!(await tx.icuGoal.count({ where: { id, admission: { ...inScope(req) } } }))) throw httpError(404, "Goal not found");
      if ((await tx.icuGoal.updateMany({ where: { id, outcome: null }, data: { outcome: i.outcome, outcomeNote: i.note || null, closedBy: staff(req).sub, closedAt: new Date() } })).count !== 1) throw httpError(409, "Somebody has already closed this goal");
      return { ok: true };
    });
  });

  const adult = (a: { patient: { dateOfBirth: Date | null } }) => { const born = a.patient.dateOfBirth; if (!born) throw httpError(409, "The patient's age is not recorded. The SOFA score is only for adults.", { code: "AGE_UNKNOWN" }); if (ageOn(born) < 18) throw httpError(409, "The SOFA score is for adults. This patient is under 18.", { code: "UNDER_18" }); };
  const upTo = (a: { admittedAt: Date; dischargedAt: Date | null; stays: { fromAt: Date; toAt: Date | null; wardName: string; bedCode: string; intensive: boolean }[] }, to?: Date) => {
    const end = a.dischargedAt ?? new Date(), at = to ?? end, first = icuTimes(a.stays)[0]?.from;
    if (!first) throw httpError(409, "The patient has not been in intensive care in this stay");
    if (at.getTime() > end.getTime() + 60_000) throw httpError(400, "The score can only look back"); if (at < first) throw httpError(400, "The patient was not in intensive care yet at that time");
    return at > end ? end : at;
  };
  app.get("/icu/admissions/:id/sofa", read, async (req) => {
    const { id } = idParam.parse(req.params), { to } = z.object({ to: when }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => { const a = await stay(tx, req, id); adult(a); return { ...(await sofaOf(tx, a, upTo(a, to))), credit: SOFA_CREDIT }; });
  });
  const points = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
  app.post("/icu/admissions/:id/sofa", doctor, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ to: z.coerce.date(), assumed: z.array(z.object({ system: z.enum(SYSTEMS.map((s) => s.key) as [System, ...System[]]), points, reason: why })).max(6).default([]), /** What the person saw. If a reading changed since, they look again. */ seen: z.number().int().min(0).max(24) }).parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const a = await held(tx, req, id); adult(a);
      const s = await sofaOf(tx, a, upTo(a, i.to), i.assumed);
      if (s.atLeast !== i.seen) throw httpError(409, "A reading has changed since you opened this score. Look at it again.", { code: "CHANGED" });
      const row = await tx.icuScore.create({ data: { tenantId: a.tenantId, admissionId: id, fromAt: s.from, toAt: s.to, total: s.total, atLeast: s.atLeast, detail: JSON.parse(JSON.stringify({ parts: s.parts, missing: s.missing, credit: SOFA_CREDIT })), recordedBy: staff(req).sub } });
      return { id: row.id, total: s.total, atLeast: s.atLeast };
    }));
  });
}
