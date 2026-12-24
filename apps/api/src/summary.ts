import { Prisma, type TenantTx } from "@hms/db";
import { istDay } from "./billing";
import { moneyBetween } from "./money";

// The figures an owner, an accountant and the printed monthly summary all read, worked out in one place so that they always agree.
// Every one of them can be found again as a list: bills by their date, money by the day it counts for, visits by the day they were booked for.

const num = (v: bigint | number | null | undefined) => Number(v ?? 0);
export const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
/** Change in percent, or null when there was too little before to compare with: three bills after two is not "up 50%". */
export const change = (now: number, before: number, count: number) => (count >= 10 && before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);

export interface PeriodMoney {
  /** Bills dated in the period, cancelled ones left out. */ billedPaise: number; bills: number; discountPaise: number; discounted: number; voided: number;
  /** Credit notes dated in the period, whatever the date of their bill. */ creditedPaise: number; creditNotes: number;
  /** Money in (deposits included, returned cheques off) and money handed back. */ receivedPaise: number; refundedPaise: number; receipts: number;
  /** Received less refunded, by the way it moved. */ byMethod: Record<string, number>;
  /** How much of these very bills is paid by now, in percent. Unlike received over billed it never mixes in money for older bills. */ settledPercent: number | null;
}
export async function periodMoney(tx: TenantTx, ids: string[], from: string, to: string): Promise<PeriodMoney> {
  const a = istDay(from).from, z = istDay(to).to;
  const [b] = await tx.$queryRaw<{ billed: bigint; bills: bigint; discount: bigint; discounted: bigint; voids: bigint; owed: bigint; settled: bigint }[]>`
    SELECT COALESCE(sum(total_paise) FILTER (WHERE status <> 'VOID'), 0) AS billed, count(*) FILTER (WHERE status <> 'VOID') AS bills,
           COALESCE(sum(discount_paise) FILTER (WHERE status <> 'VOID'), 0) AS discount, count(*) FILTER (WHERE status <> 'VOID' AND discount_paise > 0) AS discounted, count(*) FILTER (WHERE status = 'VOID') AS voids,
           COALESCE(sum(total_paise - credited_paise - refunded_paise) FILTER (WHERE status <> 'VOID'), 0) AS owed, COALESCE(sum(paid_paise - refunded_paise) FILTER (WHERE status <> 'VOID'), 0) AS settled
    FROM hms.invoices WHERE branch_id = ANY(${ids}::uuid[]) AND created_at >= ${a} AND created_at < ${z}`;
  const notes = await tx.creditNote.aggregate({ where: { branchId: { in: ids }, createdAt: { gte: a, lt: z } }, _sum: { totalPaise: true }, _count: { _all: true } });
  const m = await moneyBetween(tx, ids, from, to);
  return {
    billedPaise: num(b?.billed), bills: num(b?.bills), discountPaise: num(b?.discount), discounted: num(b?.discounted), voided: num(b?.voids), creditedPaise: notes._sum.totalPaise ?? 0, creditNotes: notes._count._all,
    receivedPaise: m.receivedPaise, refundedPaise: m.refundedPaise, receipts: m.count, byMethod: m.byMethod, settledPercent: pct(num(b?.settled), num(b?.owed)),
  };
}

/** A bill written at the desk holds lines for different departments; the others belong whole to the place that made them. */
const DESK: Record<string, string> = { CONSULTATION: "CONSULTATION", LAB: "LAB", MEDICINE: "PHARMACY", CARD_ISSUE: "HEALTH_CARD", CARD_PLAN: "HEALTH_CARD" };
/** What each department billed. The parts add up to the total to the paisa: a discount on the whole bill is shared out over its lines. */
export async function bySource(tx: TenantTx, ids: string[], from: string, to: string) {
  const a = istDay(from).from, z = istDay(to).to;
  const whole = await tx.$queryRaw<{ source: string; v: bigint; n: bigint }[]>`
    SELECT source::text AS source, sum(total_paise) AS v, count(*) AS n FROM hms.invoices WHERE branch_id = ANY(${ids}::uuid[]) AND status <> 'VOID' AND created_at >= ${a} AND created_at < ${z} GROUP BY 1`;
  const lines = await tx.$queryRaw<{ kind: string; v: number; n: bigint }[]>`
    SELECT l.kind::text AS kind, sum(i.total_paise::numeric * l.amount_paise / NULLIF(t.sum, 0))::float8 AS v, count(DISTINCT i.id) AS n
    FROM hms.invoices i JOIN hms.invoice_lines l ON l.invoice_id = i.id JOIN LATERAL (SELECT sum(amount_paise) AS sum FROM hms.invoice_lines WHERE invoice_id = i.id) t ON true
    WHERE i.source = 'MANUAL' AND i.branch_id = ANY(${ids}::uuid[]) AND i.status <> 'VOID' AND i.created_at >= ${a} AND i.created_at < ${z} GROUP BY 1`;
  const out = new Map<string, { billedPaise: number; bills: number }>(), add = (k: string, v: number, n: number) => { const o = out.get(k) ?? { billedPaise: 0, bills: 0 }; out.set(k, { billedPaise: o.billedPaise + v, bills: o.bills + n }); };
  for (const w of whole) if (w.source !== "MANUAL") add(w.source, num(w.v), num(w.n));
  const desk = num(whole.find((w) => w.source === "MANUAL")?.v);
  let left = desk;
  for (const l of lines) { const v = Math.round(l.v ?? 0); left -= v; add(DESK[l.kind] ?? "MANUAL", v, num(l.n)); }
  if (left) add(DESK[[...lines].sort((x, y) => (y.v ?? 0) - (x.v ?? 0))[0]?.kind ?? ""] ?? "MANUAL", left, 0);
  return [...out].map(([source, v]) => ({ source, ...v })).filter((s) => s.billedPaise || s.bills).sort((x, y) => y.billedPaise - x.billedPaise);
}

