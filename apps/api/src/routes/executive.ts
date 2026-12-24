import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { featureGate } from "../gates";
import { staff, staffGuard, todayIst } from "../guards";
import { istDay } from "../billing";
import { getMoneySettings, MOVES } from "../money";
import { receivable } from "../claims";
import { httpError } from "../util";
import { headOf } from "../tax";
import { monthlyPdf } from "../monthlyPdf";
import { byDoctor, bySource, change, duesNow, pct, periodBeds, periodMoney, periodVisits, stockNow } from "../summary";

const DAY = 86_400_000;
const num = (v: bigint | number | null | undefined) => Number(v ?? 0);
const addDays = (date: string, n: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
const rs = (p: number) => `₹${(p / 100).toLocaleString("en-IN")}`;
const nameOfMonth = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const monthInput = z.object({ month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "Choose a month").optional() });

/** Something that wants a decision, and the page where it is dealt with. Only facts and limits the hospital set itself: no opinion on what is normal. */
export interface Insight { level: "watch" | "act"; title: string; detail: string; href?: string }

/** The month asked for, up to today when it is the current one, and the stretch of the month before to compare it with. */
function months(asked: string | undefined) {
  const today = todayIst(), month = asked ?? today.slice(0, 7);
  if (month > today.slice(0, 7)) throw httpError(400, "That month has not started yet");
  const from = `${month}-01`, next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 10), last = addDays(next, -1);
  const running = month === today.slice(0, 7), to = running ? today : last;
  const prevLast = addDays(from, -1), prevFrom = `${prevLast.slice(0, 8)}01`, same = addDays(prevFrom, Number(to.slice(8)) - 1);
  return { today, month, from, to, last, running, prevFrom, prevTo: running && same < prevLast ? same : prevLast };
}
export type Months = ReturnType<typeof months>;

/** Everything about one month that both the page and the printed summary show. */
async function monthFigures(tx: TenantTx, ids: string[], m: Months) {
  return {
    now: await periodMoney(tx, ids, m.from, m.to), prev: await periodMoney(tx, ids, m.prevFrom, m.prevTo),
    visits: await periodVisits(tx, ids, m.from, m.to), prevVisits: await periodVisits(tx, ids, m.prevFrom, m.prevTo),
    sources: await bySource(tx, ids, m.from, m.to), doctors: await byDoctor(tx, ids, m.from, m.to),
    beds: await periodBeds(tx, ids, m.from, m.to), dues: await duesNow(tx, ids), stock: await stockNow(tx, ids, m.today),
  };
}
export type MonthFigures = Awaited<ReturnType<typeof monthFigures>>;

