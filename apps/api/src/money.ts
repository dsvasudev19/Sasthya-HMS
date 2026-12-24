import { Prisma, type TenantTx } from "@hms/db";
import { ceilingFor, getMoneySettings } from "@hms/db/money";
import { httpError } from "./util";

/**
 * One patient's money is handled one request at a time: paying, using a deposit, refunding, voiding, discharging. Held until the transaction
 * ends. Always taken before any other lock on their bills, deposits or stock, so two requests cannot each hold what the other needs.
 */
export const lockPatientMoney = async (tx: TenantTx, tenantId: string, patientId: string | null | undefined) => {
  if (patientId) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`money:${tenantId}:${patientId}`}, 0))`;
};

const rs = (p: number) => `Rs ${(p / 100).toLocaleString("en-IN")}`;
const IST = 19_800_000;
const istMidnight = () => new Date(Math.floor((Date.now() + IST) / 86_400_000) * 86_400_000 - IST);

/**
 * Refuses cash that would bring one person to the hospital's limit (two lakh rupees unless set lower): in a day, on one bill, or for one stay.
 * The law and its wording are quoted in packages/db/src/money.ts. It speaks of receiving, so cash handed back later the same day does not make
 * room again. A bill paid from a deposit receives nothing: that cash was counted when the deposit was taken. Call it while holding the patient's
 * lock, so two desks cannot each accept half.
 */
export async function checkCash(tx: TenantTx, o: { tenantId: string; patientId?: string | null; phone?: string | null; invoiceId?: string; amountPaise: number }) {
  const s = await getMoneySettings(tx, o.tenantId);
  if (!s.cashLimitOn) return;
  if (!o.patientId && o.phone) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`money:${o.tenantId}:phone:${o.phone}`}, 0))`;
  const cash = async (invoice: Prisma.InvoiceWhereInput, since?: Date) =>
    (await tx.payment.aggregate({ where: { method: "CASH", kind: "RECEIVED", invoice, ...(since ? { receivedAt: { gte: since } } : {}) }, _sum: { amountPaise: true } }))._sum.amountPaise ?? 0;
  const deposits = async (since: Date) => (o.patientId ? (await tx.patientAdvance.aggregate({ where: { patientId: o.patientId, method: "CASH", createdAt: { gte: since } }, _sum: { amountPaise: true } }))._sum.amountPaise ?? 0 : 0);

  const seen: { already: number; what: string }[] = [];
  const who: Prisma.InvoiceWhereInput | null = o.patientId ? { patientId: o.patientId } : o.phone ? { customerPhone: o.phone } : null;
  if (o.invoiceId) seen.push({ already: await cash({ id: o.invoiceId }), what: "on this bill" });
  if (who) seen.push({ already: (await cash(who, istMidnight())) + (await deposits(istMidnight())), what: "from this person today" });
  if (o.patientId) {
    const stay = await tx.admission.findFirst({ where: { patientId: o.patientId, OR: [{ status: "ADMITTED" }, ...(o.invoiceId ? [{ invoiceId: o.invoiceId }] : [])] }, select: { admittedAt: true }, orderBy: { admittedAt: "desc" } });
    if (stay) seen.push({ already: (await cash({ patientId: o.patientId }, stay.admittedAt)) + (await deposits(stay.admittedAt)), what: "for this hospital stay" });
  }
  if (seen.length === 0) seen.push({ already: 0, what: "" });
  const worst = seen.sort((a, b) => b.already - a.already)[0]!;
  if (worst.already + o.amountPaise < s.cashLimitPaise) return;
  const room = Math.max(0, Math.floor((s.cashLimitPaise - 1 - worst.already) / 100) * 100);
  const law = s.cashLimitPaise >= 20_000_000 ? "Income-tax law does not allow" : "This hospital does not allow";
  throw httpError(409, `${law} taking ${rs(s.cashLimitPaise)} or more in cash from one person in a day, for one bill or for one stay. ${worst.already > 0 ? `${rs(worst.already)} in cash has already been taken ${worst.what}. ` : ""}${room > 0 ? `You can take up to ${rs(room)} in cash now. ` : ""}Take ${room > 0 ? "the rest" : "this"} by UPI, card, account payee cheque or bank transfer.`,
    { code: "CASH_LIMIT", limitPaise: s.cashLimitPaise, alreadyPaise: worst.already, canTakePaise: room });
}

