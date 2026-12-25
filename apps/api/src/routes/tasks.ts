import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { taskInput, taskPatch } from "@hms/contracts";
import { withTenant, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { effectivePlan, readOnlyReason } from "@hms/billing-core";
import { dueOn } from "../billing";
import { hasPermission, inScope, may, need, seesResults } from "../authz";
import { companyDue } from "../credits";
import { featureGate, tenantInfo } from "../gates";
import { istDateOf } from "../booking";
import { staff, staffGuard, todayIst } from "../guards";
import { inUse } from "../patients";
import { schemeSteps } from "../schemes";
import { openLabOrders } from "../lab";
import { wardInbox } from "../wardInbox";
import { alertScope, findAlerts, labInbox, valueText } from "../labAlerts";
import { moduleInbox } from "../moduleInbox";
import { imagingInbox, seesFindings } from "../imaging";
import { pageOf, pageParams } from "../paging";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const DAY = 86_400_000;
const rupees = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** A date kept without a time, as people write it: 24 Dec 2026. */
const dayWords = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export interface Suggestion { key: string; kind: string; title: string; detail: string; href: string; patientId?: string; priority: "NORMAL" | "HIGH" | "URGENT" }

/** Things that need doing, found in the data itself: follow-ups, unpaid bills, slow lab results, expiring cards, missed visits. */
async function findSuggestions(tx: TenantTx, branchIds: string[], can: (p: string) => boolean, labAlerts: Parameters<typeof findAlerts>[1]): Promise<Suggestion[]> {
  const out: Suggestion[] = [];
  const now = new Date();
  if (can("clinical:read")) {
    const from = new Date(now.getTime() - 7 * DAY), to = new Date(now.getTime() + 3 * DAY);
    const due = await tx.consultation.findMany({ where: { completedAt: { not: null }, followUpOn: { gte: from, lte: to }, appointment: { branchId: { in: branchIds } } }, include: { patient: { select: { id: true, fullName: true, phone: true } } }, orderBy: { followUpOn: "asc" }, take: 30 });
    for (const c of due) {
      if (await tx.appointment.count({ where: { patientId: c.patientId, scheduledAt: { gt: c.completedAt! }, status: { in: ["SCHEDULED", "CHECKED_IN", "IN_PROGRESS"] } } })) continue;
      out.push({ key: `followup:${c.id}`, kind: "FOLLOW_UP", title: `Follow-up due: ${c.patient.fullName}`, detail: `Doctor asked for a visit on ${dayWords(c.followUpOn!)}${c.patient.phone ? `. Call ${c.patient.phone}.` : ""}`, href: `/patients/${c.patientId}`, patientId: c.patientId, priority: "NORMAL" });
    }
    const missed = await tx.appointment.findMany({ where: { branchId: { in: branchIds }, status: "NO_SHOW", scheduledAt: { gte: new Date(now.getTime() - 3 * DAY) } }, include: { patient: { select: { id: true, fullName: true, phone: true } } }, take: 20 });
    for (const a of missed) out.push({ key: `noshow:${a.id}`, kind: "NO_SHOW", title: `Missed visit: ${a.patient.fullName}`, detail: `Did not come on ${istDateOf(a.scheduledAt)}. Offer a new slot.`, href: `/patients/${a.patientId}`, patientId: a.patientId, priority: "NORMAL" });
  }
  if (can("billing:read")) {
    // The two statuses stand in the query itself, because the small index on unpaid bills is used only then.
    const biggest = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.invoices WHERE branch_id = ANY (${branchIds}::uuid[]) AND status IN ('UNPAID', 'PARTIAL') AND patient_id IS NOT NULL AND created_at < ${new Date(now.getTime() - 3 * DAY)} ORDER BY total_paise DESC LIMIT 15`;
    const unpaid = await tx.invoice.findMany({ where: { id: { in: biggest.map((b) => b.id) } }, include: { patient: { select: { id: true, fullName: true, phone: true } } }, orderBy: { totalPaise: "desc" } });
    const company = await companyDue(tx, unpaid.map((i) => i.id));
    for (const i of unpaid) {
      const due = dueOn(i) - (company.get(i.id) ?? 0); // a company's part is asked of the company
      if (due > 0) out.push({ key: `bill:${i.id}`, kind: "COLLECT", title: `Collect ${rupees(due)} from ${i.patient?.fullName ?? "customer"}`, detail: `Bill ${i.invoiceNo} has been open for ${Math.floor((now.getTime() - i.createdAt.getTime()) / DAY)} days.`, href: `/billing`, patientId: i.patientId ?? undefined, priority: due >= 500_000 ? "HIGH" : "NORMAL" });
    }
  }
  if (can("lab:read")) {
    const critical = await findAlerts(tx, { AND: [labAlerts, { status: "OPEN", kind: "CRITICAL" }] }, 30);
    // Making a task of it never closes the alert: that takes an acknowledgement.
    for (const a of critical) out.unshift({ key: `lab-critical:${a.id}`, kind: "LAB_CRITICAL", title: `Critical ${a.item.testName} ${valueText(a.result)}: ${a.patient.fullName}`, detail: `On ${a.order.orderNo}. No doctor has acknowledged it yet.`, href: "/lab?tab=alerts", patientId: a.patientId, priority: "URGENT" });
    const slow = await tx.labOrder.findMany({ where: { id: { in: (await openLabOrders(tx, branchIds, ["ORDERED", "COLLECTED"], { limit: 15, before: { at: new Date(now.getTime() - DAY) }, oldestFirst: true })).map((o) => o.id) } }, include: { patient: { select: { fullName: true } } } });
    for (const o of slow) out.push({ key: `lab:${o.id}`, kind: "LAB", title: `Lab result pending: ${o.orderNo}`, detail: `${o.patient.fullName}'s order is over a day old and not resulted.`, href: `/lab`, patientId: o.patientId, priority: "HIGH" });
  }
  if (can("insurance:read")) {
    const today = new Date(new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10));
    // A query already has its own task. This brings back one that is late even if that task was closed or put aside.
    const late = await tx.claimQuery.findMany({ where: { answeredAt: null, dueOn: { lt: today }, claim: { branchId: { in: branchIds } } }, include: { claim: { select: { id: true, claimNo: true, patientId: true, payer: { select: { name: true } }, patient: { select: { fullName: true } } } } }, orderBy: { dueOn: "asc" }, take: 20 });
    for (const q of late) out.push({ key: `claim-query:${q.id}`, kind: "CLAIM_QUERY", title: `Late reply to ${q.claim.payer.name}: ${q.claim.claimNo}`, detail: `${q.claim.patient.fullName}. Was due ${dayWords(q.dueOn!)}: ${q.question.slice(0, 120)}`, href: `/insurance/claims/${q.claim.id}`, patientId: q.claim.patientId, priority: "HIGH" });
  }
  if (can("insurance:read")) {
    const open = await tx.claim.findMany({ where: { branchId: { in: branchIds }, payer: { kind: "GOVERNMENT" }, status: { in: ["DRAFT", "PREAUTH_APPROVED"] }, submittedAt: null, admission: { dischargedAt: { not: null } } }, include: { payer: true, admission: { select: { admittedAt: true, dischargedAt: true } }, patient: { select: { fullName: true } } }, orderBy: { createdAt: "asc" }, take: 200 });
    for (const c of open) {
      const due = schemeSteps(c).find((x) => x.key === "SENT")?.dueAt;
      if (due && due.getTime() - now.getTime() < 3 * DAY) out.push({ key: `scheme:${c.id}`, kind: "CLAIM_QUERY", title: `Send claim ${c.claimNo} to ${c.payer.name}`, detail: `${c.patient.fullName}. ${due < now ? "The scheme's time was over on" : "The scheme's time ends on"} ${istDateOf(due)}.`, href: `/insurance/claims/${c.id}`, patientId: c.patientId, priority: due < now ? "URGENT" : "HIGH" });
    }
  }
  if (can("radiology:read")) {
    const slow = await tx.imagingOrder.findMany({ where: { branchId: { in: branchIds }, status: { in: ["PERFORMED", "REPORTED"] }, performedAt: { lt: new Date(now.getTime() - DAY) } }, include: { patient: { select: { fullName: true } } }, orderBy: { performedAt: "asc" }, take: 15 });
    for (const o of slow) out.push({ key: `scan:${o.id}`, kind: "SCAN", title: `Scan report pending: ${o.accessionNo}`, detail: `${o.patient.fullName}'s ${o.studyName} was done over a day ago and the report is not released.`, href: `/radiology?order=${o.id}`, patientId: o.patientId, priority: "HIGH" });
  }
  if (can("records:manage")) {
    const requests = await tx.recordRelease.findMany({ where: { branchId: { in: branchIds }, status: "REQUESTED", dueAt: { lt: new Date(now.getTime() + DAY) } }, orderBy: { dueAt: "asc" }, take: 15 });
    for (const r of requests) out.push({ key: `release:${r.id}`, kind: "RECORDS", title: `Copies of records due: ${r.requestNo}`, detail: r.dueAt < now ? "The 72 hours are over." : "Less than a day is left of the 72 hours.", href: "/records?tab=copies", patientId: r.patientId, priority: r.dueAt < now ? "URGENT" : "HIGH" });
  }
  if (can("equipment:write")) {
    const today = new Date(new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10));
    const late = await tx.assetSchedule.findMany({ where: { active: true, nextDue: { lt: today }, asset: { branchId: { in: branchIds }, status: { not: "CONDEMNED" } }, assetWorkOrders: { none: { status: { in: ["OPEN", "IN_PROGRESS", "WAITING_PART"] } } } }, include: { asset: { select: { assetNo: true, name: true } } }, orderBy: { nextDue: "asc" }, take: 20 });
    for (const s of late) out.push({ key: `equipment:${s.id}`, kind: "EQUIPMENT", title: `${s.title}: ${s.asset.name}`, detail: `${s.asset.assetNo}. Was due ${s.nextDue.toISOString().slice(0, 10)}.`, href: "/equipment?tab=due", priority: "HIGH" });
  }
  if (can("cards:read")) {
    const ending = await tx.cardSubscription.findMany({ where: { endsAt: { gt: now, lt: new Date(now.getTime() + 14 * DAY) } }, include: { card: { include: { owner: { select: { id: true, fullName: true, phone: true } } } } }, take: 20 });
    for (const s of ending) {
      if (await tx.cardSubscription.count({ where: { cardId: s.cardId, endsAt: { gt: s.endsAt } } })) continue; // already renewed
      out.push({ key: `card:${s.id}`, kind: "RENEWAL", title: `Health card renewal: ${s.card.owner.fullName}`, detail: `Plan ends ${istDateOf(s.endsAt)}. Renewals are free of the card fee.`, href: `/cards`, patientId: s.card.owner.id, priority: "NORMAL" });
    }
  }
  return out;
}

