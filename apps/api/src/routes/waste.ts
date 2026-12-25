import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { pageOf, pageParams } from "../paging";
import { addDaysTo, handoverInput, istDate, needleStickInput, strikeOut, WASTE_ACCIDENTS, WASTE_CATEGORIES, WASTE_COLOURS, WASTE_HOURS, wasteAccidentInput, wasteAccidentPatch, wasteBagInput, wasteSettingsInput, ymdSchema, type WasteCategory, type WasteColour, type WasteSettings } from "@hms/contracts";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { inScope } from "../authz";
import { whileOn } from "../care";
import { featureGate } from "../gates";
import { staff, staffGuard, dayRange } from "../guards";
import { beforeParam, NEWEST_FIRST, olderThan } from "../older";
import { audit, codeOf, DAY, HOUR, idParam, labelPdf, namesOf, nextNo, period, sendCsv, sendPdf, stamp, toDate } from "../plant";
import { httpError } from "../util";

const COLOURS = Object.keys(WASTE_COLOURS) as WasteColour[];
const cat = (k: string) => WASTE_CATEGORIES[k as WasteCategory];
const kg = (grams: number) => (grams / 1000).toFixed(3).replace(/\.?0+$/, "");
const range = (from: string, to: string) => ({ gte: dayRange(from).from, lt: dayRange(to).to });

type Sums = Record<WasteColour, { bags: number; grams: number }>;
const totals = (rows: { colour: string; grams: number }[]): Sums => Object.fromEntries(COLOURS.map((c) => { const mine = rows.filter((r) => r.colour === c); return [c, { bags: mine.length, grams: mine.reduce((s, r) => s + r.grams, 0) }]; })) as Sums;

/**
 * Biomedical waste, under the Bio-Medical Waste Management Rules, 2016: the daily register by colour category and the bar codes (rule 4), storage of
 * untreated waste for 48 hours at most (rule 8), and the figures of the annual report in Form IV (rule 13). Gated as the "waste" feature.
 */
