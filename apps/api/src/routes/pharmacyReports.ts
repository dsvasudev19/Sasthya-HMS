import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withTenant, type PrismaClient } from "@hms/db";
import { istDay } from "../billing";
import { toCsv } from "../exports";
import { featureGate } from "../gates";
import { staff, staffGuard, todayIst } from "../guards";
import { registerPdf, registerRows } from "../registers";
import { addDays, startOfToday } from "../stock";
import { issuerOf } from "../tax";
import { pageOf, pageParams } from "../paging";

const range = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

export default async function pharmacyReportRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", featureGate(db, "pharmacy"));

  // Sales, returns, payment mix, best sellers and margin for a date range (default: this month), for the branches in view.
  app.get("/pharmacy/reports/sales", { config: { care: "commercial" }, preHandler: staffGuard("pharmacy:reports") }, async (req) => {
    const q = range.parse(req.query);
    const today = todayIst();
    const from = istDay(q.from ?? `${today.slice(0, 8)}01`).from;
    const to = istDay(q.to ?? today).to;
    const ids = req.access!.branchIds;
    return withTenant(db, staff(req).tid, async (tx) => {
      const [totals] = await tx.$queryRaw<{ bills: bigint; total: bigint; tax: bigint }[]>`
        SELECT count(*) AS bills, COALESCE(sum(total_paise), 0) AS total, COALESCE(sum(tax_paise), 0) AS tax FROM hms.invoices
        WHERE source = 'PHARMACY' AND status <> 'VOID' AND branch_id = ANY(${ids}::uuid[]) AND created_at >= ${from} AND created_at < ${to}`;
      const byDay = await tx.$queryRaw<{ day: string; total: bigint; bills: bigint }[]>`
        SELECT to_char((created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day, sum(total_paise) AS total, count(*) AS bills FROM hms.invoices
        WHERE source = 'PHARMACY' AND status <> 'VOID' AND branch_id = ANY(${ids}::uuid[]) AND created_at >= ${from} AND created_at < ${to} GROUP BY 1 ORDER BY 1`;
      const byMethod = await tx.$queryRaw<{ method: string; total: bigint }[]>`
        SELECT CASE WHEN p.kind = 'ADVANCE' THEN 'ADVANCE' ELSE p.method::text END AS method, sum(p.amount_paise) AS total FROM hms.payments p JOIN hms.invoices i ON i.id = p.invoice_id
        WHERE i.source = 'PHARMACY' AND i.branch_id = ANY(${ids}::uuid[]) AND p.received_at >= ${from} AND p.received_at < ${to} GROUP BY 1`;
      const top = await tx.$queryRaw<{ medicine_id: string; name: string; strength: string | null; qty: bigint; revenue: bigint; cost: bigint | null; unknown: bigint }[]>`
        SELECT m.id AS medicine_id, m.name, m.strength, sum(dl.qty) AS qty, sum(dl.amount_paise) AS revenue,
               sum(CASE WHEN sb.cost_paise IS NOT NULL THEN dl.qty * sb.cost_paise END) AS cost, count(*) FILTER (WHERE sb.cost_paise IS NULL) AS unknown
        FROM hms.dispense_lines dl JOIN hms.dispenses d ON d.id = dl.dispense_id JOIN hms.medicines m ON m.id = dl.medicine_id JOIN hms.stock_batches sb ON sb.id = dl.batch_id
        WHERE d.voided_at IS NULL AND d.branch_id = ANY(${ids}::uuid[]) AND d.created_at >= ${from} AND d.created_at < ${to} GROUP BY m.id, m.name, m.strength ORDER BY revenue DESC LIMIT 15`;
      const returns = await tx.saleReturn.aggregate({ where: { branchId: { in: ids }, createdAt: { gte: from, lt: to } }, _sum: { amountPaise: true, creditPaise: true }, _count: { _all: true } });
      const returnsPaise = (returns._sum.amountPaise ?? 0) + (returns._sum.creditPaise ?? 0); // handed back, and taken off what was owed
      // Only where the cost of the batch is known: a sale without one would otherwise count as all profit. Discounts on the bill come off first, in proportion.
      const [profit] = await tx.$queryRaw<{ known: number; cost: number; sold: number }[]>`
        SELECT COALESCE(sum(CASE WHEN sb.cost_paise IS NOT NULL THEN dl.amount_paise * i.total_paise::numeric / NULLIF(i.subtotal_paise, 0) END), 0)::float8 AS known,
               COALESCE(sum(dl.qty * sb.cost_paise), 0)::float8 AS cost, COALESCE(sum(dl.amount_paise * i.total_paise::numeric / NULLIF(i.subtotal_paise, 0)), 0)::float8 AS sold
        FROM hms.dispense_lines dl JOIN hms.dispenses d ON d.id = dl.dispense_id JOIN hms.invoices i ON i.id = d.invoice_id JOIN hms.stock_batches sb ON sb.id = dl.batch_id
        WHERE d.voided_at IS NULL AND i.status <> 'VOID' AND d.branch_id = ANY(${ids}::uuid[]) AND d.created_at >= ${from} AND d.created_at < ${to}`;
      const known = Math.round(profit?.known ?? 0), margin = known - Math.round(profit?.cost ?? 0);
      return {
        from: from.toISOString(), to: to.toISOString(),
        bills: Number(totals?.bills ?? 0), totalPaise: Number(totals?.total ?? 0), taxPaise: Number(totals?.tax ?? 0),
        returnsPaise, returnsCount: returns._count._all,
        netPaise: Number(totals?.total ?? 0) - returnsPaise,
        byDay: byDay.map((d) => ({ day: d.day, totalPaise: Number(d.total), bills: Number(d.bills) })),
        byMethod: byMethod.map((m) => ({ method: m.method, totalPaise: Number(m.total) })),
        topItems: top.map((t) => ({ medicineId: t.medicine_id, name: `${t.name}${t.strength ? ` ${t.strength}` : ""}`, qty: Number(t.qty), revenuePaise: Number(t.revenue), marginPaise: t.cost === null || Number(t.unknown) > 0 ? null : Number(t.revenue) - Number(t.cost) })),
        /** Of everything sold, at MRP less discount and with GST in both the price and the cost. `marginCoversPercent` says how much of the sales has a known cost. */
        marginPaise: margin, marginPercent: known > 0 ? Math.round((margin / known) * 1000) / 10 : null, marginCoversPercent: profit?.sold ? Math.round((known / profit.sold) * 100) : 0,
      };
    });
  });

  // What the stock on the shelf is worth, at cost and at selling price.
  app.get("/pharmacy/reports/stock-value", { config: { care: "commercial" }, preHandler: staffGuard("pharmacy:reports") }, async (req) => {
    const q = z.object(pageParams).parse(req.query);
    const ids = req.access!.branchIds;
    return withTenant(db, staff(req).tid, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; name: string; strength: string | null; qty: bigint; at_cost: bigint | null; at_price: bigint; no_cost: bigint | null }[]>`
        SELECT m.id, m.name, m.strength, sum(sb.qty_on_hand) AS qty, sum(sb.qty_on_hand * COALESCE(sb.cost_paise, 0)) AS at_cost, sum(sb.qty_on_hand * m.price_paise) AS at_price, sum(sb.qty_on_hand) FILTER (WHERE sb.cost_paise IS NULL) AS no_cost
        FROM hms.stock_batches sb JOIN hms.medicines m ON m.id = sb.medicine_id
        WHERE sb.branch_id = ANY(${ids}::uuid[]) AND sb.qty_on_hand > 0 AND sb.expiry_date > ${todayIst()}::date GROUP BY m.id, m.name, m.strength ORDER BY at_price DESC, m.id`;
      const items = rows.map((r) => ({ medicineId: r.id, name: `${r.name}${r.strength ? ` ${r.strength}` : ""}`, qty: Number(r.qty), costValuePaise: Number(r.at_cost ?? 0), sellingValuePaise: Number(r.at_price), costUnknown: Number(r.no_cost ?? 0) > 0 }));
      const values = { costValuePaise: items.reduce((a, i) => a + i.costValuePaise, 0), sellingValuePaise: items.reduce((a, i) => a + i.sellingValuePaise, 0) };
      if (!q.page) return { items, ...values };
      const { skip, take } = pageOf(q);
      return { rows: items.slice(skip, skip + take), total: items.length, unknown: items.filter((i) => i.costUnknown).length, ...values };
    });
  });

  // The registers a drug inspector may ask for. Not a business report: it stays open whatever the plan says.
  app.get("/pharmacy/registers", { preHandler: staffGuard("pharmacy:reports") }, async (req, reply) => {
    const q = range.extend({ schedule: z.enum(["H1", "X", "H"]).default("H1"), format: z.enum(["json", "pdf", "csv"]).default("json"), ...pageParams }).parse(req.query);
    const today = todayIst(), from = q.from ?? `${today.slice(0, 8)}01`, to = q.to ?? today;
    const tenantId = staff(req).tid;
    const data = await withTenant(db, tenantId, async (tx) => {
      const window = { from: istDay(from).from, to: istDay(to).to }, branchIds = req.access!.branchIds;
      const rows = await registerRows(tx, { ...window, branchIds, classes: [q.schedule] });
      // Sold while the medicine was only marked "scheduled": they may belong in the H1 register, and only the pharmacist can say.
      const unclassified = await tx.dispenseLine.count({ where: { OR: [{ scheduleClass: "UNCLASSIFIED" }, { scheduleClass: null, medicine: { scheduleDrug: true } }], dispense: { createdAt: { gte: window.from, lt: window.to }, branchId: { in: branchIds } } } });
      if (q.format !== "json") await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "pharmacy.register", entity: "register", entityId: q.schedule, meta: { from, to, rows: rows.length } } });
      return { rows, unclassified, seller: (await issuerOf(tx, tenantId, req.access!.branchId)).seller };
    });
    if (q.format === "json") {
      const head = { from, to, schedule: q.schedule, unclassified: data.unclassified };
      if (!q.page) return { ...head, rows: data.rows };
      // A page of the screen only: the PDF and the spreadsheet always hold every line.
      const { skip, take } = pageOf(q);
      return { ...head, rows: data.rows.slice(skip, skip + take), total: data.rows.length };
    }
    const name = `schedule-${q.schedule.toLowerCase()}-register-${from}-to-${to}`;
    if (q.format === "csv") {
      const csv = toCsv(["Date", "Branch", "Bill", "Patient", "Patient address", "Prescriber", "Prescriber address", "Prescriber reg. no.", "Medicine", "Maker", "Batch", "Expiry", "Quantity", "Returned later"],
        data.rows.map((x) => [new Date(x.date.getTime() + 19_800_000).toISOString().slice(0, 10), x.branch, x.billNo, x.patient, x.patientAddress, x.prescriber, x.prescriberAddress, x.prescriberRegNo, x.medicine, x.maker, x.batchNo, x.expiry.toISOString().slice(0, 10), x.qty, x.returnedQty]));
      return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${name}.csv"`).header("cache-control", "private, no-store").send(csv);
    }
    const pdf = await registerPdf(data.rows, { title: `Schedule ${q.schedule} register`, from, to, seller: data.seller });
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${name}.pdf"`).header("cache-control", "private, no-store").send(pdf);
  });

  // Batches that expire soon, with the value that would be lost.
  app.get("/pharmacy/reports/expiry", { preHandler: staffGuard("pharmacy:reports") }, async (req) => {
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(90), ...pageParams }).parse(req.query), { days } = q;
    return withTenant(db, staff(req).tid, async (tx) => {
      const today = startOfToday();
      const where = { branchId: { in: req.access!.branchIds }, qtyOnHand: { gt: 0 }, expiryDate: { lte: addDays(today, days) } };
      const batches = await tx.stockBatch.findMany({
        where,
        include: { medicine: { select: { name: true, strength: true } }, branch: { select: { code: true } } },
        orderBy: [{ expiryDate: "asc" }, { id: "asc" }],
        ...(q.page ? pageOf(q) : {}),
      });
      const rows = batches.map((b) => ({ id: b.id, medicine: `${b.medicine.name}${b.medicine.strength ? ` ${b.medicine.strength}` : ""}`, branch: b.branch.code, batchNo: b.batchNo, expiryDate: b.expiryDate, qtyOnHand: b.qtyOnHand, expired: b.expiryDate <= today, atRiskPaise: b.qtyOnHand * (b.costPaise ?? 0) }));
      if (!q.page) return rows;
      const cost = await tx.stockBatch.findMany({ where, select: { qtyOnHand: true, costPaise: true, expiryDate: true } });
      const sum = (l: typeof cost) => l.reduce((n, b) => n + b.qtyOnHand * (b.costPaise ?? 0), 0);
      return { rows, total: cost.length, atRiskPaise: sum(cost), expiredPaise: sum(cost.filter((b) => b.expiryDate <= today)) };
    });
  });
}