/** What was billed for each doctor's own visits and admissions. Bills with no doctor on them (the pharmacy, the laboratory) are the row without one. */
export async function byDoctor(tx: TenantTx, ids: string[], from: string, to: string) {
  const a = istDay(from).from, z = istDay(to).to;
  const bills = await tx.$queryRaw<{ doctor_id: string | null; v: bigint; n: bigint }[]>`
    SELECT COALESCE(ap.doctor_id, (SELECT ad.doctor_id FROM hms.admissions ad WHERE ad.invoice_id = i.id LIMIT 1)) AS doctor_id, sum(i.total_paise) AS v, count(*) AS n
    FROM hms.invoices i LEFT JOIN hms.appointments ap ON ap.id = i.appointment_id
    WHERE i.branch_id = ANY(${ids}::uuid[]) AND i.status <> 'VOID' AND i.created_at >= ${a} AND i.created_at < ${z} GROUP BY 1`;
  const visits = await tx.$queryRaw<{ doctor_id: string; n: bigint }[]>`
    SELECT doctor_id, count(*) AS n FROM hms.appointments WHERE branch_id = ANY(${ids}::uuid[]) AND doctor_id IS NOT NULL AND status = 'COMPLETED' AND scheduled_at >= ${a} AND scheduled_at < ${z} GROUP BY 1`;
  const all = [...new Set([...bills.map((b) => b.doctor_id), ...visits.map((v) => v.doctor_id)])];
  return all.map((id) => { const b = bills.find((x) => x.doctor_id === id); return { doctorId: id, billedPaise: num(b?.v), bills: num(b?.n), visits: num(visits.find((v) => v.doctor_id === id)?.n) }; }).sort((x, y) => y.billedPaise - x.billedPaise || y.visits - x.visits);
}

/** Visits by the day they were booked for. A no-show can only happen once the time has gone by, so visits still to come are not in that share. */
export async function periodVisits(tx: TenantTx, ids: string[], from: string, to: string) {
  const [v] = await tx.$queryRaw<{ booked: bigint; completed: bigint; cancelled: bigint; no_show: bigint; past: bigint }[]>`
    SELECT count(*) FILTER (WHERE status <> 'CANCELLED') AS booked, count(*) FILTER (WHERE status = 'COMPLETED') AS completed, count(*) FILTER (WHERE status = 'CANCELLED') AS cancelled, count(*) FILTER (WHERE status = 'NO_SHOW') AS no_show,
           count(*) FILTER (WHERE status <> 'CANCELLED' AND scheduled_at < now()) AS past
    FROM hms.appointments WHERE branch_id = ANY(${ids}::uuid[]) AND scheduled_at >= ${istDay(from).from} AND scheduled_at < ${istDay(to).to}`;
  const newPatients = await tx.patient.count({ where: { mergedIntoId: null, createdAt: { gte: istDay(from).from, lt: istDay(to).to } } });
  return { booked: num(v?.booked), completed: num(v?.completed), cancelled: num(v?.cancelled), noShows: num(v?.no_show), noShowPercent: pct(num(v?.no_show), num(v?.past)), newPatients };
}