export default async function wasteRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "waste");
  const read = { preHandler: [gate, staffGuard("waste:read")] }, write = { preHandler: [gate, staffGuard("waste:write")] };
  const live = { voidedAt: null };
  const bagView = (b: { category: string; collectedAt: Date; handoverId: string | null; voidedAt: Date | null }, now = Date.now()) => ({ late: !b.voidedAt && !b.handoverId && !!cat(b.category)?.within48 && now - b.collectedAt.getTime() > WASTE_HOURS * HOUR });

  // ── the daily register ──
  app.get("/waste/bags", read, async (req) => {
    const q = z.object({ date: ymdSchema.optional(), ...pageParams }).parse(req.query), date = q.date ?? istDate();
    const where = { ...inScope(req), collectedAt: range(date, date) };
    const { rows, total, sums } = await withTenant(db, staff(req).tid, async (tx) => ({
      rows: await tx.wasteBag.findMany({ where, include: { handover: { select: { handoverNo: true } } }, orderBy: [{ collectedAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 2000 }) }),
      total: q.page ? await tx.wasteBag.count({ where }) : 0,
      sums: q.page ? await tx.wasteBag.groupBy({ by: ["colour"], where: { ...where, ...live }, _sum: { grams: true }, _count: { _all: true } }) : [],
    }));
    const who = await namesOf(db, rows.map((r) => r.recordedBy)), bags = rows.map((r) => ({ ...r, ...bagView(r), recordedByName: who.get(r.recordedBy) ?? null }));
    if (q.page) return { date, rows: bags, total, totals: Object.fromEntries(COLOURS.map((c) => { const s = sums.find((x) => x.colour === c); return [c, { bags: s?._count._all ?? 0, grams: s?._sum.grams ?? 0 }]; })) };
    return { date, totals: totals(rows.filter((r) => !r.voidedAt)), bags };
  });
  /** Everything still in the storeroom, oldest first. */
  app.get("/waste/waiting", read, async (req) => {
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.wasteBag.findMany({ where: { ...inScope(req), ...live, handoverId: null }, orderBy: { collectedAt: "asc" }, take: 1000 }));
    return { totals: totals(rows), late: rows.filter((r) => bagView(r).late).length, bags: rows.map((r) => ({ ...r, ...bagView(r) })) };
  });
  app.post("/waste/bags", { ...write, config: { care: whileOn("waste") } }, async (req, reply) => {
    const { bagNo, collectedAt = new Date(), ...i } = wasteBagInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    if (collectedAt.getTime() > Date.now() + 5 * 60_000) throw httpError(400, "The time is in the future");
    if (collectedAt.getTime() < Date.now() - 7 * DAY) throw httpError(400, "A bag can be entered up to seven days late");
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const no = bagNo ? codeOf(bagNo) : await nextNo(tx, tenantId, "BW");
      if (bagNo && (await tx.wasteBag.count({ where: { bagNo: no } }))) throw httpError(409, `Bag ${no} is already in the register`, { code: "BAG_USED" });
      return tx.wasteBag.create({ data: { tenantId, branchId: req.access!.branchId, bagNo: no, category: i.category, colour: cat(i.category).colour, area: i.area, grams: i.grams, collectedAt, recordedBy: sub } });
    }));
  });
  app.post("/waste/bags/:id/strike-out", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = strikeOut.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const b = await tx.wasteBag.findFirst({ where: { id, ...inScope(req) } });
      if (!b) throw httpError(404, "Bag not found");
      if ((await tx.wasteBag.updateMany({ where: { id, voidedAt: null, handoverId: null }, data: { voidedAt: new Date(), voidedBy: staff(req).sub, voidReason: reason } })).count === 0) throw httpError(409, b.handoverId ? "This bag has already been handed over" : "This bag was already struck out");
      await audit(tx, req, "waste.bag.strike_out", "waste_bag", id, { bagNo: b.bagNo, reason });
      return tx.wasteBag.findUniqueOrThrow({ where: { id } });
    });
  });
  app.get("/waste/bags/:id/label.pdf", read, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { b, hospital } = await withTenant(db, staff(req).tid, async (tx) => ({ b: await tx.wasteBag.findFirst({ where: { id, ...inScope(req), ...live } }), hospital: (await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid }, select: { name: true } })).name }));
    if (!b) throw httpError(404, "Bag not found");
    return sendPdf(reply, b.bagNo, await labelPdf({ code: b.bagNo, title: `${WASTE_COLOURS[b.colour as WasteColour].toUpperCase()}  ${kg(b.grams)} kg  ${stamp(b.collectedAt)}`, lines: [cat(b.category).label, `${hospital}, ${b.area}`] }));
  });

  // ── hand-over ──
  app.get("/waste/handovers", read, async (req) => {
    const q = z.object({ before: beforeParam }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.wasteHandover.findMany({ where: { ...inScope(req), ...(q.before ? { handedAt: { lt: q.before.at } } : {}) }, include: { wasteBags: { select: { colour: true, grams: true } } }, orderBy: [{ handedAt: "desc" }, { id: "desc" }], take: 100 }));
    const who = await namesOf(db, rows.map((r) => r.handedBy));
    return rows.map(({ wasteBags, ...r }) => ({ ...r, totals: totals(wasteBags), bags: wasteBags.length, grams: wasteBags.reduce((s, b) => s + b.grams, 0), handedByName: who.get(r.handedBy) ?? null }));
  });
  app.get("/waste/handovers/:id", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const h = await withTenant(db, staff(req).tid, (tx) => tx.wasteHandover.findFirst({ where: { id, ...inScope(req) }, include: { wasteBags: { orderBy: { bagNo: "asc" } } } }));
    if (!h) throw httpError(404, "Hand-over not found");
    const { wasteBags, ...rest } = h;
    return { ...rest, totals: totals(wasteBags), bags: wasteBags };
  });
  app.post("/waste/handovers", { ...write, config: { care: whileOn("waste") } }, async (req, reply) => {
    const { bagIds, ...i } = handoverInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const ids = [...new Set(bagIds)], branchId = req.access!.branchId;
      const h = await tx.wasteHandover.create({ data: { ...i, tenantId, branchId, handoverNo: await nextNo(tx, tenantId, "WH"), handedBy: sub } });
      const took = await tx.wasteBag.updateMany({ where: { id: { in: ids }, branchId, ...live, handoverId: null, colour: { not: "GENERAL" } }, data: { handoverId: h.id } });
      // All or none: a list that no longer matches the storeroom is looked at again before anybody signs for it.
      if (took.count !== ids.length) throw httpError(409, "Some of these bags have already gone, were struck out, are general waste or belong to another branch. Refresh the list and choose again.", { code: "BAGS_CHANGED" });
      await audit(tx, req, "waste.handover", "waste_handover", h.id, { handoverNo: h.handoverNo, bags: ids.length, facility: h.facility });
      return h;
    }));
  });

  // ── accidents and injuries ──
  app.get("/waste/accidents", read, async (req) => {
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.wasteAccident.findMany({ where: { ...inScope(req), ...olderThan(z.object({ before: beforeParam }).parse(req.query).before) }, orderBy: NEWEST_FIRST, take: 200 }));
    return rows.map((r) => ({ ...r, reportBy: r.major && !r.authorityToldAt ? new Date(r.happenedAt.getTime() + DAY) : null }));
  });
  app.post("/waste/accidents", { ...write, config: { care: whileOn("waste") } }, async (req, reply) => {
    const { major, ...i } = wasteAccidentInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    if (i.happenedAt.getTime() > Date.now() + 5 * 60_000) throw httpError(400, "The time is in the future");
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      // The kinds the handbook calls major stay major, and so does any accident somebody died in; a person can only raise the others.
      const a = await tx.wasteAccident.create({ data: { ...i, major: WASTE_ACCIDENTS[i.kind].major || i.deaths > 0 || !!major, tenantId, branchId: req.access!.branchId, accidentNo: await nextNo(tx, tenantId, "WA"), recordedBy: sub } });
      if (a.major) await tx.task.create({ data: { tenantId, branchId: a.branchId, title: `Report ${a.accidentNo} to the State Pollution Control Board`, details: "A major accident is reported in writing within 24 hours, in Form I. Note the date and number on the accident once it is sent.", priority: "URGENT", dueAt: new Date(a.happenedAt.getTime() + DAY), assignedTo: sub, createdBy: sub } });
      await audit(tx, req, "waste.accident", "waste_accident", a.id, { accidentNo: a.accidentNo, major: a.major });
      return a;
    }));
  });
  app.patch("/waste/accidents/:id", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = wasteAccidentPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const a = await tx.wasteAccident.findFirst({ where: { id, ...inScope(req) } });
      if (!a) throw httpError(404, "Accident not found");
      if (i.authorityToldAt && (i.authorityToldAt < a.happenedAt || i.authorityToldAt.getTime() > Date.now() + 5 * 60_000)) throw httpError(400, "Check when the board was told");
      await audit(tx, req, "waste.accident.update", "waste_accident", id, { before: { effects: a.effects, emergencySteps: a.emergencySteps, prevention: a.prevention, authorityToldAt: a.authorityToldAt, authorityReference: a.authorityReference }, after: i });
      return tx.wasteAccident.update({ where: { id }, data: i });
    });
  });
  app.get("/waste/needle-sticks", read, async (req) => {
    const { year } = z.object({ year: z.coerce.number().int().min(2000).max(2100).default(Number(istDate().slice(0, 4))) }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.needleStickCount.findMany({ where: { ...inScope(req), month: { gte: toDate(`${year}-01-01`)!, lte: toDate(`${year}-12-31`)! } }, orderBy: [{ month: "desc" }, { area: "asc" }] }));
    return { year, total: rows.reduce((s, r) => s + r.count, 0), rows: rows.map((r) => ({ id: r.id, month: r.month.toISOString().slice(0, 7), area: r.area, count: r.count, updatedAt: r.updatedAt })) };
  });
  /** The number for a month and an area. Entering it again corrects it; the trail keeps the earlier number. */
  app.put("/waste/needle-sticks", { ...write, config: { care: whileOn("waste") } }, async (req) => {
    const i = needleStickInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req), branchId = req.access!.branchId;
    if (i.month > istDate().slice(0, 7)) throw httpError(400, "That month has not started");
    return withTenant(db, tenantId, async (tx) => {
      const key = { tenantId, branchId, month: toDate(`${i.month}-01`)!, area: i.area };
      const before = await tx.needleStickCount.findUnique({ where: { tenantId_branchId_month_area: key } });
      const r = await tx.needleStickCount.upsert({ where: { tenantId_branchId_month_area: key }, create: { ...key, count: i.count, updatedBy: sub }, update: { count: i.count, updatedBy: sub } });
      await audit(tx, req, "waste.needle_sticks", "needle_stick_count", r.id, { month: i.month, area: i.area, before: before?.count ?? null, after: i.count });
      return { id: r.id, month: i.month, area: r.area, count: r.count };
    });
  });

  // ── what the board asks for ──
  const settingKey = (branchId: string) => `waste:${branchId}`;
  const settings = async (tx: TenantTx, tenantId: string, branchId: string): Promise<WasteSettings> => ((await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: settingKey(branchId) } } }))?.value ?? {}) as WasteSettings;
  app.get("/waste/settings", read, async (req) => withTenant(db, staff(req).tid, (tx) => settings(tx, staff(req).tid, req.access!.branchId)));
  app.put("/waste/settings", { ...write, config: { care: "normal" } }, async (req) => {
    const i = wasteSettingsInput.parse(req.body);
    const tenantId = staff(req).tid, branchId = req.access!.branchId;
    return withTenant(db, tenantId, async (tx) => {
      await audit(tx, req, "waste.settings", "tenant_settings", branchId, { before: { ...(await settings(tx, tenantId, branchId)) }, after: i });
      await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: settingKey(branchId) } }, create: { tenantId, key: settingKey(branchId), value: i }, update: { value: i } });
      return i;
    });
  });

  app.get("/waste/summary", read, async (req) => {
    const { month } = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).default(istDate().slice(0, 7)) }).parse(req.query);
    const from = `${month}-01`, to = addDaysTo(`${addDaysTo(from, 31).slice(0, 7)}-01`, -1);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.wasteBag.findMany({ where: { ...inScope(req), ...live, collectedAt: range(from, to) }, select: { colour: true, category: true, area: true, grams: true, collectedAt: true, handoverId: true } }));
    const group = <K extends string>(of: (r: (typeof rows)[number]) => K) => { const m = new Map<K, typeof rows>(); for (const r of rows) m.set(of(r), [...(m.get(of(r)) ?? []), r]); return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)); };
    return { month, totals: totals(rows), notHandedOver: rows.filter((r) => !r.handoverId && r.colour !== "GENERAL").length,
      days: group((r) => istDate(r.collectedAt)).map(([date, r]) => ({ date, totals: totals(r) })), areas: group((r) => r.area).map(([area, r]) => ({ area, totals: totals(r) })),
      categories: group((r) => r.category).map(([category, r]) => ({ category, bags: r.length, grams: r.reduce((s, x) => s + x.grams, 0) })) };
  });
  /**
   * Items 4 and 8 of Form IV, the annual report of rule 13, from the register: January to December, sent by 30 June of the next year. The items about
   * the licence, treatment equipment, training, the committee, emissions and liquid waste are the hospital's to fill in.
   */
  const annual = async (req: FastifyRequest, year: number) => withTenant(db, staff(req).tid, async (tx) => {
    const span = range(`${year}-01-01`, `${year}-12-31`), scope = inScope(req);
    const [bags, accidents, sticks, first, own] = await Promise.all([
      tx.wasteBag.groupBy({ by: ["colour"], where: { ...scope, ...live, collectedAt: span }, _sum: { grams: true }, _count: true }), tx.wasteAccident.findMany({ where: { ...scope, happenedAt: span } }),
      tx.needleStickCount.aggregate({ where: { ...scope, month: { gte: toDate(`${year}-01-01`)!, lte: toDate(`${year}-12-31`)! } }, _sum: { count: true } }), tx.wasteBag.findFirst({ where: { ...scope, ...live, collectedAt: { lt: span.lt } }, orderBy: { collectedAt: "asc" }, select: { collectedAt: true } }), settings(tx, staff(req).tid, req.access!.branchId),
    ]);
    // A monthly average only counts months the register existed: one started in October would otherwise look a quarter of its size.
    const today = istDate(), start = first ? istDate(first.collectedAt) : null, monthNo = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
    const months = start ? Math.max(0, Math.min(year * 12 + 12, monthNo(today)) - Math.max(year * 12 + 1, monthNo(start)) + 1) : 0;
    return { year, dueBy: `${year + 1}-06-30`, monthsCounted: months, firstEntry: start, settings: own,
      waste: COLOURS.map((c) => { const grams = bags.find((b) => b.colour === c)?._sum.grams ?? 0; return { colour: c, label: WASTE_COLOURS[c], bags: bags.find((b) => b.colour === c)?._count ?? 0, grams, monthlyAverageGrams: months ? Math.round(grams / months) : 0 }; }),
      accidents: { total: accidents.length, major: accidents.filter((a) => a.major).length, affected: accidents.reduce((s, a) => s + a.affected, 0), deaths: accidents.reduce((s, a) => s + a.deaths, 0), steps: accidents.filter((a) => a.prevention || a.emergencySteps).map((a) => ({ accidentNo: a.accidentNo, text: [a.emergencySteps, a.prevention].filter(Boolean).join(" ") })) }, needleSticks: sticks._sum.count ?? 0 };
  });
  const yearOf = z.object({ year: z.coerce.number().int().min(2016).max(2100).default(Number(istDate().slice(0, 4))) });
  app.get("/waste/annual", read, async (req) => annual(req, yearOf.parse(req.query).year));
  app.get("/waste/export/:sheet", read, async (req, reply) => {
    const { sheet } = z.object({ sheet: z.enum(["register", "handovers", "accidents", "annual"]) }).parse(req.params);
    if (sheet === "annual") {
      const a = await annual(req, yearOf.parse(req.query).year);
      return sendCsv(reply, `biomedical-waste-${a.year}`, ["Form IV item", "Detail", "Value"], [["", "Year", a.year], ["1", "Authorisation number", a.settings.authorisationNo ?? ""], ["1", "Authorised until", a.settings.authorisedUntil ?? ""], ["2", "Beds", a.settings.beds ?? ""],
        ...a.waste.flatMap((w) => [["4", `${w.label}, kg in the year`, kg(w.grams)], ["4", `${w.label}, monthly average in kg`, kg(w.monthlyAverageGrams)]]), ["5", "Common treatment facility", a.settings.facility ?? ""],
        ["8", "Accidents", a.accidents.total], ["8", "Of these, major", a.accidents.major], ["8", "People affected", a.accidents.affected], ["8", "Deaths", a.accidents.deaths], ...a.accidents.steps.map((s) => ["8", `Action taken, ${s.accidentNo}`, s.text]), ["", "Needle-stick injuries, counted separately", a.needleSticks]]);
    }
    const q = period.parse(req.query), at = range(q.from, q.to), name = `waste-${sheet}-${q.from}-to-${q.to}`;
    return withTenant(db, staff(req).tid, async (tx) => {
      await audit(tx, req, "export.download", "report", `waste-${sheet}`, q);
      if (sheet === "register") {
        const rows = await tx.wasteBag.findMany({ where: { ...inScope(req), collectedAt: at }, include: { branch: { select: { code: true } }, handover: { select: { handoverNo: true, handedAt: true } } }, orderBy: { collectedAt: "asc" } });
        return sendCsv(reply, name, ["Date and time", "Branch", "Bag", "Colour", "Category", "Area", "Weight (kg)", "Handed over", "Hand-over number", "Struck out because"], rows.map((r) => [stamp(r.collectedAt), r.branch.code, r.bagNo, WASTE_COLOURS[r.colour as WasteColour], cat(r.category).label, r.area, kg(r.grams), stamp(r.handover?.handedAt), r.handover?.handoverNo ?? "", r.voidReason]));
      }
      if (sheet === "handovers") {
        const rows = await tx.wasteHandover.findMany({ where: { ...inScope(req), handedAt: at }, include: { branch: { select: { code: true } }, wasteBags: true }, orderBy: { handedAt: "asc" } });
        return sendCsv(reply, name, ["Number", "Date and time", "Branch", "To", "Facility", "Vehicle", "Collected by", "Receipt", "Bags", ...COLOURS.filter((c) => c !== "GENERAL").map((c) => `${WASTE_COLOURS[c]} (kg)`), "Total (kg)", "Facility's weight (kg)"], rows.map((r) => { const t = totals(r.wasteBags); return [r.handoverNo, stamp(r.handedAt), r.branch.code, r.kind === "FACILITY" ? "Common treatment facility" : "Own treatment", r.facility, r.vehicleNo, r.collectedBy, r.receiptNo, r.wasteBags.length, ...COLOURS.filter((c) => c !== "GENERAL").map((c) => kg(t[c].grams)), kg(r.wasteBags.reduce((s, b) => s + b.grams, 0)), r.facilityGrams === null ? "" : kg(r.facilityGrams)]; }));
      }
      const rows = await tx.wasteAccident.findMany({ where: { ...inScope(req), happenedAt: at }, orderBy: { happenedAt: "asc" } });
      return sendCsv(reply, name, ["Number", "Date and time", "Major", "Type", "Waste", "Area", "People affected", "Deaths", "What happened", "Effects", "Emergency steps", "To prevent it again", "Board told", "Reference"], rows.map((r) => [r.accidentNo, stamp(r.happenedAt), r.major ? "Yes" : "No", WASTE_ACCIDENTS[r.kind as keyof typeof WASTE_ACCIDENTS]?.label ?? r.kind, r.colour ? WASTE_COLOURS[r.colour as WasteColour] : "", r.area, r.affected, r.deaths, r.sequence, r.effects, r.emergencySteps, r.prevention, stamp(r.authorityToldAt), r.authorityReference]));
    });
  });
}
