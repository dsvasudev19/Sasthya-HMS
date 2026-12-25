import { createHash } from "node:crypto";
import multipart from "@fastify/multipart";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { pageOf, pageParams } from "../paging";
import { addDaysTo, HARM, HARM_LEVELS, HARM_SOURCE, INCIDENT_KINDS, INCIDENT_SOURCES, incidentCloseInput, incidentInput, incidentNoteInput, istDate, qualityActionInput, qualityDocumentInput, qualityDocumentPatch, qualityMeetingInput, qualitySettingsInput, takeUpInput, triageInput, type Harm, type IncidentKind, type IncidentSource, type QualitySettings } from "@hms/contracts";
import { withTenant, type Incident, type PrismaClient, type TenantTx } from "@hms/db";
import { hasPermission, inScope } from "../authz";
import { whileOn } from "../care";
import { featureGate, featuresOf, tenantInfo } from "../gates";
import { dayRange, staff, staffGuard } from "../guards";
import { figure, INDICATORS, type Period } from "../indicators";
import { Letter } from "../letter";
import { beforeParam, NEWEST_FIRST, olderThan } from "../older";
import { inUse, noteView } from "../patients";
import { audit, DAY, idParam, mustBeStaff, namesOf, nextNo, sendCsv, sendPdf, stamp, toDate } from "../plant";
import { sniffMime, type FileStore } from "../storage";
import { headOf } from "../tax";
import { httpError } from "../util";
import { MAX_DOCUMENT_BYTES, uploadLimits } from "./documents";

const KEY = "quality";
export const qualitySettings = async (tx: TenantTx, tenantId: string): Promise<QualitySettings> => { const r = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: KEY } } }); return qualitySettingsInput.parse(r?.value ?? {}); };
const monthParam = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-04").default(() => istDate().slice(0, 7)) });
const nextMonth = (m: string) => { const [y, n] = m.split("-").map(Number); return n === 12 ? `${y! + 1}-01` : `${y}-${String(n! + 1).padStart(2, "0")}`; };
const monthWords = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * Quality and incidents: what went wrong or nearly did, what was found and done about it, indicators, policies, audits and committee notes. Optional
 * feature "quality". Reports are restricted: whoever made one sees their own and how far it is, whoever looks into one sees that one, and only
 * quality:read opens them all. It helps a hospital to collect evidence. It holds no text of an accreditation standard and claims no accreditation.
 */