/**
 * Every rupee that came in or went out, once, on the day it counts for and by the way it moved: bill payments, deposits, refunds, money given
 * back from deposits, returned cheques. A deposit used on a bill is not here: that money came in with the deposit. Whoever adds up money uses this.
 */
export const MOVES = Prisma.sql`(
  SELECT p.branch_id, p.business_date, p.received_at AS at, p.method::text AS method, p.amount_paise AS amount, CASE WHEN p.reverses_id IS NULL THEN 'BILL' ELSE 'CHEQUE_RETURNED' END AS kind, p.invoice_id, NULL::uuid AS advance_id, p.reference
    FROM hms.payments p WHERE p.kind = 'RECEIVED'
  UNION ALL SELECT a.branch_id, a.business_date, a.created_at, a.method::text, a.amount_paise, 'DEPOSIT', NULL, a.id, a.reference FROM hms.patient_advances a
  UNION ALL SELECT r.branch_id, r.business_date, r.created_at, r.method::text, -r.amount_paise, 'REFUND', r.invoice_id, NULL, r.reason FROM hms.refunds r WHERE r.kind = 'PAID_OUT'
  UNION ALL SELECT x.branch_id, x.business_date, x.created_at, x.method::text, -x.amount_paise, CASE x.kind WHEN 'PAID_OUT' THEN 'DEPOSIT_REFUND' ELSE 'CHEQUE_RETURNED' END, NULL, x.advance_id, x.reason FROM hms.advance_refunds x)`;

export const TENDERS = ["CASH", "UPI", "CARD", "CHEQUE", "BANK_TRANSFER", "INSURANCE"] as const;
const num = (v: bigint | number | null | undefined) => Number(v ?? 0);

export interface DayMoney {
  /** Money in, less returned cheques. */ receivedPaise: number;
  /** Money handed back, on bills and on deposits. */ refundedPaise: number;
  /** Received less refunded, by tender. */ byMethod: Record<string, number>;
  /** The same, by what it was for. */ byKind: Record<string, number>;
  count: number;
}
/** Money in and out over a range of business days (both included) in the given branches. */
export async function moneyBetween(tx: TenantTx, branchIds: string[], from: string, to: string): Promise<DayMoney> {
  const rows = await tx.$queryRaw<{ method: string; kind: string; amount: bigint; n: bigint }[]>`
    SELECT method, kind, sum(amount) AS amount, count(*) AS n FROM ${MOVES} m WHERE branch_id = ANY(${branchIds}::uuid[]) AND business_date BETWEEN ${from}::date AND ${to}::date GROUP BY 1, 2`;
  const out: DayMoney = { receivedPaise: 0, refundedPaise: 0, byMethod: Object.fromEntries(TENDERS.map((t) => [t, 0])), byKind: {}, count: 0 };
  for (const r of rows) {
    const v = num(r.amount);
    if (r.kind === "REFUND" || r.kind === "DEPOSIT_REFUND") out.refundedPaise -= v; else { out.receivedPaise += v; out.count += num(r.n); }
    out.byMethod[r.method] = (out.byMethod[r.method] ?? 0) + v;
    out.byKind[r.kind] = (out.byKind[r.kind] ?? 0) + v;
  }
  return out;
}

/** The day new money counts for in a branch: today, or the next day still open when today is already closed. */
export async function postingDay(tx: TenantTx, branchId: string, today: string): Promise<string> {
  const closed = new Set((await tx.dailyClosing.findMany({ where: { branchId, date: { gte: new Date(`${today}T00:00:00Z`) }, reopenedAt: null }, select: { date: true } })).map((c) => c.date.toISOString().slice(0, 10)));
  let d = today;
  while (closed.has(d)) d = new Date(new Date(`${d}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
  return d;
}

export { ceilingFor, getMoneySettings };
