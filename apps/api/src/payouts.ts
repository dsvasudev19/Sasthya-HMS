import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { httpError } from "./util";

const DAY = 86_400_000;
const addDays = (date: string, n: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
const num = (v: bigint | number | null | undefined) => Number(v ?? 0);
const names = async (db: PrismaClient, ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));

/** What a month comes to once earlier months are settled with it: what is paid, and what stays below zero for the next one. */
export const settleMonth = (sharePaise: number, broughtPaise: number) => ({ broughtPaise, payablePaise: Math.max(0, sharePaise + broughtPaise), carryPaise: Math.min(0, sharePaise + broughtPaise) });
/** The months of a doctor that ended below zero and have not been taken off a later one yet. */
export const openCarries = (tx: TenantTx, before: string, doctorId?: string) => tx.doctorPayout.findMany({ where: { ...(doctorId ? { doctorId } : {}), carryPaise: { lt: 0 }, carriedTo: null, period: { lt: before } }, select: { id: true, doctorId: true, period: true, carryPaise: true } });

/** Fixes a month for a doctor. An earlier month below zero comes first, so that what was given back is never forgotten. */
export async function approveMonth(db: PrismaClient, o: { tenantId: string; doctorId: string; period: string; by: string }) {
  const s = (await doctorStatement(db, o.tenantId, o.period)).find((x) => x.doctorId === o.doctorId);
  if (!s) throw httpError(404, "That doctor has no earnings in that month");
  // Months of the last year in which money went back on this doctor's bills and that nobody has approved.
  const from = `${Number(o.period.slice(0, 4)) - 1}${o.period.slice(4)}`;
  const months = await withTenant(db, o.tenantId, (tx) => tx.$queryRaw<{ m: string }[]>`
    SELECT DISTINCT to_char(r.business_date, 'YYYY-MM') AS m FROM hms.refunds r JOIN hms.invoices i ON i.id = r.invoice_id LEFT JOIN hms.appointments a ON a.id = i.appointment_id LEFT JOIN hms.admissions ad ON ad.invoice_id = i.id
    WHERE ${o.doctorId}::uuid IN (a.doctor_id, ad.doctor_id) AND r.business_date >= ${`${from}-01`}::date AND r.business_date < ${`${o.period}-01`}::date
      AND NOT EXISTS (SELECT 1 FROM hms.doctor_payouts p WHERE p.doctor_id = ${o.doctorId}::uuid AND p.period = to_char(r.business_date, 'YYYY-MM')) ORDER BY 1`);
  for (const { m } of months) if (((await doctorStatement(db, o.tenantId, m)).find((x) => x.doctorId === o.doctorId)?.sharePaise ?? 0) < 0)
    throw httpError(409, `${new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" })} ended below zero for this doctor. Approve that month first: it is then taken off this one.`, { code: "EARLIER_MONTH", period: m });
  return withTenant(db, o.tenantId, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`payout:${o.tenantId}:${o.doctorId}`}, 0))`;
    if (await tx.doctorPayout.count({ where: { doctorId: o.doctorId, period: o.period } })) throw httpError(409, "This month is already approved for that doctor");
    const open = await openCarries(tx, o.period, o.doctorId), t = settleMonth(s.sharePaise, open.reduce((a, c) => a + c.carryPaise, 0));
    if (open.length) await tx.doctorPayout.updateMany({ where: { id: { in: open.map((c) => c.id) } }, data: { carriedTo: o.period } });
    const row = await tx.doctorPayout.create({ data: { tenantId: o.tenantId, doctorId: o.doctorId, period: o.period, grossPaise: s.grossPaise, sharePaise: t.payablePaise, broughtPaise: t.broughtPaise, carryPaise: t.carryPaise, lines: s.lines as never, approvedBy: o.by, ...(t.payablePaise === 0 && (t.carryPaise < 0 || t.broughtPaise < 0) ? { status: "CARRIED" } : {}) } });
    await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: o.by, action: "payout.approve", entity: "doctor_payout", entityId: row.id, meta: { period: o.period, doctorId: o.doctorId, paise: row.sharePaise, brought: row.broughtPaise, carry: row.carryPaise } } });
    return row;
  });
}

type Settled = { broughtPaise: number; payablePaise: number; carryPaise: number };
/** The statement of a month with what earlier months took off it. That and what is paid are fixed once the month is approved; sharePaise is what the month itself earned. */
export async function settledStatement(db: PrismaClient, tenantId: string, period: string) {
  const { approved, open } = await withTenant(db, tenantId, async (tx) => ({ approved: await tx.doctorPayout.findMany({ where: { period } }), open: await openCarries(tx, period) }));
  return (await doctorStatement(db, tenantId, period)).map((s) => {
    const a = approved.find((x) => x.doctorId === s.doctorId);
    const t: Settled = a ? { broughtPaise: a.broughtPaise, payablePaise: a.sharePaise, carryPaise: a.carryPaise } : settleMonth(s.sharePaise, open.filter((c) => c.doctorId === s.doctorId).reduce((n, c) => n + c.carryPaise, 0));
    return { ...s, ...t, payout: a ? { id: a.id, status: a.status, sharePaise: a.sharePaise, paidAt: a.paidAt, reference: a.reference, carriedTo: a.carriedTo } : null };
  });
}

/**
 * What each doctor earned the hospital in a month (money paid on their bills, less refunds) and their share of it at the rate in force on the last day.
 * A deposit counts here when it is used on the doctor's bill, not when it is taken: until then nobody has earned it. So all kinds of payment are added
 * up, and every kind of refund taken off, the one that goes back onto a deposit included.
 */
export async function doctorStatement(db: PrismaClient, tenantId: string, p: string) {
  const [y, m] = p.split("-").map(Number) as [number, number];
  const first = `${p}-01`, next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  const { gross, refunds, shares } = await withTenant(db, tenantId, async (tx) => ({
    gross: await tx.$queryRaw<{ doctor_id: string; source: string; v: bigint; bills: bigint }[]>`
      SELECT a.doctor_id, 'CONSULTATION' AS source, sum(p.amount_paise) AS v, count(DISTINCT i.id) AS bills FROM hms.payments p JOIN hms.invoices i ON i.id = p.invoice_id JOIN hms.appointments a ON a.id = i.appointment_id
      WHERE a.doctor_id IS NOT NULL AND p.business_date >= ${first}::date AND p.business_date < ${next}::date GROUP BY 1
      UNION ALL
      SELECT ad.doctor_id, 'IPD', sum(p.amount_paise), count(DISTINCT i.id) FROM hms.payments p JOIN hms.invoices i ON i.id = p.invoice_id JOIN hms.admissions ad ON ad.invoice_id = i.id
      WHERE p.business_date >= ${first}::date AND p.business_date < ${next}::date GROUP BY 1`,
    refunds: await tx.$queryRaw<{ doctor_id: string; source: string; v: bigint }[]>`
      SELECT a.doctor_id, 'CONSULTATION' AS source, sum(r.amount_paise) AS v FROM hms.refunds r JOIN hms.invoices i ON i.id = r.invoice_id JOIN hms.appointments a ON a.id = i.appointment_id WHERE a.doctor_id IS NOT NULL AND r.business_date >= ${first}::date AND r.business_date < ${next}::date GROUP BY 1
      UNION ALL
      SELECT ad.doctor_id, 'IPD', sum(r.amount_paise) FROM hms.refunds r JOIN hms.invoices i ON i.id = r.invoice_id JOIN hms.admissions ad ON ad.invoice_id = i.id WHERE r.business_date >= ${first}::date AND r.business_date < ${next}::date GROUP BY 1`,
    shares: await tx.doctorShare.findMany({ where: { effectiveFrom: { lte: new Date(`${addDays(next, -1)}T00:00:00Z`) } }, orderBy: { effectiveFrom: "desc" } }),
  }));
  const doctors = [...new Set([...gross, ...refunds].map((g) => g.doctor_id))];
  const who = await names(db, doctors);
  return doctors.map((d) => {
    const lines = (["CONSULTATION", "IPD"] as const).map((source) => {
      const g = num(gross.find((x) => x.doctor_id === d && x.source === source)?.v), r = num(refunds.find((x) => x.doctor_id === d && x.source === source)?.v);
      const rate = shares.find((s) => s.doctorId === d && s.source === source)?.basisPoints ?? 0;
      const net = g - r;
      return { source, bills: num(gross.find((x) => x.doctor_id === d && x.source === source)?.bills), receivedPaise: g, refundedPaise: r, netPaise: net, percent: rate / 100, sharePaise: Math.round((net * rate) / 10_000) };
    }).filter((l) => l.receivedPaise || l.refundedPaise);
    return { doctorId: d, doctor: who.get(d) ?? null, period: p, grossPaise: lines.reduce((a, l) => a + l.netPaise, 0), sharePaise: lines.reduce((a, l) => a + l.sharePaise, 0), lines };
  }).filter((s) => s.lines.length).sort((a, b) => b.sharePaise - a.sharePaise);
}