export default async function qualityRoutes(app: FastifyInstance, { db, store }: { db: PrismaClient; store: FileStore }) {
  await app.register(multipart, uploadLimits);
  const gate = featureGate(db, "quality");
  const all = { preHandler: [gate, staffGuard()] }, read = { preHandler: [gate, staffGuard("quality:read")] }, write = { preHandler: [gate, staffGuard("quality:write")] }, close = { preHandler: [gate, staffGuard("quality:close")] }, publish = { preHandler: [gate, staffGuard("quality:documents")] };
  const normal = { config: { care: whileOn("quality") } }, go = { config: { care: "continue" as const } };

  // ── reports ──
  const summary = (i: Incident) => ({ id: i.id, incidentNo: i.incidentNo, kind: i.kind, nearMiss: i.nearMiss, happenedAt: i.happenedAt, area: i.area, harm: i.harm, status: i.status, createdAt: i.createdAt, anonymous: !i.reportedBy });
  const file = async (tx: TenantTx, req: FastifyRequest, i: Omit<Incident, "createdAt" | "incidentNo" | "id" | "tenantId" | "branchId" | "status" | "ownerId" | "triagedBy" | "triagedAt" | "cause" | "closedBy" | "closedAt">, branchId = req.access!.branchId) =>
    tx.incident.create({ data: { ...i, tenantId: staff(req).tid, branchId, incidentNo: await nextNo(tx, staff(req).tid, "IR") } });

  app.post("/quality/incidents", { ...all, ...normal }, async (req, reply) => {
    const { anonymous, harm, actionTaken, patientId, ...i } = incidentInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    if (i.happenedAt.getTime() > Date.now() + 5 * 60_000) throw httpError(400, "The time is in the future");
    if (i.happenedAt.getTime() < Date.now() - 366 * DAY) throw httpError(400, "That is more than a year ago");
    const waste = i.kind === "SHARPS" && featuresOf(await tenantInfo(db, tenantId)).includes("waste");
    const row = await withTenant(db, tenantId, async (tx) => {
      if (patientId && !hasPermission(req, "patients:read")) throw httpError(403, "You cannot name a patient. Describe what happened without the name.");
      if (patientId && !(await tx.patient.findFirst({ where: { id: patientId, ...inUse } }))) throw httpError(404, "Patient not found");
      const r = await file(tx, req, { ...i, reportedHarm: harm, harm, actionTaken: actionTaken || null, patientId: patientId ?? null, reportedBy: anonymous ? null : sub, sourceKind: null, sourceId: null });
      // The month's number of needle-stick injuries is kept with the waste register. It goes up here, so nobody has to enter it again there.
      if (waste) { const key = { tenantId, branchId: r.branchId, month: toDate(`${istDate(i.happenedAt).slice(0, 7)}-01`)!, area: i.area }; await tx.needleStickCount.upsert({ where: { tenantId_branchId_month_area: key }, create: { ...key, count: 1, updatedBy: sub }, update: { count: { increment: 1 } } }); }
      // Nothing about an anonymous report says who sent it, the audit trail included.
      if (!anonymous) await audit(tx, req, "incident.report", "incident", r.id, { incidentNo: r.incidentNo, kind: r.kind });
      return r;
    });
    return reply.code(201).send({ id: row.id, incidentNo: row.incidentNo, anonymous });
  });

  /** What this person reported under their own name, and what they were asked to look into. */
  app.get("/quality/incidents/mine", all, async (req) => {
    const me = staff(req).sub, p = z.object(pageParams).parse(req.query);
    const [reported, toLook, total] = await withTenant(db, staff(req).tid, async (tx) => [await tx.incident.findMany({ where: { reportedBy: me }, orderBy: NEWEST_FIRST, ...(p.page ? pageOf(p) : { skip: 0, take: 50 }) }), await tx.incident.findMany({ where: { ownerId: me, status: "OPEN" }, orderBy: NEWEST_FIRST, take: 50 }), p.page ? await tx.incident.count({ where: { reportedBy: me } }) : 0] as const);
    return p.page ? { rows: reported.map(summary), total, toLookInto: toLook.map(summary) } : { reported: reported.map(summary), toLookInto: toLook.map(summary) };
  });

  app.get("/quality/incidents", read, async (req) => {
    const q = z.object({ status: z.enum(["REPORTED", "OPEN", "CLOSED", "ALL"]).default("ALL"), kind: z.enum(Object.keys(INCIDENT_KINDS) as [IncidentKind, ...IncidentKind[]]).optional(), harm: z.enum(HARM_LEVELS as [Harm, ...Harm[]]).optional(), before: beforeParam }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.incident.findMany({ where: { ...inScope(req), ...(q.status === "ALL" ? {} : { status: q.status }), ...(q.kind ? { kind: q.kind } : {}), ...(q.harm ? { harm: q.harm } : {}), ...olderThan(q.before) }, orderBy: NEWEST_FIRST, take: 100, include: { actions: { select: { task: { select: { status: true, dueAt: true } } } } } }));
    const who = await namesOf(db, rows.map((r) => r.ownerId));
    return rows.map((r) => ({ ...summary(r), ownerName: r.ownerId ? who.get(r.ownerId) ?? null : null, openActions: r.actions.filter((a) => a.task.status === "OPEN").length, lateActions: r.actions.filter((a) => a.task.status === "OPEN" && a.task.dueAt && a.task.dueAt < new Date()).length }));
  });

  // ── the same events in the records of other modules ──
  /** Everything of the last 90 days that another module holds and nobody has taken up here. Their details stay there. */
  const elsewhere = async (tx: TenantTx, req: FastifyRequest, only?: { kind: IncidentSource; id: string }) => {
    const since = new Date(Date.now() - 90 * DAY), on = featuresOf(await tenantInfo(db, staff(req).tid)), want = (k: IncidentSource) => !only || only.kind === k, pick = only ? { id: only.id } : {};
    const [blood, device, waste] = [
      want("BLOOD_REACTION") && (only || on.includes("blood_bank")) ? await tx.bloodReaction.findMany({ where: { ...inScope(req), ...pick, ...(only ? {} : { notedAt: { gte: since } }) }, include: { issue: { select: { unit: { select: { unitNo: true } } } } }, orderBy: { notedAt: "desc" }, take: 100 }) : [],
      want("DEVICE_EVENT") && (only || on.includes("equipment")) ? await tx.deviceEvent.findMany({ where: { ...inScope(req), ...pick, ...(only ? {} : { createdAt: { gte: since } }) }, orderBy: { createdAt: "desc" }, take: 100 }) : [],
      want("WASTE_ACCIDENT") && (only || on.includes("waste")) ? await tx.wasteAccident.findMany({ where: { ...inScope(req), ...pick, ...(only ? {} : { happenedAt: { gte: since } }) }, orderBy: { happenedAt: "desc" }, take: 100 }) : [],
    ];
    const rows = [
      ...blood.map((b) => ({ sourceKind: "BLOOD_REACTION" as const, sourceId: b.id, ref: `Bag ${b.issue.unit.unitNo}`, happenedAt: b.onsetAt, area: "Ward", patientId: b.patientId as string | null, branchId: b.branchId, href: "/blood?tab=reactions" })),
      ...device.map((d) => ({ sourceKind: "DEVICE_EVENT" as const, sourceId: d.id, ref: d.eventNo, happenedAt: d.eventOn, area: "Not written there", patientId: d.patientId, branchId: d.branchId, href: "/equipment?tab=incidents" })),
      ...waste.map((w) => ({ sourceKind: "WASTE_ACCIDENT" as const, sourceId: w.id, ref: w.accidentNo, happenedAt: w.happenedAt, area: w.area, patientId: null, branchId: w.branchId, href: "/waste?tab=accidents" })),
    ];
    const taken = new Set((await tx.incident.findMany({ where: { sourceId: { in: rows.map((r) => r.sourceId) } }, select: { sourceId: true } })).map((r) => r.sourceId));
    return rows.filter((r) => !taken.has(r.sourceId)).map((r) => ({ ...r, label: INCIDENT_SOURCES[r.sourceKind].label })).sort((a, b) => b.happenedAt.getTime() - a.happenedAt.getTime());
  };
  app.get("/quality/incidents/elsewhere", read, async (req) => (await withTenant(db, staff(req).tid, (tx) => elsewhere(tx, req))).map(({ patientId: _p, branchId: _b, ...r }) => r));
  const oneThere = async (tx: TenantTx, req: FastifyRequest, l: { sourceKind: IncidentSource; sourceId: string }) => { const [r] = await elsewhere(tx, req, { kind: l.sourceKind, id: l.sourceId }); if (!r) throw httpError(404, "That record was not found, or it is taken up already"); return r; };
  const twice = (e: unknown): never => { if ((e as { code?: string }).code === "P2002") throw httpError(409, "That record is taken up already", { code: "TAKEN_UP" }); throw e; };
  app.post("/quality/incidents/take-up", { ...write, ...normal }, async (req, reply) => {
    const i = takeUpInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const r = await oneThere(tx, req, i), src = INCIDENT_SOURCES[i.sourceKind];
      const row = await file(tx, req, { kind: src.kind, nearMiss: false, happenedAt: r.happenedAt, area: r.area, description: `${src.label} ${r.ref}. What happened is written there.${i.note ? ` ${i.note}` : ""}`, reportedHarm: i.harm, harm: i.harm, actionTaken: null, patientId: r.patientId, reportedBy: sub, sourceKind: i.sourceKind, sourceId: i.sourceId }, r.branchId).catch(twice);
      await audit(tx, req, "incident.take_up", "incident", row.id, { incidentNo: row.incidentNo, sourceKind: i.sourceKind });
      return summary(row);
    }));
  });

  app.get("/quality/incidents/summary", read, async (req) => {
    const { months } = z.object({ months: z.coerce.number().int().min(1).max(24).default(12) }).parse(req.query);
    let first = istDate().slice(0, 7); for (let n = 1; n < months; n++) first = addDaysTo(`${first}-01`, -1).slice(0, 7);
    const on = featuresOf(await tenantInfo(db, staff(req).tid)).includes("waste");
    const { rows, sticks, counts } = await withTenant(db, staff(req).tid, async (tx) => ({
      counts: await tx.incident.groupBy({ by: ["status"], where: inScope(req), _count: true }),
      rows: await tx.incident.findMany({ where: { ...inScope(req), happenedAt: { gte: dayRange(`${first}-01`).from } }, select: { kind: true, harm: true, nearMiss: true, happenedAt: true, area: true } }),
      sticks: on ? await tx.needleStickCount.groupBy({ by: ["month"], where: { ...inScope(req), month: { gte: toDate(`${first}-01`)! } }, _sum: { count: true } }) : [],
    }));
    const list: string[] = []; for (let m = first; list.length < months; m = nextMonth(m)) list.push(m);
    const by = <K extends string>(f: (r: (typeof rows)[number]) => K) => { const c: Record<string, number> = {}; for (const r of rows) c[f(r)] = (c[f(r)] ?? 0) + 1; return c; };
    return {
      months: list.map((m) => { const mine = rows.filter((r) => istDate(r.happenedAt).startsWith(m)); return { month: m, total: mine.length, harmed: mine.filter((r) => r.harm !== "NONE").length, nearMisses: mine.filter((r) => r.nearMiss).length }; }),
      counts: Object.fromEntries(counts.map((c) => [c.status, c._count])), kinds: by((r) => r.kind), harm: by((r) => r.harm), areas: Object.entries(by((r) => r.area)).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([area, count]) => ({ area, count })),
      // Counts only, from the waste register; who was hurt is kept nowhere here.
      needleSticks: on ? sticks.map((s) => ({ month: s.month.toISOString().slice(0, 7), count: s._sum.count ?? 0 })) : null,
    };
  });

  /** The incident if this person may see it whole: with the right to read all, or because they look into it. */
  const whole = async (tx: TenantTx, req: FastifyRequest, id: string, lock = false) => {
    if (lock) await tx.$queryRaw`SELECT id FROM hms.incidents WHERE id = ${id}::uuid FOR UPDATE`;
    const i = await tx.incident.findUnique({ where: { id } }), me = staff(req).sub, inBranch = !!i && req.access!.branchIds.includes(i.branchId);
    if (!i || !((inBranch && hasPermission(req, "quality:read")) || i.ownerId === me)) return { i: i?.reportedBy === me ? i : null, whole: false as const };
    return { i, whole: true as const };
  };
  app.get("/quality/incidents/:id", all, async (req) => {
    const { id } = idParam.parse(req.params);
    const r = await withTenant(db, staff(req).tid, async (tx) => {
      const { i, whole: may } = await whole(tx, req, id);
      if (!i) throw httpError(404, "Incident not found");
      if (!may) return { i, may, patient: null, notes: [], actions: [] };
      const patient = i.patientId ? await tx.patient.findUnique({ where: { id: i.patientId }, select: { id: true, fullName: true, patientNo: true } }) : null;
      if (patient) await noteView(tx, req, "incident.view", "patient", patient.id, { incidentNo: i.incidentNo });
      return { i, may, patient, notes: await tx.incidentNote.findMany({ where: { incidentId: id }, orderBy: { at: "asc" } }), actions: await tx.qualityAction.findMany({ where: { incidentId: id }, include: { task: true }, orderBy: { createdAt: "asc" } }) };
    });
    const { i } = r, own = { ...summary(i), description: i.description, actionTaken: i.actionTaken, reportedHarm: i.reportedHarm, whole: r.may, mine: i.reportedBy === staff(req).sub };
    if (!r.may) return own;
    const who = await namesOf(db, [i.reportedBy, i.ownerId, i.triagedBy, i.closedBy, ...r.notes.map((n) => n.byId), ...r.actions.map((a) => a.task.assignedTo)]), name = (x: string | null) => (x ? who.get(x) ?? null : null), me = staff(req).sub;
    const waiting = r.actions.some((a) => a.task.status === "OPEN");
    return {
      ...own, patient: r.patient, reportedByName: name(i.reportedBy), ownerId: i.ownerId, ownerName: name(i.ownerId), triagedByName: name(i.triagedBy), triagedAt: i.triagedAt, cause: i.cause, closedByName: name(i.closedBy), closedAt: i.closedAt,
      source: i.sourceKind ? { kind: i.sourceKind, id: i.sourceId, label: INCIDENT_SOURCES[i.sourceKind as IncidentSource].label, href: { BLOOD_REACTION: "/blood?tab=reactions", DEVICE_EVENT: "/equipment?tab=incidents", WASTE_ACCIDENT: "/waste?tab=accidents" }[i.sourceKind as IncidentSource] } : null,
      notes: r.notes.map((n) => ({ id: n.id, kind: n.kind, text: n.text, at: n.at, by: name(n.byId) })), actions: r.actions.map(taskView(name)),
      mayWrite: i.status !== "CLOSED" && (hasPermission(req, "quality:write") || i.ownerId === me), mayTriage: i.status !== "CLOSED" && hasPermission(req, "quality:write"), mayReopen: i.status === "CLOSED" && hasPermission(req, "quality:close"),
      // Why this person cannot close it, in words, so that nobody has to try.
      closing: i.status !== "OPEN" || !hasPermission(req, "quality:close") ? null : { stop: cannotClose(i, me, waiting) },
    };
  });
  const taskView = (name: (x: string | null) => string | null) => (a: { id: string; task: { id: string; title: string; status: string; dueAt: Date | null; assignedTo: string | null; completedAt: Date | null } }) => ({ id: a.id, taskId: a.task.id, title: a.task.title, status: a.task.status, dueAt: a.task.dueAt, assignedTo: name(a.task.assignedTo), completedAt: a.task.completedAt, late: a.task.status === "OPEN" && !!a.task.dueAt && a.task.dueAt < new Date() });
  const cannotClose = (i: Incident, me: string, waiting: boolean) => (i.reportedBy === me ? "You reported it, so somebody else closes it." : i.ownerId === me ? "You looked into it, so somebody else closes it." : waiting ? "There are actions that are not done yet." : !i.cause ? "Nobody has written down the cause yet." : null);
  const open = async (tx: TenantTx, req: FastifyRequest, id: string) => { const { i, whole: may } = await whole(tx, req, id, true); if (!i || !may) throw httpError(404, "Incident not found"); if (i.status === "CLOSED") throw httpError(409, "This incident is closed. Reopen it first.", { code: "CLOSED" }); return i; };
  const worker = async (tx: TenantTx, req: FastifyRequest, id: string) => { const i = await open(tx, req, id); if (i.ownerId !== staff(req).sub && !hasPermission(req, "quality:write")) throw httpError(403, "Only the person looking into it can add to it"); return i; };
  const say = (tx: TenantTx, req: FastifyRequest, incidentId: string, kind: string, text: string) => tx.incidentNote.create({ data: { tenantId: staff(req).tid, incidentId, kind, text, byId: staff(req).sub } });

  app.post("/quality/incidents/:id/triage", { ...write, ...go }, async (req) => {
    const { id } = idParam.parse(req.params), i = triageInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    await mustBeStaff(db, tenantId, i.ownerId);
    const owner = (await namesOf(db, [i.ownerId])).get(i.ownerId) ?? "a colleague";
    return withTenant(db, tenantId, async (tx) => {
      const x = await open(tx, req, id), there = i.link && i.link.sourceId !== x.sourceId ? await oneThere(tx, req, i.link) : null;
      if (there && INCIDENT_SOURCES[there.sourceKind].kind !== x.kind) throw httpError(400, "That record is of another kind of event");
      const r = await tx.incident.update({ where: { id }, data: { harm: i.harm, ownerId: i.ownerId, triagedBy: sub, triagedAt: x.triagedAt ?? new Date(), status: "OPEN", ...(there ? { sourceKind: there.sourceKind, sourceId: there.sourceId } : {}) } }).catch(twice);
      await say(tx, req, id, "TRIAGE", [`${owner} looks into it.`, i.harm !== x.harm && `Harm changed from “${HARM[x.harm as Harm].label}” to “${HARM[i.harm].label}”.`, there && `Belongs to ${there.label.toLowerCase()} ${there.ref}.`, i.note].filter(Boolean).join(" "));
      await audit(tx, req, "incident.triage", "incident", id, { incidentNo: x.incidentNo, harm: i.harm, ownerId: i.ownerId });
      return summary(r);
    });
  });
  app.post("/quality/incidents/:id/notes", { ...all, ...go }, async (req, reply) => {
    const { id } = idParam.parse(req.params), n = incidentNoteInput.parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const x = await worker(tx, req, id);
      if (x.status !== "OPEN") throw httpError(409, "Say first who looks into it");
      if (n.cause) await tx.incident.update({ where: { id }, data: { cause: n.text } });
      const r = await say(tx, req, id, n.cause ? "CAUSE" : "NOTE", n.text);
      return { id: r.id, kind: r.kind, text: r.text, at: r.at };
    }));
  });
  /** The action is an ordinary task: due at the end of the day, on whoever is to do it. The task never says what the incident was. */
  const makeAction = async (tx: TenantTx, req: FastifyRequest, a: z.infer<typeof qualityActionInput>, of: { incidentId: string } | { meetingId: string }, ref: string, branchId: string) => {
    const { tid: tenantId, sub } = staff(req);
    const task = await tx.task.create({ data: { tenantId, branchId, title: a.title, details: `From ${ref}, quality.`, priority: "HIGH", dueAt: new Date(dayRange(a.dueOn).to.getTime() - 1), assignedTo: a.assignedTo, createdBy: sub } });
    return tx.qualityAction.create({ data: { tenantId, ...of, taskId: task.id }, include: { task: true } });
  };
  app.post("/quality/incidents/:id/actions", { ...all, ...go }, async (req, reply) => {
    const { id } = idParam.parse(req.params), a = qualityActionInput.parse(req.body);
    await mustBeStaff(db, staff(req).tid, a.assignedTo);
    const who = await namesOf(db, [a.assignedTo]);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const x = await worker(tx, req, id);
      if (x.status !== "OPEN") throw httpError(409, "Say first who looks into it");
      const r = await makeAction(tx, req, a, { incidentId: id }, x.incidentNo, x.branchId);
      await say(tx, req, id, "ACTION", `${a.title} (${who.get(a.assignedTo) ?? "a colleague"}, by ${a.dueOn.split("-").reverse().join("-")})`);
      return taskView((n) => (n ? who.get(n) ?? null : null))(r);
    }));
  });
  app.post("/quality/incidents/:id/close", { ...close, ...go }, async (req) => {
    const { id } = idParam.parse(req.params), { note } = incidentCloseInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const x = await open(tx, req, id);
      if (x.status !== "OPEN") throw httpError(409, "Nobody has looked into it yet");
      const stop = cannotClose(x, sub, (await tx.qualityAction.count({ where: { incidentId: id, task: { status: "OPEN" } } })) > 0);
      if (stop) throw httpError(409, stop, { code: "CANNOT_CLOSE" });
      const r = await tx.incident.update({ where: { id }, data: { status: "CLOSED", closedBy: sub, closedAt: new Date() } });
      await say(tx, req, id, "CLOSED", note);
      await audit(tx, req, "incident.close", "incident", id, { incidentNo: x.incidentNo });
      return summary(r);
    });
  });
  app.post("/quality/incidents/:id/reopen", { ...close, ...go }, async (req) => {
    const { id } = idParam.parse(req.params), { note } = incidentCloseInput.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const { i, whole: may } = await whole(tx, req, id, true);
      if (!i || !may) throw httpError(404, "Incident not found");
      if (i.status !== "CLOSED") throw httpError(409, "This incident is open");
      const r = await tx.incident.update({ where: { id }, data: { status: "OPEN", closedBy: null, closedAt: null } });
      await say(tx, req, id, "REOPENED", note);
      await audit(tx, req, "incident.reopen", "incident", id, { incidentNo: i.incidentNo });
      return summary(r);
    });
  });

  app.get("/quality/settings", all, async (req) => ({ ...(await withTenant(db, staff(req).tid, (tx) => qualitySettings(tx, staff(req).tid))), source: HARM_SOURCE }));
  app.put("/quality/settings", { ...write, ...normal }, async (req) => {
    const value = qualitySettingsInput.parse(req.body), { tid: tenantId } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: KEY } }, create: { tenantId, key: KEY, value }, update: { value } });
      await audit(tx, req, "quality.settings", "tenant", tenantId, value);
      return value;
    });
  });

  // ── indicators ──
  const defs = async (tid: string) => { const on = featuresOf(await tenantInfo(db, tid)); return INDICATORS.filter((d) => d.needs.every((n) => on.includes(n))); };
  const span = async (tx: TenantTx, req: FastifyRequest, month: string): Promise<Period> => ({ branchIds: req.access!.branchIds, from: dayRange(`${month}-01`).from, to: dayRange(`${nextMonth(month)}-01`).from, now: new Date(), tenantId: staff(req).tid, settings: await qualitySettings(tx, staff(req).tid) });
  const past = (m: string) => { if (m > istDate().slice(0, 7)) throw httpError(400, "That month has not begun yet"); };
  const monthOf = async (req: FastifyRequest, month: string) => {
    past(month);
    const list = await defs(staff(req).tid), before = addDaysTo(`${month}-01`, -1).slice(0, 7);
    return withTenant(db, staff(req).tid, async (tx) => {
      const now = await span(tx, req, month), was = await span(tx, req, before), out = [];
      for (const d of list) out.push({ ...figure(d, await d.rows(tx, now)), before: figure(d, await d.rows(tx, was)).value });
      return out;
    }, { timeout: 60_000 });
  };
  app.get("/quality/indicators", read, async (req) => { const { month } = monthParam.parse(req.query); return { month, running: month === istDate().slice(0, 7), indicators: await monthOf(req, month) }; });
  app.get("/quality/indicators/:key", read, async (req) => {
    const { key } = z.object({ key: z.string().max(40) }).parse(req.params), { month } = monthParam.parse(req.query), p = z.object({ ...pageParams, only: z.enum(["missing"]).optional() }).parse(req.query);
    past(month);
    const d = (await defs(staff(req).tid)).find((x) => x.key === key);
    if (!d) throw httpError(404, "There is no such indicator here");
    return withTenant(db, staff(req).tid, async (tx) => { const r = await d.rows(tx, await span(tx, req, month)); const of = p.page && p.only ? r.rows.filter((x) => x.hit === null) : r.rows, { skip, take } = p.page ? pageOf(p) : { skip: 0, take: 1000 };
      return { month, ...figure(d, r), how: d.how, total: of.length, rows: of.slice(skip, skip + take).map((x) => ({ ...x, value: x.value === null ? null : Math.round(x.value * 10) / 10, ...(x.weight === undefined ? {} : { weight: Math.round(x.weight * 10) / 10 }) })) }; }, { timeout: 60_000 });
  });
  const shown = (f: { value: number | null; unit: string }) => (f.value === null ? "Nothing to count" : `${f.value.toLocaleString("en-IN")} ${f.unit}`);
  app.get("/quality/report.csv", read, async (req, reply) => {
    const { month } = monthParam.parse(req.query);
    return sendCsv(reply, `quality-${month}`, ["Month", "Indicator", "Value", "Unit", "Median", "What is counted", "Counted", "Over", "Out of", "Could not be counted", "Why", "Month before", "Note"], (await monthOf(req, month)).map((f) => [month, f.label, f.value ?? "", f.unit, f.median ?? "", f.numeratorText, f.numerator, f.denominatorText, f.denominator, f.missing, f.missing ? f.missingText : "", f.before ?? "", f.note ?? ""]));
  });
  app.get("/quality/report.pdf", read, async (req, reply) => {
    const { month } = monthParam.parse(req.query), list = await monthOf(req, month), { tid: tenantId } = staff(req), { from, to } = { from: dayRange(`${month}-01`).from, to: dayRange(`${nextMonth(month)}-01`).from };
    const { head, incidents, words } = await withTenant(db, tenantId, async (tx) => ({ head: await headOf(tx, tenantId, req.access!.branchId), incidents: await tx.incident.findMany({ where: { ...inScope(req), happenedAt: { gte: from, lt: to } }, select: { kind: true, harm: true, status: true } }), words: (await qualitySettings(tx, tenantId)).harmWords }));
    const d = new Letter(head, "Quality report", null, [monthWords(month), ...(month === istDate().slice(0, 7) ? ["The month is not over"] : [])]);
    d.para("Worked out from the hospital's own records in this system. It helps to collect evidence for quality work; it is no accreditation and copies no standard.", { muted: true, size: 8.5 }).gap(4);
    d.heading("Indicators").table([{ label: "Indicator", w: 190 }, { label: "Value", w: 95, right: true }, { label: "Counted", w: 70, right: true }, { label: "Out of", w: 70, right: true }, { label: "Not countable", w: 50, right: true }, { label: "Month before", w: 60, right: true }], list.map((f) => [f.label, shown(f), f.numerator.toLocaleString("en-IN"), f.denominator.toLocaleString("en-IN"), String(f.missing), f.before === null ? "-" : f.before.toLocaleString("en-IN")]));
    d.heading("Incidents");
    if (!incidents.length) d.para("None reported for this month.");
    else d.table([{ label: "What", w: 200 }, ...HARM_LEVELS.map((h) => ({ label: words[h] || HARM[h].label, w: 62, right: true })), { label: "Still open", w: 50, right: true }], (Object.keys(INCIDENT_KINDS) as IncidentKind[]).filter((k) => incidents.some((i) => i.kind === k)).map((k) => { const m = incidents.filter((i) => i.kind === k); return [INCIDENT_KINDS[k], ...HARM_LEVELS.map((h) => String(m.filter((i) => i.harm === h).length)), String(m.filter((i) => i.status !== "CLOSED").length)]; }));
    d.heading("How each is worked out");
    for (const f of list) d.para(`${f.label}. ${f.numeratorText}, over: ${f.denominatorText.charAt(0).toLowerCase()}${f.denominatorText.slice(1)}.${f.missingText ? ` Not countable: ${f.missingText.charAt(0).toLowerCase()}${f.missingText.slice(1)}.` : ""}${f.note ? ` ${f.note}` : ""}`, { size: 8 });
    d.para(`Levels of harm: ${HARM_SOURCE}.`, { size: 8, muted: true });
    d.sign(["Prepared by", "Seen by"]);
    return sendPdf(reply, `quality-${month}`, await d.finish(`Made ${stamp(new Date())}`));
  });

  // ── policies and procedures ──
  const version = { id: true, version: true, changes: true, approvedByName: true, fileName: true, createdAt: true, createdBy: true } as const;
  app.get("/quality/documents", all, async (req) => {
    const me = staff(req).sub, keeper = hasPermission(req, "quality:documents");
    const { rows, people } = await withTenant(db, staff(req).tid, async (tx) => ({
      rows: await tx.qualityDocument.findMany({ where: keeper ? {} : { retiredAt: null, versions: { some: {} } }, include: { versions: { orderBy: { version: "desc" }, take: 1, select: { ...version, reads: keeper ? { select: { identityId: true, readAt: true } } : { where: { identityId: me }, select: { identityId: true, readAt: true } } } } }, orderBy: [{ code: "asc" }] }),
      people: keeper ? (await db.tenantMembership.findMany({ where: { tenantId: staff(req).tid, pausedAt: null }, select: { identityId: true }, distinct: ["identityId"] })).length : null,
    }));
    const today = istDate();
    return { people, documents: rows.map(({ versions: [v], tenantId: _t, createdBy: _c, retiredBy: _r, ...d }) => { const due = d.reviewOn?.toISOString().slice(0, 10) ?? null; return { ...d, reviewOn: due, reviewLate: !d.retiredAt && !!due && due < today, current: v ? { id: v.id, version: v.version, fileName: v.fileName, createdAt: v.createdAt, readByMe: v.reads.find((r) => r.identityId === me)?.readAt ?? null, ...(keeper ? { reads: v.reads.length } : {}) } : null }; }) };
  });
  app.post("/quality/documents", { ...publish, ...normal }, async (req, reply) => {
    const { reviewOn, department, ...i } = qualityDocumentInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const d = await tx.qualityDocument.create({ data: { ...i, tenantId, department: department || null, reviewOn: toDate(reviewOn), createdBy: sub } }).catch((e) => { if ((e as { code?: string }).code === "P2002") throw httpError(409, `Number ${i.code} is taken by another document`, { code: "CODE_TAKEN" }); throw e; });
      await audit(tx, req, "quality.document.create", "quality_document", d.id, { code: d.code, title: d.title });
      return { id: d.id, code: d.code, title: d.title };
    }));
  });
  app.patch("/quality/documents/:id", { ...publish, ...go }, async (req) => {
    const { id } = idParam.parse(req.params), { retired, reviewOn, ...i } = qualityDocumentPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const d = await tx.qualityDocument.findUnique({ where: { id } });
      if (!d) throw httpError(404, "Document not found");
      await tx.qualityDocument.update({ where: { id }, data: { ...i, reviewOn: toDate(reviewOn), ...(retired === undefined || retired === !!d.retiredAt ? {} : retired ? { retiredAt: new Date(), retiredBy: staff(req).sub } : { retiredAt: null, retiredBy: null }) } });
      await audit(tx, req, "quality.document.update", "quality_document", id, { code: d.code, changed: Object.keys(req.body as object) });
      return { id };
    });
  });
  app.get("/quality/documents/:id", publish, async (req) => {
    const { id } = idParam.parse(req.params), { tid: tenantId } = staff(req);
    const d = await withTenant(db, tenantId, (tx) => tx.qualityDocument.findUnique({ where: { id }, include: { versions: { orderBy: { version: "desc" }, select: { ...version, reads: { select: { identityId: true, readAt: true }, orderBy: { readAt: "asc" } } } } } }));
    if (!d) throw httpError(404, "Document not found");
    const members = [...new Set((await db.tenantMembership.findMany({ where: { tenantId, pausedAt: null }, select: { identityId: true } })).map((m) => m.identityId))], who = await namesOf(db, [...members, ...d.versions.flatMap((v) => [v.createdBy, ...v.reads.map((r) => r.identityId)])]);
    const read = new Set(d.versions[0]?.reads.map((r) => r.identityId));
    return { id: d.id, code: d.code, title: d.title, versions: d.versions.map((v) => ({ ...v, createdByName: who.get(v.createdBy) ?? null, reads: v.reads.map((r) => ({ name: who.get(r.identityId) ?? null, at: r.readAt })) })), notRead: d.versions.length ? members.filter((m) => !read.has(m)).map((m) => who.get(m) ?? "Without a name").sort() : [] };
  });
  // A new version never replaces the file of the one before, and everybody has to read it again.
  app.post("/quality/documents/:id/versions", { ...publish, ...go }, async (req, reply) => {
    const { id } = idParam.parse(req.params), { tid: tenantId, sub } = staff(req), fields: Record<string, string> = {};
    let sent: { name: string; bytes: Buffer } | null = null;
    try { for await (const part of req.parts()) { if (part.type !== "file") { fields[part.fieldname] = String(part.value); continue; } if (sent) throw httpError(400, "Upload one file at a time"); sent = { name: part.filename, bytes: await part.toBuffer() }; } }
    catch (e) { throw (e as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE" ? httpError(413, `That file is larger than ${MAX_DOCUMENT_BYTES / 1_048_576} MB`) : e; }
    if (!sent?.bytes.length) throw httpError(400, "Choose a file to upload");
    const i = z.object({ changes: z.string().trim().max(1000).optional(), approvedByName: z.string().trim().max(120).optional() }).parse(fields), { name, bytes } = sent;
    if (sniffMime(bytes) !== "application/pdf") throw httpError(415, "Save the document as a PDF and upload that");
    const find = async (tx: TenantTx) => { const d = await tx.qualityDocument.findUnique({ where: { id } }); if (!d) throw httpError(404, "Document not found"); if (d.retiredAt) throw httpError(409, "This document is no longer in use"); return d; };
    await withTenant(db, tenantId, find);
    const storageKey = await store.put(tenantId, bytes).catch((err) => { req.log.error({ err }, "document storage"); throw httpError(503, "The file could not be stored just now. Try again in a minute."); });
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM hms.quality_documents WHERE id = ${id}::uuid FOR UPDATE`;
      const d = await find(tx), last = await tx.qualityDocumentVersion.findFirst({ where: { documentId: id }, orderBy: { version: "desc" }, select: { version: true } });
      const v = await tx.qualityDocumentVersion.create({ data: { tenantId, documentId: id, version: (last?.version ?? 0) + 1, changes: i.changes || null, approvedByName: i.approvedByName || null, fileName: name.replace(/[^\w.\- ()]/g, "_").slice(-100) || "document.pdf", mimeType: "application/pdf", sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), storageKey, createdBy: sub }, select: { id: true, version: true } });
      await audit(tx, req, "quality.document.version", "quality_document", id, { code: d.code, version: v.version });
      return v;
    }));
  });
  /** The file of the version in force; earlier ones and retired documents only for whoever keeps them. */
  const versionFor = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const v = await tx.qualityDocumentVersion.findUnique({ where: { id }, include: { document: { include: { versions: { orderBy: { version: "desc" }, take: 1, select: { id: true } } } } } });
    const inForce = !!v && !v.document.retiredAt && v.document.versions[0]!.id === id;
    if (!v || (!inForce && !hasPermission(req, "quality:documents"))) throw httpError(404, "Document not found, or a newer version is in force");
    return { v, inForce };
  };
  app.get("/quality/document-versions/:id/file", all, async (req, reply) => {
    const { id } = idParam.parse(req.params), { v } = await withTenant(db, staff(req).tid, (tx) => versionFor(tx, req, id));
    const bytes = await store.get(v.storageKey).catch(() => { throw httpError(410, "The stored file is missing or unreadable. Contact support."); });
    return sendPdf(reply, `${v.document.code.replace(/[^\w-]/g, "_")}-v${v.version}`, bytes);
  });
  app.post("/quality/document-versions/:id/read", { ...all, ...go }, async (req) => {
    const { id } = idParam.parse(req.params), { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const { inForce } = await versionFor(tx, req, id);
      if (!inForce) throw httpError(409, "A newer version is in force. Read that one.");
      await tx.qualityDocumentRead.createMany({ data: [{ tenantId, versionId: id, identityId: sub }], skipDuplicates: true });
      return { readAt: (await tx.qualityDocumentRead.findUniqueOrThrow({ where: { tenantId_versionId_identityId: { tenantId, versionId: id, identityId: sub } } })).readAt };
    });
  });

  // ── audits and committee meetings ──
  app.get("/quality/meetings", read, async (req) => {
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.qualityMeeting.findMany({ where: { ...inScope(req), ...olderThan(z.object({ before: beforeParam }).parse(req.query).before) }, include: { actions: { include: { task: true }, orderBy: { createdAt: "asc" } } }, orderBy: NEWEST_FIRST, take: 100 }));
    const who = await namesOf(db, rows.flatMap((r) => [r.createdBy, ...r.actions.map((a) => a.task.assignedTo)]));
    return rows.map(({ tenantId: _t, createdBy, actions, ...r }) => ({ ...r, heldOn: r.heldOn.toISOString().slice(0, 10), createdByName: who.get(createdBy) ?? null, actions: actions.map(taskView((x) => (x ? who.get(x) ?? null : null))) }));
  });
  app.post("/quality/meetings", { ...write, ...normal }, async (req, reply) => {
    const { heldOn, present, ...i } = qualityMeetingInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const m = await tx.qualityMeeting.create({ data: { ...i, tenantId, branchId: req.access!.branchId, heldOn: toDate(heldOn)!, present: present || null, createdBy: sub } });
      await audit(tx, req, "quality.meeting.create", "quality_meeting", m.id, { kind: m.kind, title: m.title });
      return { id: m.id };
    }));
  });
  app.post("/quality/meetings/:id/actions", { ...write, ...go }, async (req, reply) => {
    const { id } = idParam.parse(req.params), a = qualityActionInput.parse(req.body);
    await mustBeStaff(db, staff(req).tid, a.assignedTo);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const m = await tx.qualityMeeting.findFirst({ where: { id, ...inScope(req) } });
      if (!m) throw httpError(404, "Not found");
      const r = await makeAction(tx, req, a, { meetingId: id }, m.kind === "AUDIT" ? `the audit “${m.title}”` : `the meeting “${m.title}”`, m.branchId);
      return { id: r.id, taskId: r.taskId };
    }));
  });
}
