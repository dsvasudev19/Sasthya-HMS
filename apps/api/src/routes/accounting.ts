import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withTenant, type PrismaClient } from "@hms/db";
import { checkBooks, fingerprint, getLedgers, LEDGER_KEYS, LEDGERS, nextDay, OPTIONAL_LEDGERS, saveLedgers, tallyLedgers, tallyVouchers, vouchersCsv, type Detail, type LedgerKey, type LedgerNames } from "../accounting";
import { addDays } from "../exports";
import { featureGate } from "../gates";
import { staff, staffGuard, todayIst } from "../guards";
import { httpError } from "../util";
import { pageOf, pageParams } from "../paging";

const ymd = z.string().regex(/^20\d{2}-\d{2}-\d{2}$/);
const what = z.object({ from: ymd.optional(), to: ymd.optional(), sinceLast: z.enum(["true", "false"]).optional(), detail: z.enum(["DAY", "BILL"]).default("DAY") });
const file = z.object({ from: ymd, to: ymd, detail: z.enum(["DAY", "BILL"]), format: z.enum(["TALLY", "CSV"]), names: z.boolean().default(false), /** The same days went out before in the other form. */ otherFormOk: z.boolean().default(false) });

/** Vouchers for the accountant's software. The whole hospital at once, so for people who work in every branch. */
export default async function accountingRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const guard = [featureGate(db, "reports"), staffGuard("exports:read"), staffGuard("billing:read"), staffGuard("branches:all")];

  const range = (r: { from: string; to: string }) => {
    if (r.from > r.to) throw httpError(400, "The first day must not be after the last day");
    if (r.to >= todayIst()) throw httpError(400, "A day can go to the accounts once it is over. Choose yesterday or earlier as the last day.");
    if (new Date(r.to).getTime() - new Date(r.from).getTime() > 400 * 86_400_000) throw httpError(400, "Choose a range of up to 13 months");
    return r;
  };
  /** The same days sent once as daily totals and once bill by bill would be in the books twice: the ids of the two forms differ. */
  const before = (tid: string, r: { from: string; to: string }, detail: Detail) => withTenant(db, tid, async (tx) => {
    const same = await tx.accountingExport.findMany({ where: { fromDate: { lte: new Date(`${r.to}T00:00:00Z`) }, toDate: { gte: new Date(`${r.from}T00:00:00Z`) } }, select: { detail: true } });
    return { again: same.some((x) => x.detail === detail), otherForm: same.some((x) => x.detail !== detail) };
  });

  app.get("/accounting/ledgers", { config: { care: "commercial" }, preHandler: guard }, async (req) => {
    const { names, next } = await withTenant(db, staff(req).tid, async (tx) => ({ names: await getLedgers(tx, staff(req).tid), next: await nextDay(tx) }));
    return { next, ledgers: LEDGER_KEYS.map((key) => ({ key, name: names[key] ?? null, suggested: LEDGERS[key][0], group: LEDGERS[key][1], optional: OPTIONAL_LEDGERS.includes(key) })) };
  });
  app.put("/accounting/ledgers", { config: { care: "normal" }, preHandler: [...guard, staffGuard("settings:write")] }, async (req) => {
    const i = z.object({ ledgers: z.record(z.string(), z.string().trim().max(100)) }).parse(req.body), tenantId = staff(req).tid;
    const names = Object.fromEntries(Object.entries(i.ledgers).filter(([k, v]) => LEDGER_KEYS.includes(k as LedgerKey) && v)) as LedgerNames;
    return withTenant(db, tenantId, async (tx) => {
      await saveLedgers(tx, tenantId, names);
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "settings.accounting", entity: "tenant_settings", meta: names } });
      return { saved: Object.keys(names).length };
    });
  });
  app.get("/accounting/ledgers.xml", { config: { care: "commercial" }, preHandler: guard }, async (req, reply) => {
    const names = await withTenant(db, staff(req).tid, (tx) => getLedgers(tx, staff(req).tid));
    if (!Object.keys(names).length) throw httpError(409, "Give the ledgers their names first");
    return reply.header("content-type", "application/xml; charset=utf-8").header("content-disposition", 'attachment; filename="tally-ledgers.xml"').send(tallyLedgers(names));
  });

  app.get("/accounting/check", { config: { care: "commercial" }, preHandler: guard }, async (req) => {
    const q = what.parse(req.query), tid = staff(req).tid;
    const { names, next } = await withTenant(db, tid, async (tx) => ({ names: await getLedgers(tx, tid), next: await nextDay(tx) })), yesterday = addDays(todayIst(), -1);
    if (q.sinceLast === "true" && !next) throw httpError(409, "Nothing has been exported yet. Choose the first day yourself.", { code: "NO_LAST" });
    if (q.sinceLast === "true" && next! > yesterday) throw httpError(409, "Everything up to yesterday has been exported already.", { code: "NOTHING_NEW" });
    const r = range(q.sinceLast === "true" ? { from: next!, to: yesterday } : { from: q.from ?? yesterday, to: q.to ?? yesterday });
    const { vouchers, ...rest } = await checkBooks(db, tid, { ...r, detail: q.detail, names: false, ledgers: names });
    return { ...r, detail: q.detail, count: vouchers.length, ...(await before(tid, r, q.detail)), ...rest };
  });

  app.post("/accounting/exports", { config: { care: "normal", rateLimit: { max: 20, timeWindow: "1 minute" } }, preHandler: guard }, async (req, reply) => {
    const i = file.parse(req.body), tenantId = staff(req).tid, r = range(i);
    const names = await withTenant(db, tenantId, (tx) => getLedgers(tx, tenantId)), b = await before(tenantId, r, i.detail);
    if (b.otherForm && !i.otherFormOk) throw httpError(409, `Some of these days went out before ${i.detail === "DAY" ? "bill by bill" : "as daily totals"}. In the other form they would be in the accounts twice, unless the earlier vouchers are deleted there first.`, { code: "OTHER_FORM" });
    const c = await checkBooks(db, tenantId, { ...r, detail: i.detail, names: i.names, ledgers: names });
    if (!c.vouchers.length) throw httpError(409, "There is nothing to export for these days");
    if (c.unmapped.length) throw httpError(409, "Some ledgers have no name yet, so the file was not made", { code: "UNMAPPED", unmapped: c.unmapped });
    if (!c.tallies) { req.log.error({ sums: c.sums, lopsided: c.lopsided }, "the accounting export does not add up"); throw httpError(409, "The figures do not add up, so the file was not made. Please tell Swasthya support which days you chose.", { code: "DOES_NOT_TALLY" }); }
    const body = i.format === "TALLY" ? tallyVouchers(c.vouchers, names) : vouchersCsv(c.vouchers, names);
    await withTenant(db, tenantId, async (tx) => {
      const made = await tx.accountingExport.create({ data: { tenantId, fromDate: new Date(`${r.from}T00:00:00Z`), toDate: new Date(`${r.to}T00:00:00Z`), format: i.format, detail: i.detail, withNames: i.names, vouchers: c.vouchers.length, totalPaise: c.totalPaise, sha256: fingerprint(body), createdBy: staff(req).sub } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "export.accounting", entity: "accounting_export", entityId: made.id, meta: { ...r, format: i.format, detail: i.detail, names: i.names, vouchers: c.vouchers.length } } });
    });
    const ext = i.format === "TALLY" ? "xml" : "csv";
    return reply.header("content-type", i.format === "TALLY" ? "application/xml; charset=utf-8" : "text/csv; charset=utf-8").header("cache-control", "private, no-store").header("content-disposition", `attachment; filename="${i.format.toLowerCase()}-${r.from}-to-${r.to}.${ext}"`).send(body);
  });
  app.get("/accounting/exports", { config: { care: "commercial" }, preHandler: guard }, async (req) => {
    const q = z.object(pageParams).parse(req.query);
    const { rows, total } = await withTenant(db, staff(req).tid, async (tx) => ({
      rows: await tx.accountingExport.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 50 }) }),
      total: q.page ? await tx.accountingExport.count() : 0,
    }));
    const people = new Map((await db.identity.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdBy))] } }, select: { id: true, fullName: true } })).map((p) => [p.id, p.fullName]));
    const out = rows.map((r) => ({ id: r.id, from: r.fromDate.toISOString().slice(0, 10), to: r.toDate.toISOString().slice(0, 10), format: r.format, detail: r.detail, withNames: r.withNames, vouchers: r.vouchers, totalPaise: Number(r.totalPaise), at: r.createdAt, by: people.get(r.createdBy) ?? "Staff" }));
    return q.page ? { rows: out, total } : out;
  });
}