export default async function taskRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  // The bell also carries critical results, so it does not go dark when a hospital's plan has no task list.
  const gate = featureGate(db, "tasks");
  app.addHook("preHandler", async (req, reply) => (req.routeOptions.url === "/inbox" ? undefined : gate(req, reply)));
  const can = (req: Parameters<typeof hasPermission>[0]) => (p: string) => hasPermission(req, p);

  // People a task can be handed to: everyone on the staff, shown by name and role.
  app.get("/staff-directory", { preHandler: staffGuard() }, async (req) => {
    const rows = await db.tenantMembership.findMany({ where: { tenantId: staff(req).tid }, include: { identity: { select: { id: true, fullName: true } } } });
    const by = new Map<string, { id: string; name: string | null; roles: string[] }>();
    for (const r of rows) { const e = by.get(r.identityId) ?? { id: r.identityId, name: r.displayName ?? r.identity.fullName, roles: [] }; e.roles.push(r.role); by.set(r.identityId, e); }
    return [...by.values()].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  });

  app.get("/tasks", { preHandler: staffGuard() }, async (req) => {
    const q = z.object({ scope: z.enum(["mine", "all", "created"]).default("mine"), status: z.enum(["OPEN", "DONE", "CANCELLED", "ALL"]).default("OPEN"), patientId: z.string().uuid().optional(), ...pageParams }).parse(req.query);
    if (q.scope === "all") await need(req, "tasks:manage");
    const me = staff(req).sub;
    const where: Prisma.TaskWhereInput = { ...(q.status === "ALL" ? {} : { status: q.status }), ...(q.patientId ? { patientId: q.patientId } : {}), ...(q.scope === "mine" ? { assignedTo: me } : q.scope === "created" ? { createdBy: me } : {}), OR: [{ branchId: null }, { branchId: { in: req.access!.branchIds } }] };
    const { rows, total, overdue } = await withTenant(db, staff(req).tid, async (tx) => ({
      rows: await tx.task.findMany({
        where,
        include: { patient: { select: { id: true, fullName: true, patientNo: true } } },
        orderBy: [{ status: "asc" }, { dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 200 }),
      }),
      // Counted over the whole list, not only the page on screen.
      total: q.page ? await tx.task.count({ where }) : 0,
      overdue: q.page ? await tx.task.count({ where: { AND: [where, { status: "OPEN", dueAt: { lt: new Date() } }] } }) : 0,
    }));
    const names = new Map((await db.identity.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.assignedTo, r.createdBy]).filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
    const out = rows.map((r) => ({ ...r, assigneeName: r.assignedTo ? names.get(r.assignedTo) ?? null : null, creatorName: names.get(r.createdBy) ?? null, overdue: r.status === "OPEN" && !!r.dueAt && r.dueAt < new Date() }));
    return q.page ? { rows: out, total, overdue } : out;
  });

  app.post("/tasks", { config: { care: "normal" }, preHandler: staffGuard() }, async (req, reply) => {
    const input = taskInput.parse(req.body);
    const tenantId = staff(req).tid;
    const t = await tenantInfo(db, tenantId);
    const why = readOnlyReason(t, t.suspendedReason);
    if (why) throw httpError(402, why);
    const assignee = input.assignedTo === undefined ? staff(req).sub : input.assignedTo;
    if (assignee !== staff(req).sub) await need(req, "tasks:manage");
    if (input.patientId) await need(req, "patients:read");
    if (input.dueAt && input.dueAt.getTime() < Date.now() - DAY) throw httpError(400, "The due date has already passed");
    const task = await withTenant(db, tenantId, async (tx) => {
      if (assignee && (await db.tenantMembership.count({ where: { tenantId, identityId: assignee } })) === 0) throw httpError(404, "That person is not on your staff");
      if (input.patientId && !(await tx.patient.findFirst({ where: { id: input.patientId, ...inUse } }))) throw httpError(404, "Patient not found");
      return tx.task.create({ data: { tenantId, branchId: req.access!.branchId, title: input.title, details: input.details, priority: input.priority, dueAt: input.dueAt ?? null, assignedTo: assignee, patientId: input.patientId ?? null, createdBy: staff(req).sub } });
    });
    return reply.code(201).send(task);
  });

  app.patch("/tasks/:id", { config: { care: "continue" }, preHandler: staffGuard() }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = taskPatch.parse(req.body);
    const tenantId = staff(req).tid;
    const me = staff(req).sub;
    return withTenant(db, tenantId, async (tx) => {
      // One's own task opens from any branch; other people's only from the branch on screen.
      const t = await tx.task.findFirst({ where: { id, OR: [{ assignedTo: me }, { createdBy: me }, { branchId: null }, inScope(req)] } });
      if (!t) throw httpError(404, "Task not found");
      const manager = may(req, "tasks:manage");
      const mine = t.assignedTo === me || t.createdBy === me;
      if (!manager && !mine) throw httpError(403, "This task is not yours");
      const onlyStatus = Object.keys(input).every((k) => k === "status");
      if (!manager && !onlyStatus && t.createdBy !== me) throw httpError(403, "You can mark this task done, but only its creator or a task manager can edit it");
      if (input.assignedTo !== undefined && input.assignedTo !== t.assignedTo) {
        if (input.assignedTo !== me) await need(req, "tasks:manage");
        if (input.assignedTo && (await db.tenantMembership.count({ where: { tenantId, identityId: input.assignedTo } })) === 0) throw httpError(404, "That person is not on your staff");
      }
      const done = input.status === "DONE" && t.status !== "DONE";
      const reopen = input.status === "OPEN" && t.status !== "OPEN";
      return tx.task.update({
        where: { id },
        data: { ...input, ...(done ? { completedAt: new Date(), completedBy: me } : {}), ...(reopen ? { completedAt: null, completedBy: null } : {}), ...(input.status === "CANCELLED" ? { completedAt: null, completedBy: null } : {}) },
      });
    });
  });

  app.get("/tasks/suggestions", { preHandler: staffGuard("tasks:manage") }, async (req) => {
    return withTenant(db, staff(req).tid, async (tx) => {
      const all = await findSuggestions(tx, req.access!.branchIds, can(req), alertScope(req));
      const existing = await tx.task.findMany({ where: { createdAt: { gte: new Date(Date.now() - 14 * DAY) } }, select: { title: true, patientId: true } });
      return all.filter((s) => !existing.some((e) => e.title === s.title && e.patientId === (s.patientId ?? null)));
    });
  });

  // ── the bell: things that need attention right now, with how urgent they are ──
  app.get("/inbox", { preHandler: staffGuard() }, async (req) => {
    const ids = req.access!.branchIds;
    const me = staff(req).sub;
    const tenantId = staff(req).tid;
    const alerts: { key: string; severity: "critical" | "warning" | "info"; title: string; detail: string; href: string; count?: number }[] = [];
    await withTenant(db, tenantId, async (tx) => {
      if (hasPermission(req, "appointments:read")) {
        const waiting = await tx.teleSession.count({ where: { status: "WAITING", patientJoinedAt: { not: null }, appointment: { branchId: { in: ids } } } });
        if (waiting) alerts.push({ key: "tele-waiting", severity: "critical", title: `${waiting} patient${waiting > 1 ? "s" : ""} waiting in the video room`, detail: "Open the tele-consultation desk to start the call.", href: "/consultations", count: waiting });
      }
      if (hasPermission(req, "ipd:read") && hasPermission(req, "clinical:read")) alerts.push(...(await wardInbox(tx, req)));
      if (seesResults(req)) alerts.push(...(await labInbox(tx, req)));
      if (seesFindings(req)) alerts.push(...(await imagingInbox(tx, req)));
      if (hasPermission(req, "pharmacy:read")) {
        const [s] = await tx.$queryRaw<{ low: bigint; expired: bigint }[]>`
          SELECT (SELECT count(*) FROM hms.medicines m LEFT JOIN (SELECT medicine_id, sum(qty_on_hand) AS qty FROM hms.stock_batches WHERE qty_on_hand > 0 AND branch_id = ANY(${ids}::uuid[]) AND expiry_date > ${todayIst()}::date GROUP BY 1) b ON b.medicine_id = m.id WHERE m.active AND COALESCE(b.qty, 0) <= m.reorder_level) AS low,
                 (SELECT count(*) FROM hms.stock_batches WHERE branch_id = ANY(${ids}::uuid[]) AND qty_on_hand > 0 AND expiry_date <= ${todayIst()}::date) AS expired`;
        if (Number(s?.expired)) alerts.push({ key: "stock-expired", severity: "critical", title: `${s!.expired} expired batch${Number(s!.expired) > 1 ? "es" : ""} still on the shelf`, detail: "Remove and write them off.", href: "/pharmacy/inventory?view=alerts", count: Number(s!.expired) });
        if (Number(s?.low)) alerts.push({ key: "stock-low", severity: "warning", title: `${s!.low} medicine${Number(s!.low) > 1 ? "s" : ""} low on stock`, detail: "At or below the reorder level.", href: "/pharmacy/purchases", count: Number(s!.low) });
      }
      if (hasPermission(req, "insurance:read")) {
        const late = await tx.claimQuery.count({ where: { answeredAt: null, dueOn: { lt: new Date(new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)) }, claim: { branchId: { in: ids } } } });
        if (late) alerts.push({ key: "claim-queries", severity: "warning", title: `${late} insurer quer${late > 1 ? "ies are" : "y is"} past the reply date`, detail: "A claim can be closed by the insurer if it is not answered.", href: "/insurance?stage=queries", count: late });
      }
      alerts.push(...(await moduleInbox(tx, req)));
      const overdue = await tx.task.count({ where: { status: "OPEN", assignedTo: me, dueAt: { lt: new Date() } } });
      if (overdue) alerts.push({ key: "tasks-overdue", severity: "warning", title: `${overdue} overdue task${overdue > 1 ? "s" : ""}`, detail: "Assigned to you and past their due time.", href: "/tasks", count: overdue });
      const todo = await tx.task.count({ where: { status: "OPEN", assignedTo: me } });
      if (todo && !overdue) alerts.push({ key: "tasks-open", severity: "info", title: `${todo} open task${todo > 1 ? "s" : ""}`, detail: "Waiting for you.", href: "/tasks", count: todo });
      if (hasPermission(req, "billing:read")) {
        const [o] = await tx.$queryRaw<{ n: bigint; due: bigint }[]>`SELECT count(*) AS n, COALESCE(sum(total_paise - credited_paise - paid_paise), 0) AS due FROM hms.invoices WHERE branch_id = ANY(${ids}::uuid[]) AND status IN ('UNPAID', 'PARTIAL') AND created_at < now() - interval '7 days'`;
        if (Number(o?.n)) alerts.push({ key: "bills-overdue", severity: "info", title: `${o!.n} bill${Number(o!.n) > 1 ? "s" : ""} unpaid for over a week`, detail: `${rupees(Number(o!.due))} outstanding.`, href: "/billing", count: Number(o!.n) });
        const online = await tx.unmatchedPayment.aggregate({ where: { branchId: { in: ids }, status: "OPEN" }, _count: { _all: true }, _sum: { amountPaise: true } });
        if (online._count._all) alerts.push({ key: "money-unmatched", severity: "warning", title: `${rupees(online._sum.amountPaise ?? 0)} received online without a bill to match`, detail: "Use it on a bill, keep it as a deposit, or send it back.", href: "/billing?tab=unmatched", count: online._count._all });
        const stays = await tx.admission.count({ where: { branchId: { in: ids }, billStatus: "PENDING" } });
        if (stays) alerts.push({ key: "stays-unbilled", severity: "warning", title: `${stays} discharged patient${stays > 1 ? "s" : ""} without a final bill`, detail: "Raise it from the list of care not billed.", href: "/billing?tab=unbilled", count: stays });
      }
      if (hasPermission(req, "billing:discount_approve")) {
        const asks = await tx.discountApproval.count({ where: { branchId: { in: ids }, status: "PENDING", expiresAt: { gt: new Date() }, requestedBy: { not: me } } });
        if (asks) alerts.push({ key: "discount-asks", severity: "critical", title: `${asks} discount${asks > 1 ? "s" : ""} waiting for your approval`, detail: "Someone is at the desk now.", href: "/billing?tab=discounts", count: asks });
      }
    });
    if (hasPermission(req, "patients:write")) {
      const n = await withTenant(db, tenantId, (tx) => tx.patientRequest.count({ where: { status: "OPEN" } }));
      if (n) alerts.push({ key: "patient-requests", severity: "warning", title: `${n} request${n > 1 ? "s" : ""} from patients`, detail: "Sent from the patient app. They are waiting for an answer.", href: "/patient-requests", count: n });
    }
    if (hasPermission(req, "subscription:manage") || hasPermission(req, "team:manage")) {
      const t = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
      const due = await db.platformInvoice.findFirst({ where: { tenantId, status: "DUE" }, orderBy: { dueDate: "asc" } });
      if (due) alerts.push({ key: "platform-due", severity: due.dueDate < new Date() ? "critical" : "warning", title: `Swasthya invoice ${due.invoiceNo} is due`, detail: `${rupees(due.totalPaise)} by ${due.dueDate.toISOString().slice(0, 10)}.`, href: "/settings?tab=subscription" });
      if (t.status === "TRIAL" && t.trialEndsAt) {
        const days = Math.ceil((t.trialEndsAt.getTime() - Date.now()) / DAY);
        if (days <= 7) alerts.push({ key: "trial", severity: days <= 2 ? "critical" : "warning", title: `Free trial ends in ${Math.max(0, days)} day${days === 1 ? "" : "s"}`, detail: `You will be on the ${effectivePlan({ ...t, status: "ACTIVE" })} plan afterwards.`, href: "/settings?tab=subscription" });
      }
    }
    const order = { critical: 0, warning: 1, info: 2 } as const;
    alerts.sort((a, b) => order[a.severity] - order[b.severity]);
    return { alerts, count: alerts.filter((a) => a.severity !== "info").length };
  });
}