/** What patients and companies still owe, on every open bill whatever its date, and how old the patients' part is. The same rule as the bill itself: the company's part is not the patient's to pay. */
export async function duesNow(tx: TenantTx, ids: string[]) {
  const [r] = await tx.$queryRaw<{ bills: bigint; due: bigint; company: bigint; d7: bigint; d30: bigint; old_bills: bigint; old_due: bigint }[]>`
    WITH open AS (
      SELECT i.created_at, i.total_paise - i.credited_paise - i.paid_paise AS due,
             COALESCE((SELECT sum(c.share_paise - c.received_paise - c.written_off_paise) FROM hms.company_charges c WHERE c.invoice_id = i.id AND c.status = 'OPEN'), 0) AS company
      FROM hms.invoices i WHERE i.branch_id = ANY(${ids}::uuid[]) AND i.status IN ('UNPAID', 'PARTIAL')),
    mine AS (SELECT created_at, GREATEST(0, due - company) AS p, LEAST(due, company) AS c FROM open)
    SELECT count(*) FILTER (WHERE p > 0) AS bills, COALESCE(sum(p), 0) AS due, COALESCE(sum(c), 0) AS company,
           COALESCE(sum(p) FILTER (WHERE created_at >= now() - interval '7 days'), 0) AS d7, COALESCE(sum(p) FILTER (WHERE created_at < now() - interval '7 days' AND created_at >= now() - interval '30 days'), 0) AS d30,
           count(*) FILTER (WHERE p > 0 AND created_at < now() - interval '30 days') AS old_bills, COALESCE(sum(p) FILTER (WHERE created_at < now() - interval '30 days'), 0) AS old_due FROM mine`;
  return { bills: num(r?.bills), patientsPaise: num(r?.due), companiesPaise: num(r?.company), underWeekPaise: num(r?.d7), underMonthPaise: num(r?.d30), overMonth: { bills: num(r?.old_bills), paise: num(r?.old_due) } };
}

/** Bed-days used against bed-days there were, by the beds in service today. Time still to come is not counted as empty. */
export async function periodBeds(tx: TenantTx, ids: string[], from: string, to: string) {
  const a = istDay(from).from, z = new Date(Math.min(istDay(to).to.getTime(), Date.now()));
  const wards = Prisma.sql`SELECT b.id FROM hms.beds b JOIN hms.wards w ON w.id = b.ward_id WHERE b.active AND w.active AND b.status <> 'MAINTENANCE' AND w.branch_id = ANY(${ids}::uuid[])`;
  const [b] = await tx.$queryRaw<{ beds: bigint; occupied: bigint; days: number | null }[]>`
    SELECT (SELECT count(*) FROM (${wards}) x) AS beds, (SELECT count(*) FROM hms.beds WHERE status = 'OCCUPIED' AND id IN (${wards})) AS occupied,
           (SELECT sum(extract(epoch FROM (LEAST(COALESCE(s.to_at, now()), ${z}) - GREATEST(s.from_at, ${a}))) / 86400)::float FROM hms.bed_stays s WHERE s.bed_id IN (${wards}) AND s.from_at < ${z} AND COALESCE(s.to_at, now()) > ${a}) AS days`;
  const [s] = await tx.$queryRaw<{ admitted: bigint; discharged: bigint; alos: number | null }[]>`
    SELECT count(*) FILTER (WHERE admitted_at >= ${a} AND admitted_at < ${z}) AS admitted, count(*) FILTER (WHERE discharged_at >= ${a} AND discharged_at < ${z}) AS discharged,
           round((avg(extract(epoch FROM (discharged_at - admitted_at)) / 86400) FILTER (WHERE status = 'DISCHARGED' AND discharged_at >= ${a} AND discharged_at < ${z}))::numeric, 1)::float AS alos
    FROM hms.admissions WHERE branch_id = ANY(${ids}::uuid[])`;
  const beds = num(b?.beds), days = Math.max(0, (z.getTime() - a.getTime()) / 86_400_000);
  return { beds, occupied: num(b?.occupied), occupancyPercent: beds && days ? Math.min(100, pct(b?.days ?? 0, beds * days) ?? 0) : null, admitted: num(s?.admitted), discharged: num(s?.discharged), averageStayDays: s?.alos ?? null };
}

/** The stock on the shelf today at what it cost, and the part of it that is lost or soon will be. */
export async function stockNow(tx: TenantTx, ids: string[], today: string) {
  const [s] = await tx.$queryRaw<{ good: bigint; soon: bigint; soon_n: bigint; gone: bigint; gone_n: bigint; no_cost: bigint }[]>`
    SELECT COALESCE(sum(qty_on_hand * cost_paise) FILTER (WHERE expiry_date > ${today}::date), 0) AS good,
           COALESCE(sum(qty_on_hand * cost_paise) FILTER (WHERE expiry_date > ${today}::date AND expiry_date <= ${today}::date + 60), 0) AS soon, count(*) FILTER (WHERE expiry_date > ${today}::date AND expiry_date <= ${today}::date + 60) AS soon_n,
           COALESCE(sum(qty_on_hand * cost_paise) FILTER (WHERE expiry_date <= ${today}::date), 0) AS gone, count(*) FILTER (WHERE expiry_date <= ${today}::date) AS gone_n, count(*) FILTER (WHERE cost_paise IS NULL) AS no_cost
    FROM hms.stock_batches WHERE branch_id = ANY(${ids}::uuid[]) AND qty_on_hand > 0`;
  return { valuePaise: num(s?.good), expiringPaise: num(s?.soon), expiringBatches: num(s?.soon_n), expiredPaise: num(s?.gone), expiredBatches: num(s?.gone_n), batchesWithoutCost: num(s?.no_cost) };
}
