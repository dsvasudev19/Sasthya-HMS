import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withTenant, type PrismaClient } from "@hms/db";
import { hasPermission, inScope, need, seesResults } from "../authz";
import { effectivePlan, seatLimit } from "@hms/billing-core";
import { featureGate, featuresOf, tenantInfo } from "../gates";
import { dayRange, staff, staffGuard, todayIst } from "../guards";
import { istDay } from "../billing";
import { MOVES } from "../money";
import { byDoctor, bySource, duesNow, periodMoney, periodVisits } from "../summary";
import { httpError } from "../util";

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const DAY = 86_400_000;
const addDays = (date: string, n: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
const num = (v: bigint | number | null | undefined) => Number(v ?? 0);

/** Numbers for the dashboard and the reports page. Money is only included for people who may see billing. */
export default async function analyticsRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  // ── the dashboard: today at a glance ──
  app.get("/analytics/overview", { preHandler: staffGuard() }, async (req) => {
    const { part } = z.object({ part: z.enum(["queue"]).optional() }).parse(req.query);
    const ids = req.access!.branchIds;
    const today = todayIst();
    const t = dayRange(today), y = dayRange(addDays(today, -1));
    // A waiting-room screen asks every few seconds, all day, and shows only who is next: it gets that and nothing else, those with the doctor and those waiting first.
    if (part === "queue") {
      await need(req, "appointments:read");
      return withTenant(db, staff(req).tid, async (tx) => {
        const now = (status: ("SCHEDULED" | "CHECKED_IN" | "IN_PROGRESS")[], take: number) => tx.appointment.findMany({
          where: { ...inScope(req), scheduledAt: { gte: t.from, lt: t.to }, status: { in: status } }, orderBy: [{ scheduledAt: "asc" }], take,
          select: { id: true, tokenNo: true, status: true, channel: true, scheduledAt: true, patient: { select: { id: true, fullName: true, patientNo: true } }, doctor: { select: { id: true, fullName: true } } },
        });
        const n = await tx.appointment.groupBy({ by: ["status"], where: { ...inScope(req), scheduledAt: { gte: t.from, lt: t.to } }, _count: { _all: true } });
        const of = (...st: string[]) => n.filter((r) => !st.length || st.includes(r.status)).reduce((a, r) => a + r._count._all, 0);
        return { date: today, visits: { total: of(), waiting: of("CHECKED_IN"), inConsultation: of("IN_PROGRESS"), completed: of("COMPLETED") }, queue: [...(await now(["IN_PROGRESS", "CHECKED_IN"], 200)), ...(await now(["SCHEDULED"], 60))] };
      });
    }
    const money = hasPermission(req, "billing:read");
    const clinical = hasPermission(req, "appointments:read");
    const pharmacy = hasPermission(req, "pharmacy:read");
    const lab = hasPermission(req, "lab:read");
    return withTenant(db, staff(req).tid, async (tx) => {
      const out: Record<string, unknown> = { date: today, branchViewing: req.access!.viewingAll ? "all" : req.access!.branchCode };

      if (clinical) {
        const rows = await tx.appointment.groupBy({ by: ["status", "channel"], where: { ...inScope(req), scheduledAt: { gte: t.from, lt: t.to } }, _count: { _all: true } });
        const by = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).reduce((a, r) => a + r._count._all, 0);
        const yest = await tx.appointment.count({ where: { ...inScope(req), scheduledAt: { gte: y.from, lt: y.to }, status: { not: "CANCELLED" } } });
        const live = await tx.appointment.findMany({
          where: { ...inScope(req), scheduledAt: { gte: t.from, lt: t.to }, status: { in: ["SCHEDULED", "CHECKED_IN", "IN_PROGRESS"] } },
          include: { patient: { select: { id: true, fullName: true, patientNo: true, dateOfBirth: true, dobEstimated: true } }, doctor: { select: { id: true, fullName: true } }, tele: { select: { status: true, patientJoinedAt: true } } },
          orderBy: [{ scheduledAt: "asc" }], take: 60,
        });
        out["visits"] = {
          total: by(() => true), cancelled: by((r) => r.status === "CANCELLED" || r.status === "NO_SHOW"), completed: by((r) => r.status === "COMPLETED"),
          waiting: by((r) => r.status === "CHECKED_IN"), inConsultation: by((r) => r.status === "IN_PROGRESS"), scheduled: by((r) => r.status === "SCHEDULED"),
          tele: by((r) => r.channel === "TELE" && r.status !== "CANCELLED"), yesterday: yest,
          teleWaiting: live.filter((a) => a.channel === "TELE" && a.tele?.patientJoinedAt && a.tele.status === "WAITING").length,
        };
        out["queue"] = live;
        const week = await tx.$queryRaw<{ day: string; n: bigint }[]>`
          SELECT to_char((scheduled_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day, count(*) AS n FROM hms.appointments
          WHERE branch_id = ANY(${ids}::uuid[]) AND status <> 'CANCELLED' AND scheduled_at >= ${istDay(addDays(today, -6)).from} AND scheduled_at < ${t.to} GROUP BY 1 ORDER BY 1`;
        out["visitsWeek"] = Array.from({ length: 7 }, (_, i) => { const d = addDays(today, i - 6); return { day: d, n: num(week.find((w) => w.day === d)?.n) }; });
        out["newPatientsToday"] = await tx.patient.count({ where: { createdAt: { gte: t.from, lt: t.to } } });
        out["totalPatients"] = await tx.patient.count({ where: { mergedIntoId: null } });
      }

      if (money) {
        // Money by the day it counts for, deposits included and a deposit's later use left out (MOVES in ../money).
        const days = await tx.$queryRaw<{ day: string; v: bigint }[]>`
          SELECT to_char(business_date, 'YYYY-MM-DD') AS day, sum(amount) AS v FROM ${MOVES} m
          WHERE branch_id = ANY(${ids}::uuid[]) AND kind IN ('BILL', 'DEPOSIT', 'CHEQUE_RETURNED') AND business_date BETWEEN ${addDays(today, -6)}::date AND ${today}::date GROUP BY 1 ORDER BY 1`;
        const on = (d: string) => num(days.find((w) => w.day === d)?.v);
        const [b] = await tx.$queryRaw<{ billed: bigint; n: bigint }[]>`SELECT COALESCE(sum(total_paise), 0) AS billed, count(*) AS n FROM hms.invoices WHERE branch_id = ANY(${ids}::uuid[]) AND status <> 'VOID' AND created_at >= ${t.from} AND created_at < ${t.to}`;
        const [o] = await tx.$queryRaw<{ due: bigint; n: bigint }[]>`SELECT COALESCE(sum(total_paise - credited_paise - paid_paise), 0) AS due, count(*) AS n FROM hms.invoices WHERE branch_id = ANY(${ids}::uuid[]) AND status IN ('UNPAID', 'PARTIAL')`;
        out["money"] = { collectedPaise: on(today), collectedYesterdayPaise: on(addDays(today, -1)), billedPaise: num(b?.billed), bills: num(b?.n), outstandingPaise: num(o?.due), unpaidBills: num(o?.n) };
        out["collectionsWeek"] = Array.from({ length: 7 }, (_, i) => { const d = addDays(today, i - 6); return { day: d, paise: on(d) }; });
      }

      const attention: Record<string, number> = {};
      if (lab) {
        const [l] = await tx.$queryRaw<{ waiting: number; release: number }[]>`SELECT (count(*) FILTER (WHERE status <> 'RESULTED'))::int AS waiting, (count(*) FILTER (WHERE status = 'RESULTED'))::int AS release FROM hms.lab_orders WHERE branch_id = ANY(${ids}::uuid[]) AND status IN ('ORDERED', 'COLLECTED', 'RESULTED')`;
        attention["labAwaitingResult"] = l?.waiting ?? 0; attention["labToRelease"] = l?.release ?? 0;
        if (seesResults(req)) attention["criticalResults"] = await tx.labResultAlert.count({ where: { ...inScope(req), kind: "CRITICAL", status: "OPEN" } });
      }
      if (pharmacy) {
        const [s] = await tx.$queryRaw<{ low: bigint; soon: bigint; expired: bigint }[]>`
          SELECT (SELECT count(*) FROM hms.medicines m LEFT JOIN (SELECT medicine_id, sum(qty_on_hand) AS qty FROM hms.stock_batches WHERE qty_on_hand > 0 AND branch_id = ANY(${ids}::uuid[]) AND expiry_date > ${today}::date GROUP BY 1) b ON b.medicine_id = m.id WHERE m.active AND COALESCE(b.qty, 0) <= m.reorder_level) AS low,
                 (SELECT count(*) FROM hms.stock_batches WHERE branch_id = ANY(${ids}::uuid[]) AND qty_on_hand > 0 AND expiry_date > ${today}::date AND expiry_date <= ${addDays(today, 60)}::date) AS soon,
                 (SELECT count(*) FROM hms.stock_batches WHERE branch_id = ANY(${ids}::uuid[]) AND qty_on_hand > 0 AND expiry_date <= ${today}::date) AS expired`;
        attention["lowStock"] = num(s?.low); attention["expiringSoon"] = num(s?.soon); attention["expiredStock"] = num(s?.expired);
      }
      attention["openTasks"] = await tx.task.count({ where: { status: "OPEN", assignedTo: staff(req).sub } });
      attention["overdueTasks"] = await tx.task.count({ where: { status: "OPEN", assignedTo: staff(req).sub, dueAt: { lt: new Date() } } });
      out["attention"] = attention;
      return out;
    });
  });

  // ── the organization admin's own view: people, access and how the organization is doing ──
  // Figures of a branch are for people who work there: someone kept to some branches is shown those only.
  app.get("/analytics/organization", { preHandler: staffGuard("team:manage") }, async (req) => {
    const q = z.object({ from: ymd.optional(), to: ymd.optional() }).parse(req.query), to = q.to ?? todayIst(), from = q.from ?? addDays(to, -29);
    if (from > to || (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / DAY > 400) throw httpError(400, "Choose a range of up to 13 months, ending after it starts");
    const money = hasPermission(req, "billing:read");
    const tid = staff(req).tid;
    const week = new Date(Date.now() - 7 * DAY), month = new Date(Date.now() - 30 * DAY);
    const members = await db.tenantMembership.findMany({ where: { tenantId: tid }, include: { identity: { select: { id: true, fullName: true, phone: true, email: true } } } });
    const people = [...new Set(members.map((m) => m.identityId))];
    const sessions = await db.refreshToken.groupBy({ by: ["identityId"], where: { tenantId: tid, kind: "staff", identityId: { in: people } }, _max: { createdAt: true } });
    const lastIn = new Map(sessions.map((x) => [x.identityId, x._max.createdAt]));
    const t = await tenantInfo(db, tid);
    const fails = await db.systemLog.count({ where: { tenantId: tid, level: "SECURITY", createdAt: { gte: week } } });
    const roles = await db.tenantRole.findMany({ where: { tenantId: tid }, orderBy: { createdAt: "asc" } });
    const policies = await db.tenantPolicy.findMany({ where: { tenantId: tid }, select: { enabled: true } });
    const out = await withTenant(db, tid, async (tx) => {
      const changes = await tx.auditLog.findMany({ where: { entity: "access", createdAt: { gte: month } }, orderBy: { createdAt: "desc" }, take: 8 });
      const branchRows = [];
      for (const b of req.access!.allowed) {
        const visits = await periodVisits(tx, [b.id], from, to), m = money ? await periodMoney(tx, [b.id], from, to) : null, owed = money ? await duesNow(tx, [b.id]) : null;
        branchRows.push({ id: b.id, code: b.code, name: b.name, visits: visits.booked, noShowPercent: visits.noShowPercent, bills: m?.bills ?? null, billedPaise: m?.billedPaise ?? null, collectedPaise: m ? m.receivedPaise - m.refundedPaise : null, duePaise: owed ? owed.patientsPaise + owed.companiesPaise : null });
      }
      const [active] = await tx.$queryRaw<{ n: bigint }[]>`SELECT count(DISTINCT actor_identity_id) AS n FROM hms.audit_logs WHERE created_at >= ${week} AND actor_identity_id IS NOT NULL`;
      return { changes, branchRows, active: num(active?.n) };
    });
    const who = new Map((await db.identity.findMany({ where: { id: { in: out.changes.map((c) => c.actorIdentityId).filter(Boolean) as string[] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
    const byRole = roles.map((r) => ({ key: r.key, name: r.name, system: r.isSystem, permissions: r.permissions.includes("*") ? "all" : r.permissions.length, people: members.filter((m) => m.role === r.key).length }));
    const idle = people.filter((id) => { const l = lastIn.get(id); return !l || l < month; });
    return {
      seats: { used: people.length, limit: seatLimit(effectivePlan(t), t.maxSeats) },
      people: { total: people.length, activeLast7d: out.active, neverSignedIn: people.filter((id) => !lastIn.has(id)).length, idle30d: idle.length,
        idleList: idle.slice(0, 8).map((id) => { const m = members.find((x) => x.identityId === id)!; return { id, name: m.identity.fullName, phone: m.identity.phone ? `••••${m.identity.phone.slice(-4)}` : (m.identity.email ?? ""), lastSignIn: lastIn.get(id) ?? null, roles: members.filter((x) => x.identityId === id).map((x) => x.role) }; }) },
      access: { roles: byRole, customRoles: roles.filter((r) => !r.isSystem).length, policies: policies.length, policiesOn: policies.filter((p) => p.enabled).length },
      security: { eventsLast7d: fails },
      recentAccessChanges: out.changes.map((c) => ({ id: c.id, action: c.action, by: c.actorIdentityId ? who.get(c.actorIdentityId) ?? null : null, at: c.createdAt })),
      branches: out.branchRows, from, to,
      modules: featuresOf(t),
    };
  });

  // ── the reports page ──
  app.get("/analytics/report", { config: { care: "commercial" }, preHandler: [featureGate(db, "reports"), staffGuard("reports:read")] }, async (req) => {
    const q = z.object({ from: ymd.optional(), to: ymd.optional() }).parse(req.query);
    const to = q.to ?? todayIst();
    const from = q.from ?? addDays(to, -29);
    if (from > to) throw httpError(400, "The start date must not be after the end date");
    if ((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / DAY > 400) throw httpError(400, "Choose a range of up to 13 months");
    const ids = req.access!.branchIds;
    const A = istDay(from).from, Z = istDay(to).to;
    const money = hasPermission(req, "billing:read");
    return withTenant(db, staff(req).tid, async (tx) => {
      const days: string[] = [];
      for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
      const fill = <T extends { day: string }>(rows: T[], zero: Omit<T, "day">) => days.map((d) => rows.find((r) => r.day === d) ?? ({ day: d, ...zero } as T));
      const out: Record<string, unknown> = { from, to, days: days.length, branches: req.access!.viewingAll ? req.access!.allowed.map((b) => b.code) : [req.access!.branchCode] };

      // visits
      const status = await tx.appointment.groupBy({ by: ["status"], where: { branchId: { in: ids }, scheduledAt: { gte: A, lt: Z } }, _count: { _all: true } });
      const channel = await tx.appointment.groupBy({ by: ["channel"], where: { branchId: { in: ids }, scheduledAt: { gte: A, lt: Z }, status: { not: "CANCELLED" } }, _count: { _all: true } });
      const perDay = await tx.$queryRaw<{ day: string; booked: bigint; completed: bigint }[]>`
        SELECT to_char((scheduled_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day, count(*) FILTER (WHERE status <> 'CANCELLED') AS booked, count(*) FILTER (WHERE status = 'COMPLETED') AS completed
        FROM hms.appointments WHERE branch_id = ANY(${ids}::uuid[]) AND scheduled_at >= ${A} AND scheduled_at < ${Z} GROUP BY 1 ORDER BY 1`;
      const byHour = await tx.$queryRaw<{ hour: number; n: bigint }[]>`
        SELECT extract(hour FROM scheduled_at AT TIME ZONE 'Asia/Kolkata')::int AS hour, count(*) AS n FROM hms.appointments
        WHERE branch_id = ANY(${ids}::uuid[]) AND scheduled_at >= ${A} AND scheduled_at < ${Z} AND status <> 'CANCELLED' GROUP BY 1 ORDER BY 1`;
      const byWeekday = await tx.$queryRaw<{ wd: number; n: bigint }[]>`
        SELECT extract(dow FROM scheduled_at AT TIME ZONE 'Asia/Kolkata')::int AS wd, count(*) AS n FROM hms.appointments
        WHERE branch_id = ANY(${ids}::uuid[]) AND scheduled_at >= ${A} AND scheduled_at < ${Z} AND status <> 'CANCELLED' GROUP BY 1 ORDER BY 1`;
      const doctors = await tx.$queryRaw<{ doctor_id: string | null; total: bigint; completed: bigint; tele: bigint }[]>`
        SELECT doctor_id, count(*) FILTER (WHERE status <> 'CANCELLED') AS total, count(*) FILTER (WHERE status = 'COMPLETED') AS completed, count(*) FILTER (WHERE channel = 'TELE' AND status <> 'CANCELLED') AS tele
        FROM hms.appointments WHERE branch_id = ANY(${ids}::uuid[]) AND scheduled_at >= ${A} AND scheduled_at < ${Z} GROUP BY 1 ORDER BY total DESC LIMIT 15`;
      const names = new Map((await db.identity.findMany({ where: { id: { in: doctors.map((d) => d.doctor_id).filter(Boolean) as string[] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
      const total = status.reduce((a, s) => a + s._count._all, 0), v = await periodVisits(tx, ids, from, to);
      out["visits"] = {
        total, booked: v.booked, byStatus: Object.fromEntries(status.map((s) => [s.status, s._count._all])), byChannel: Object.fromEntries(channel.map((c) => [c.channel, c._count._all])),
        noShowRate: v.noShowPercent ?? 0,
        perDay: fill(perDay.map((r) => ({ day: r.day, booked: num(r.booked), completed: num(r.completed) })), { booked: 0, completed: 0 }),
        byHour: Array.from({ length: 24 }, (_, h) => ({ hour: h, n: num(byHour.find((r) => r.hour === h)?.n) })),
        byWeekday: Array.from({ length: 7 }, (_, d) => ({ weekday: d, n: num(byWeekday.find((r) => r.wd === d)?.n) })),
        byDoctor: doctors.map((d) => ({ doctorId: d.doctor_id, name: d.doctor_id ? names.get(d.doctor_id) ?? "Doctor" : "Unassigned", total: num(d.total), completed: num(d.completed), tele: num(d.tele) })),
      };

      // patients
      const newPerDay = await tx.$queryRaw<{ day: string; n: bigint }[]>`SELECT to_char((created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day, count(*) AS n FROM hms.patients WHERE created_at >= ${A} AND created_at < ${Z} GROUP BY 1 ORDER BY 1`;
      const [rep] = await tx.$queryRaw<{ seen: bigint; returning: bigint }[]>`
        SELECT count(*) AS seen, count(*) FILTER (WHERE prior > 0) AS returning FROM (
          SELECT a.patient_id, (SELECT count(*) FROM hms.appointments x WHERE x.patient_id = a.patient_id AND x.status = 'COMPLETED' AND x.scheduled_at < ${A}) AS prior
          FROM hms.appointments a WHERE a.branch_id = ANY(${ids}::uuid[]) AND a.scheduled_at >= ${A} AND a.scheduled_at < ${Z} AND a.status = 'COMPLETED' GROUP BY a.patient_id) s`;
      const ageBands = await tx.$queryRaw<{ band: string; n: bigint }[]>`
        SELECT CASE WHEN date_of_birth IS NULL THEN 'Unknown' WHEN age(date_of_birth) < interval '5 years' THEN '0-4' WHEN age(date_of_birth) < interval '18 years' THEN '5-17'
               WHEN age(date_of_birth) < interval '40 years' THEN '18-39' WHEN age(date_of_birth) < interval '60 years' THEN '40-59' ELSE '60+' END AS band, count(*) AS n
        FROM hms.patients WHERE id IN (SELECT patient_id FROM hms.appointments WHERE branch_id = ANY(${ids}::uuid[]) AND scheduled_at >= ${A} AND scheduled_at < ${Z} AND status <> 'CANCELLED') GROUP BY 1`;
      const gender = await tx.$queryRaw<{ g: string | null; n: bigint }[]>`SELECT gender::text AS g, count(*) AS n FROM hms.patients WHERE id IN (SELECT patient_id FROM hms.appointments WHERE branch_id = ANY(${ids}::uuid[]) AND scheduled_at >= ${A} AND scheduled_at < ${Z} AND status <> 'CANCELLED') GROUP BY 1`;
      out["patients"] = {
        total: await tx.patient.count({ where: { mergedIntoId: null } }), newInRange: newPerDay.reduce((a, r) => a + num(r.n), 0), newPerDay: fill(newPerDay.map((r) => ({ day: r.day, n: num(r.n) })), { n: 0 }),
        seen: num(rep?.seen), returning: num(rep?.returning), returningRate: num(rep?.seen) ? Math.round((num(rep?.returning) / num(rep?.seen)) * 1000) / 10 : 0,
        ageBands: ["0-4", "5-17", "18-39", "40-59", "60+", "Unknown"].map((b) => ({ band: b, n: num(ageBands.find((r) => r.band === b)?.n) })),
        gender: gender.map((g) => ({ gender: g.g ?? "Not recorded", n: num(g.n) })),
      };

      // clinical
      const dx = await tx.$queryRaw<{ dx: string; n: bigint }[]>`
        SELECT initcap(lower(trim(c.diagnosis))) AS dx, count(*) AS n FROM hms.consultations c JOIN hms.appointments a ON a.id = c.appointment_id
        WHERE a.branch_id = ANY(${ids}::uuid[]) AND c.completed_at >= ${A} AND c.completed_at < ${Z} AND c.diagnosis IS NOT NULL AND trim(c.diagnosis) <> '' GROUP BY 1 ORDER BY n DESC LIMIT 12`;
      const meds = await tx.$queryRaw<{ name: string; n: bigint }[]>`
        SELECT pi.name, count(*) AS n FROM hms.prescription_items pi JOIN hms.consultations c ON c.id = pi.consultation_id JOIN hms.appointments a ON a.id = c.appointment_id
        WHERE a.branch_id = ANY(${ids}::uuid[]) AND c.completed_at >= ${A} AND c.completed_at < ${Z} GROUP BY 1 ORDER BY n DESC LIMIT 10`;
      out["clinical"] = { topDiagnoses: dx.map((d) => ({ name: d.dx, n: num(d.n) })), topMedicines: meds.map((m) => ({ name: m.name, n: num(m.n) })) };

      // lab
      const labStatus = await tx.labOrder.groupBy({ by: ["status"], where: { branchId: { in: ids }, createdAt: { gte: A, lt: Z } }, _count: { _all: true } });
      const topTests = await tx.$queryRaw<{ name: string; n: bigint; abnormal: bigint }[]>`
        SELECT i.test_name AS name, count(*) AS n, count(*) FILTER (WHERE i.flag IS NOT NULL AND i.flag <> 'NORMAL') AS abnormal FROM hms.lab_order_items i JOIN hms.lab_orders o ON o.id = i.order_id
        WHERE o.branch_id = ANY(${ids}::uuid[]) AND o.created_at >= ${A} AND o.created_at < ${Z} AND o.status <> 'CANCELLED' GROUP BY 1 ORDER BY n DESC LIMIT 10`;
      const [tat] = await tx.$queryRaw<{ hours: number | null }[]>`SELECT round((avg(extract(epoch FROM (released_at - created_at)) / 3600))::numeric, 1)::float AS hours FROM hms.lab_orders WHERE branch_id = ANY(${ids}::uuid[]) AND released_at >= ${A} AND released_at < ${Z}`;
      out["lab"] = { orders: labStatus.reduce((a, s) => a + s._count._all, 0), byStatus: Object.fromEntries(labStatus.map((s) => [s.status, s._count._all])), turnaroundHours: tat?.hours ?? null, topTests: topTests.map((t) => ({ name: t.name, n: num(t.n), abnormal: num(t.abnormal) })) };

      // money
      if (money) {
        const billed = await tx.$queryRaw<{ day: string; billed: bigint; collected: bigint }[]>`
          SELECT d.day, COALESCE(b.billed, 0) AS billed, COALESCE(c.collected, 0) AS collected FROM (SELECT to_char(g, 'YYYY-MM-DD') AS day FROM generate_series(${from}::date, ${to}::date, interval '1 day') g) d
          LEFT JOIN (SELECT to_char((created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day, sum(total_paise) AS billed FROM hms.invoices WHERE branch_id = ANY(${ids}::uuid[]) AND status <> 'VOID' AND created_at >= ${A} AND created_at < ${Z} GROUP BY 1) b ON b.day = d.day
          LEFT JOIN (SELECT to_char(business_date, 'YYYY-MM-DD') AS day, sum(amount) AS collected FROM ${MOVES} m WHERE branch_id = ANY(${ids}::uuid[]) AND kind IN ('BILL', 'DEPOSIT', 'CHEQUE_RETURNED') AND business_date BETWEEN ${from}::date AND ${to}::date GROUP BY 1) c ON c.day = d.day ORDER BY d.day`;
        const sources = await bySource(tx, ids, from, to);
        const byMethod = await tx.$queryRaw<{ method: string; total: bigint }[]>`SELECT method, sum(amount) AS total FROM ${MOVES} m WHERE branch_id = ANY(${ids}::uuid[]) AND kind IN ('BILL', 'DEPOSIT', 'CHEQUE_RETURNED') AND business_date BETWEEN ${from}::date AND ${to}::date GROUP BY 1 ORDER BY total DESC`;
        const m = await periodMoney(tx, ids, from, to), dues = await duesNow(tx, ids), income = await byDoctor(tx, ids, from, to);
        const who = new Map((await db.identity.findMany({ where: { id: { in: income.map((d) => d.doctorId).filter(Boolean) as string[] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
        const byBranch = await tx.$queryRaw<{ code: string; billed: bigint; n: bigint }[]>`SELECT b.code, COALESCE(sum(i.total_paise), 0) AS billed, count(i.id) AS n FROM hms.branches b LEFT JOIN hms.invoices i ON i.branch_id = b.id AND i.status <> 'VOID' AND i.created_at >= ${A} AND i.created_at < ${Z} WHERE b.id = ANY(${ids}::uuid[]) GROUP BY 1 ORDER BY billed DESC`;
        const series = billed.map((r) => ({ day: r.day, billed: num(r.billed), collected: num(r.collected) }));
        out["money"] = {
          billedPaise: series.reduce((a, r) => a + r.billed, 0), collectedPaise: series.reduce((a, r) => a + r.collected, 0), refundedPaise: m.refundedPaise, bills: m.bills, discountPaise: m.discountPaise, discountedBills: m.discounted, voidedBills: m.voided, creditedPaise: m.creditedPaise, creditNotes: m.creditNotes, settledPercent: m.settledPercent, series,
          byDoctor: income.map((d) => ({ ...d, name: d.doctorId ? who.get(d.doctorId) ?? "Doctor" : null })),
          bySource: sources.map((s) => ({ source: s.source, totalPaise: s.billedPaise, bills: s.bills })), byMethod: byMethod.map((m) => ({ method: m.method, totalPaise: num(m.total) })),
          byBranch: byBranch.map((b) => ({ code: b.code, billedPaise: num(b.billed), bills: num(b.n) })), outstanding: { under7Paise: dues.underWeekPaise, under30Paise: dues.underMonthPaise, over30Paise: dues.overMonth.paise, companiesPaise: dues.companiesPaise },
        };
      }
      return out;
    });
  });
}