export default async function executiveRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const guard = [featureGate(db, "reports"), staffGuard("executive:read")];
  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: ids.filter(Boolean) as string[] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));

  app.get("/analytics/executive", { config: { care: "commercial" }, preHandler: guard }, async (req) => {
    const m = months(monthInput.parse(req.query).month), ids = req.access!.branchIds, { today } = m;
    const A = istDay(m.from).from, Z = istDay(m.to).to;

    const r = await withTenant(db, staff(req).tid, async (tx) => {
      const f = await monthFigures(tx, ids, m);
      // The last month that is over: the one shown, or the one before the month still running.
      const done = m.running ? { month: m.prevFrom.slice(0, 7), settled: (await periodMoney(tx, ids, m.prevFrom, addDays(m.from, -1))).settledPercent } : { month: m.month, settled: f.now.settledPercent };
      const branches = await tx.$queryRaw<{ code: string; name: string; v: bigint; bills: bigint }[]>`
        SELECT b.code, b.name, COALESCE(sum(i.total_paise), 0) AS v, count(i.id) AS bills FROM hms.branches b LEFT JOIN hms.invoices i ON i.branch_id = b.id AND i.status <> 'VOID' AND i.created_at >= ${A} AND i.created_at < ${Z}
        WHERE b.id = ANY(${ids}::uuid[]) GROUP BY 1, 2 ORDER BY v DESC`;
      const trendFrom = m.running ? addDays(today, -29) : m.from;
      const trend = await tx.$queryRaw<{ day: string; billed: bigint; received: bigint }[]>`
        SELECT to_char(g, 'YYYY-MM-DD') AS day, COALESCE(b.v, 0) AS billed, COALESCE(c.v, 0) AS received FROM generate_series(${trendFrom}::date, ${m.to}::date, interval '1 day') g
        LEFT JOIN (SELECT (created_at AT TIME ZONE 'Asia/Kolkata')::date AS d, sum(total_paise) AS v FROM hms.invoices WHERE branch_id = ANY(${ids}::uuid[]) AND status <> 'VOID' AND created_at >= ${istDay(trendFrom).from} AND created_at < ${Z} GROUP BY 1) b ON b.d = g::date
        LEFT JOIN (SELECT business_date AS d, sum(amount) AS v FROM ${MOVES} m WHERE branch_id = ANY(${ids}::uuid[]) AND kind IN ('BILL', 'DEPOSIT', 'CHEQUE_RETURNED') AND business_date BETWEEN ${trendFrom}::date AND ${m.to}::date GROUP BY 1) c ON c.d = g::date ORDER BY 1`;
      const closings = await tx.dailyClosing.findMany({ where: { branchId: { in: ids }, reopenedAt: null, date: { gte: new Date(`${m.from}T00:00:00Z`), lte: new Date(`${m.to}T00:00:00Z`) } }, include: { branch: { select: { code: true } } }, orderBy: { date: "desc" } });
      const outcomes = await tx.admission.groupBy({ by: ["dischargeType"], where: { branchId: { in: ids }, status: "DISCHARGED", dischargedAt: { gte: A, lt: Z } }, _count: { _all: true } });
      const overdue = await tx.admission.count({ where: { branchId: { in: ids }, status: "ADMITTED", expectedDischargeOn: { lt: new Date(`${today}T00:00:00Z`) } } });
      // The other departments read as zero where a hospital does not use them.
      const claims = await tx.claim.findMany({ where: { branchId: { in: ids } }, select: { status: true, payTo: true, approvedPaise: true, settledPaise: true, tdsPaise: true, submittedAt: true, payer: { select: { creditDays: true } } } });
      const owed = claims.filter((c) => receivable(c) > 0), late = owed.filter((c) => c.submittedAt && Date.now() - c.submittedAt.getTime() > c.payer.creditDays * DAY);
      const insurance = { openClaims: claims.filter((c) => !["SETTLED", "CLOSED", "REJECTED", "PREAUTH_REJECTED"].includes(c.status)).length, receivablePaise: owed.reduce((a, c) => a + receivable(c), 0), overdueClaims: late.length, overduePaise: late.reduce((a, c) => a + receivable(c), 0), rejectedMtd: await tx.claim.count({ where: { branchId: { in: ids }, status: "REJECTED", updatedAt: { gte: A, lt: Z } } }) };
      const surg = await tx.surgery.findMany({ where: { branchId: { in: ids }, scheduledStart: { gte: A, lt: new Date(Math.min(Z.getTime(), Date.now())) } }, select: { status: true } });
      const ot = { theatres: await tx.theatre.count({ where: { branchId: { in: ids }, active: true } }), completed: surg.filter((x) => x.status === "COMPLETED").length, cancelled: surg.filter((x) => x.status === "CANCELLED").length };
      const arrivals = await tx.erVisit.findMany({ where: { branchId: { in: ids }, arrivedAt: { gte: A, lt: Z } }, select: { status: true, arrivedAt: true, seenAt: true } });
      const waits = arrivals.filter((x) => x.seenAt).map((x) => (x.seenAt!.getTime() - x.arrivedAt.getTime()) / 60_000).sort((a, b) => a - b);
      const er = { visits: arrivals.length, medianDoorToDoctorMinutes: waits.length ? Math.round(waits[waits.length >> 1]!) : null, leftUnseen: arrivals.filter((x) => x.status === "LWBS").length };
      const sc = (await tx.feedback.findMany({ where: { answeredAt: { gte: new Date(Date.now() - 90 * DAY) } }, select: { score: true } })).map((x) => x.score!);
      const feedback = { responses90d: sc.length, nps: sc.length >= 10 ? Math.round(((sc.filter((x) => x >= 9).length - sc.filter((x) => x <= 6).length) / sc.length) * 100) : null };
      const todayDate = new Date(`${today}T00:00:00Z`);
      const rostered = await tx.shift.findMany({ where: { branchId: { in: ids }, date: todayDate }, select: { identityId: true, startTime: true } });
      const punched = new Set((await tx.attendance.findMany({ where: { branchId: { in: ids }, date: todayDate }, select: { identityId: true } })).map((x) => x.identityId));
      const workforce = { rosteredToday: rostered.length, absentToday: rostered.filter((x) => !punched.has(x.identityId) && Date.now() > new Date(`${today}T${x.startTime}:00+05:30`).getTime() + 15 * 60_000).length };
      const target = (await getMoneySettings(tx, staff(req).tid)).collectionTargetPercent;
      return { ...f, done, target, branches, trend, closings, outcomes, overdue, insurance, ot, er, feedback, workforce };
    });

    const who = await names(r.doctors.map((d) => d.doctorId));
    const off = r.closings.filter((c) => c.countedCashPaise !== c.expectedCashPaise);
    const insights: Insight[] = [], say = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    if (off.length) insights.push({ level: "act", title: `The cash did not tally on ${say(off.length, "closing", "closings")} in ${nameOfMonth(m.month)}`, detail: `The largest gap is ${rs(Math.max(...off.map((c) => Math.abs(c.countedCashPaise - c.expectedCashPaise))))}. Each closing shows who counted.`, href: "/billing?tab=day" });
    if (r.target !== null && r.done.settled !== null && r.done.settled < r.target) insights.push({ level: "act", title: `${r.done.settled}% of what was billed in ${nameOfMonth(r.done.month)} is paid`, detail: `Your target is ${r.target}%. The open bills are listed oldest first.`, href: "/billing" });
    if (r.insurance.overduePaise > 0) insights.push({ level: "act", title: `Insurers are late with ${rs(r.insurance.overduePaise)}`, detail: `${say(r.insurance.overdueClaims, "approved claim is", "approved claims are")} past the credit days agreed with the insurer.`, href: "/insurance" });
    if (r.stock.expiredBatches) insights.push({ level: "watch", title: `${say(r.stock.expiredBatches, "expired batch is", "expired batches are")} still on the pharmacy shelf`, detail: `They cost ${rs(r.stock.expiredPaise)}. Write them off so that the stock is right.`, href: "/pharmacy/inventory?view=expiry" });
    if (r.dues.overMonth.paise > 0) insights.push({ level: "watch", title: `Patients owe ${rs(r.dues.overMonth.paise)} on bills over 30 days old`, detail: `${say(r.dues.overMonth.bills, "bill", "bills")}. The longer a bill is open, the harder it is to collect.`, href: "/billing" });
    if (r.beds.beds && r.beds.occupied / r.beds.beds >= 0.9) insights.push({ level: "watch", title: `${say(r.beds.beds - r.beds.occupied, "bed is", "beds are")} free out of ${r.beds.beds}`, detail: "Plan today's discharges before the next admissions.", href: "/ipd" });
    if (r.overdue) insights.push({ level: "watch", title: `${say(r.overdue, "patient is", "patients are")} past the expected discharge date`, detail: "Ask the ward for a new date or a discharge.", href: "/ipd" });
    if (r.workforce.absentToday > 0) insights.push({ level: "watch", title: `${say(r.workforce.absentToday, "person on today's roster has", "people on today's roster have")} not signed in`, detail: "They may be here and have forgotten.", href: "/staff?tab=duty" });

    return {
      asOf: today, month: m.month, from: m.from, to: m.to, running: m.running, comparedWith: { from: m.prevFrom, to: m.prevTo },
      kpis: {
        billedPaise: r.now.billedPaise, bills: r.now.bills, billedPrevPaise: r.prev.billedPaise, billedChangePct: change(r.now.billedPaise, r.prev.billedPaise, r.prev.bills),
        collectedPaise: r.now.receivedPaise, collectedPrevPaise: r.prev.receivedPaise, collectedChangePct: change(r.now.receivedPaise, r.prev.receivedPaise, r.prev.receipts), refundedPaise: r.now.refundedPaise, settledPercent: r.now.settledPercent, collectionTargetPercent: r.target,
        visits: r.visits.booked, completedVisits: r.visits.completed, visitsChangePct: change(r.visits.booked, r.prevVisits.booked, r.prevVisits.booked), noShows: r.visits.noShows, noShowPercent: r.visits.noShowPercent,
        newPatients: r.visits.newPatients, newPatientsChangePct: change(r.visits.newPatients, r.prevVisits.newPatients, r.prevVisits.newPatients),
      },
      dues: r.dues, stock: r.stock,
      inpatient: { ...r.beds, pastExpectedDischarge: r.overdue, outcomes: Object.fromEntries(r.outcomes.map((o) => [o.dischargeType ?? "OTHER", o._count._all])) },
      revenueBySource: r.sources, doctors: r.doctors.map((d) => ({ ...d, name: d.doctorId ? who.get(d.doctorId) ?? "Doctor" : null })),
      branches: r.branches.map((b) => ({ code: b.code, name: b.name, billedPaise: num(b.v), bills: num(b.bills) })),
      trend: r.trend.map((t) => ({ day: t.day, billedPaise: num(t.billed), receivedPaise: num(t.received) })),
      control: { discountPaise: r.now.discountPaise, discountedBills: r.now.discounted, discountPercent: pct(r.now.discountPaise, r.now.billedPaise + r.now.discountPaise), voidedBills: r.now.voided, creditedPaise: r.now.creditedPaise, creditNotes: r.now.creditNotes, closings: r.closings.length, cashMismatches: off.map((c) => ({ date: c.date, branch: c.branch.code, variancePaise: c.countedCashPaise - c.expectedCashPaise })) },
      insurance: r.insurance, ot: r.ot, er: r.er, feedback: r.feedback, workforce: r.workforce,
      insights: insights.sort((a, b) => (a.level === b.level ? 0 : a.level === "act" ? -1 : 1)),
    };
  });

  // The same month on paper, for the partners' meeting or the accountant.
  app.get("/analytics/monthly.pdf", { config: { care: "commercial" }, preHandler: guard }, async (req, reply) => {
    const m = months(monthInput.parse(req.query).month), access = req.access!, tenantId = staff(req).tid;
    const { figures, head } = await withTenant(db, tenantId, async (tx) => ({ figures: await monthFigures(tx, access.branchIds, m), head: await headOf(tx, tenantId, access.branchId) }));
    const who = await names(figures.doctors.map((d) => d.doctorId));
    const pdf = await monthlyPdf(figures, m, { head, title: nameOfMonth(m.month), branches: access.branchIds.length > 1 ? `All ${access.branchIds.length} branches` : access.allowed.find((b) => b.id === access.branchIds[0])?.name ?? "", doctor: (id) => (id ? who.get(id) ?? "Doctor" : "No doctor on the bill") });
    return reply.header("content-type", "application/pdf").header("cache-control", "private, no-store").header("content-disposition", `inline; filename="summary-${m.month}.pdf"`).send(pdf);
  });
}
