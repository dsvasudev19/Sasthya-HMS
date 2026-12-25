import { createHash } from "node:crypto";
import { splitTax, taxOf } from "@hms/billing-core";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { istDay } from "./billing";
import { addDays, cell, CSV_BOM, type Cell } from "./exports";
import { gstLedger, gstSummary, type LedgerRow } from "./gstReports";
import { moneyBetween } from "./money";
import { getProfile, notesApply, type Seller } from "./tax";

/**
 * The hospital's money as double-entry vouchers, for the accountant's own software.
 *
 * The file for Tally follows its published formats; it has not been tried with a real Tally:
 *   vouchers and their signs  https://help.tallysolutions.com/sample-xml/ (a debit is ISDEEMEDPOSITIVE Yes with a negative AMOUNT; dates are YYYYMMDD)
 *   masters, IMPORTDUPS       https://help.tallysolutions.com/article/DeveloperReference/integration-capabilities/case_study_1.htm
 *   one id for each voucher   https://help.tallysolutions.com/tally-prime/import-data/import-data-faq/ (REMOTEID, and the setting "Overwrite voucher when a
 *                             voucher with same GUID exists", which has to be Yes for a second import to replace instead of double)
 *
 * What makes the figures hold: a day is exported once it is over, and nothing here ever changes a past day. Corrections are bookings of their own, on the
 * day they were made.
 */
export const LEDGERS = {
  SALES_CONSULTATION: ["Consultation fees", "Sales Accounts"], SALES_LAB: ["Laboratory income", "Sales Accounts"], SALES_PHARMACY: ["Medicine sales", "Sales Accounts"], SALES_IPD: ["Inpatient income", "Sales Accounts"], SALES_ER: ["Emergency income", "Sales Accounts"],
  SALES_OT: ["Operation theatre income", "Sales Accounts"], SALES_RADIOLOGY: ["Scan income", "Sales Accounts"], SALES_HEALTH_CARD: ["Health card income", "Sales Accounts"], SALES_PACKAGE: ["Package income", "Sales Accounts"], SALES_OTHER: ["Other hospital income", "Sales Accounts"],
  RETURNS: ["Credit notes and cancelled bills", "Sales Accounts"], DISCOUNT: ["Discounts given", "Indirect Expenses"],
  CGST_OUT: ["Output CGST", "Duties & Taxes"], SGST_OUT: ["Output SGST", "Duties & Taxes"], IGST_OUT: ["Output IGST", "Duties & Taxes"],
  CASH: ["Cash", "Cash-in-Hand"], UPI: ["UPI collections", "Bank Accounts"], CARD: ["Card collections", "Bank Accounts"], BANK: ["Bank", "Bank Accounts"],
  PATIENTS: ["Patients receivable", "Sundry Debtors"], PAYERS: ["Insurers and companies receivable", "Sundry Debtors"], DEPOSITS: ["Patient deposits", "Current Liabilities"],
  TDS: ["TDS deducted by payers", "Current Assets"], WRITE_OFF: ["Bills written off", "Indirect Expenses"],
  PURCHASES: ["Medicine purchases", "Purchase Accounts"], CGST_IN: ["Input CGST", "Duties & Taxes"], SGST_IN: ["Input SGST", "Duties & Taxes"], IGST_IN: ["Input IGST", "Duties & Taxes"], SUPPLIERS: ["Medicine suppliers", "Sundry Creditors"],
} as const satisfies Record<string, readonly [suggested: string, group: string]>;
export type LedgerKey = keyof typeof LEDGERS;
export const LEDGER_KEYS = Object.keys(LEDGERS) as LedgerKey[];
/** Left empty, sales are booked after discount and nothing is lost. */
export const OPTIONAL_LEDGERS: LedgerKey[] = ["DISCOUNT"];
export type LedgerNames = Partial<Record<LedgerKey, string>>;
export type Detail = "DAY" | "BILL";
export type VoucherType = "Sales" | "Credit Note" | "Receipt" | "Payment" | "Journal" | "Purchase";
export interface Voucher { id: string; type: VoucherType; date: string; no: string; narration: string; /** Paise: above zero is a debit, below zero a credit. */ entries: Partial<Record<LedgerKey, number>> }

const KEY = "accounting";
export async function getLedgers(tx: TenantTx, tenantId: string): Promise<LedgerNames> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: KEY } } });
  return (row?.value as { ledgers?: LedgerNames } | undefined)?.ledgers ?? {};
}
export const saveLedgers = (tx: TenantTx, tenantId: string, ledgers: LedgerNames) =>
  tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: KEY } }, update: { value: { ledgers } }, create: { tenantId, key: KEY, value: { ledgers } } });

const day = (d: Date) => new Date(d.getTime() + 19_800_000).toISOString().slice(0, 10), dateOnly = (d: Date) => d.toISOString().slice(0, 10);
const DESK: Record<string, LedgerKey> = { CONSULTATION: "SALES_CONSULTATION", LAB: "SALES_LAB", MEDICINE: "SALES_PHARMACY", CARD_ISSUE: "SALES_HEALTH_CARD", CARD_PLAN: "SALES_HEALTH_CARD" };
/** The same departments as on Overview: a bill made at the desk is split by its lines, any other belongs to the place that made it. */
const salesKey = (r: LedgerRow): LedgerKey => (r.source === "MANUAL" ? DESK[r.kind] ?? "SALES_OTHER" : `SALES_${r.source}` in LEDGERS ? (`SALES_${r.source}` as LedgerKey) : "SALES_OTHER");
const TENDER: Record<string, LedgerKey> = { CASH: "CASH", UPI: "UPI", CARD: "CARD", CHEQUE: "BANK", BANK_TRANSFER: "BANK", INSURANCE: "BANK" };

/** Every rupee of the period, booked twice. For the whole hospital: the books are one, whatever the number of branches. */
export async function makeVouchers(db: PrismaClient, tenantId: string, o: { from: string; to: string; detail: Detail; names: boolean; ledgers: LedgerNames }) {
  const { from, to } = o, at = { gte: istDay(from).from, lt: istDay(to).to }, on = { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) };
  const made = new Map<string, Voucher & { papers: Set<string> }>();
  /** `code` tells apart the vouchers of one day, or of one paper; it is part of the id, so it never changes. */
  const book = (type: VoucherType, code: string, date: string, paper: { id: string; no: string; who?: string | null; what: string }, entries: [LedgerKey, number][]) => {
    const ymd = date.replaceAll("-", ""), id = o.detail === "DAY" ? `${tenantId}-${ymd}-${code}` : `${paper.id}-${code}`;
    const v = made.get(id) ?? { id, type, date, no: o.detail === "DAY" ? `${code}-${ymd}` : paper.no, narration: `${paper.what}${o.detail === "DAY" ? ` of ${ymd.slice(6)}-${ymd.slice(4, 6)}-${ymd.slice(0, 4)}` : ` ${paper.no}${o.names && paper.who ? `, ${paper.who}` : ""}`}`, entries: {}, papers: new Set<string>() };
    v.papers.add(paper.id);
    for (const [k, amount] of entries) v.entries[k] = (v.entries[k] ?? 0) + amount;
    made.set(id, v);
  };

  // ── bills and credit notes: exactly the lines of the GST register ──
  const g = await gstLedger(db, tenantId, from, to);
  let withoutNote = 0;
  for (const r of [...g.rows, ...g.receiptRows, ...g.unwound]) {
    const total = r.valuePaise + taxOf(r), paper = { id: r.docId, no: r.docNo, who: r.customer };
    if (r.sign === 1) {
      const off = o.ledgers.DISCOUNT ? Math.round((r.discountPaise * 100) / (100 + r.gstPercent)) : 0;
      book("Sales", "S", day(r.date), { ...paper, what: "Bills" }, [["PATIENTS", total], ["DISCOUNT", off], [salesKey(r), -r.valuePaise - off], ["CGST_OUT", -r.cgstPaise], ["SGST_OUT", -r.sgstPaise], ["IGST_OUT", -r.igstPaise]]);
    } else book("Credit Note", "C", day(r.date), { ...paper, what: "Credit notes and cancelled bills" }, [["RETURNS", r.valuePaise], ["CGST_OUT", r.cgstPaise], ["SGST_OUT", r.sgstPaise], ["IGST_OUT", r.igstPaise], ["PATIENTS", -total]]);
  }
  // Too late to take the tax back: the whole amount is the hospital's.
  for (const n of g.late) book("Credit Note", "C", day(n.date), { id: n.noteId, no: n.noteNo, what: "Credit notes and cancelled bills" }, [["RETURNS", n.totalPaise], ["PATIENTS", -n.totalPaise]]);

  const bill = { select: { id: true, invoiceNo: true, docType: true, taxPaise: true, seller: true, status: true, totalPaise: true, creditedPaise: true, paidPaise: true, voidedAt: true, customerName: true, patient: { select: { fullName: true } }, _count: { select: { creditNotes: true } } } } as const;
  const who = (i: { customerName: string | null; patient: { fullName: string } | null }) => i.patient?.fullName ?? i.customerName;
  const d = await withTenant(db, tenantId, async (tx) => ({
    payments: await tx.payment.findMany({ where: { businessDate: on }, include: { invoice: bill, companyAllocations: { select: { id: true } }, reverses: { select: { companyAllocations: { select: { id: true } } } } }, orderBy: { id: "asc" } }),
    deposits: await tx.patientAdvance.findMany({ where: { businessDate: on }, include: { patient: { select: { fullName: true } } }, orderBy: { id: "asc" } }),
    refunds: await tx.refund.findMany({ where: { OR: [{ businessDate: on }, { createdAt: at }] }, include: { invoice: bill }, orderBy: { id: "asc" } }),
    depositsBack: await tx.advanceRefund.findMany({ where: { businessDate: on }, include: { advance: { select: { receiptNo: true, patient: { select: { fullName: true } } } } }, orderBy: { id: "asc" } }),
    credits: await tx.invoiceCredit.findMany({ where: { createdAt: at }, include: { invoice: bill }, orderBy: { id: "asc" } }),
    shares: await tx.payerShareMove.findMany({ where: { date: on }, include: { invoice: bill }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    claimOver: await tx.claimSettlement.findMany({ where: { createdAt: at, advancePaise: { gt: 0 } }, select: { id: true, advancePaise: true, createdAt: true, claim: { select: { claimNo: true } } } }),
    companyOver: await tx.companyAllocation.findMany({ where: { createdAt: at }, select: { id: true, amountPaise: true, createdAt: true, payment: { select: { amountPaise: true } } } }),
    grns: await tx.goodsReceipt.findMany({ where: { createdAt: at }, include: { supplier: { select: { name: true, gstin: true } }, branch: { select: { gstin: true } }, lines: { select: { qty: true, costPaise: true, gstPercent: true } } }, orderBy: { id: "asc" } }),
    supplierPaid: await tx.supplierPayment.findMany({ where: { paidAt: at }, include: { supplier: { select: { name: true } } }, orderBy: { id: "asc" } }),
    // Goods or money given back on a bill of which a part had been written off or deducted as tax.
    twice: await tx.invoice.findMany({ where: { status: { not: "VOID" }, credits: { some: { kind: { in: ["TDS", "WRITE_OFF"] } } }, creditNotes: { some: { createdAt: at } } }, include: { patient: { select: { fullName: true } }, credits: { select: { kind: true, amountPaise: true, createdAt: true } }, refunds: { select: { amountPaise: true, createdAt: true } }, creditNotes: { select: { id: true, noteNo: true, totalPaise: true, createdAt: true }, orderBy: { createdAt: "asc" } } } }),
    unmatched: await tx.unmatchedPayment.count({ where: { status: "OPEN" } }),
    profile: await getProfile(tx, tenantId, ""),
    branchIds: (await tx.branch.findMany({ select: { id: true } })).map((b) => b.id),
  }));

  // ── money ──
  for (const p of d.payments) {
    const paper = { id: p.id, no: `${p.invoice.invoiceNo}/${p.id.slice(-6)}`, who: who(p.invoice) };
    if (p.kind === "ADVANCE") { book("Journal", "J", dateOnly(p.businessDate), { ...paper, what: "Deposits used, payers' shares and adjustments" }, [["DEPOSITS", p.amountPaise], ["PATIENTS", -p.amountPaise]]); continue; }
    const from = p.method === "INSURANCE" || p.companyAllocations.length || p.reverses?.companyAllocations.length ? "PAYERS" : "PATIENTS";
    const entries: [LedgerKey, number][] = [[TENDER[p.method] ?? "BANK", p.amountPaise], [from, -p.amountPaise]];
    if (p.reversesId) book("Payment", "P", dateOnly(p.businessDate), { ...paper, what: "Money given back and cheques returned" }, entries); else book("Receipt", "R", dateOnly(p.businessDate), { ...paper, what: "Money received" }, entries);
  }
  for (const a of d.deposits) book("Receipt", "R", dateOnly(a.businessDate), { id: a.id, no: a.receiptNo, who: a.patient.fullName, what: "Money received" }, [[TENDER[a.method] ?? "BANK", a.amountPaise], ["DEPOSITS", -a.amountPaise]]);
  for (const r of d.depositsBack) book("Payment", "P", dateOnly(r.businessDate), { id: r.id, no: r.voucherNo, who: r.advance.patient.fullName, what: "Money given back and cheques returned" }, [["DEPOSITS", r.amountPaise], [TENDER[r.method] ?? "BANK", -r.amountPaise]]);
  const hasNote = (i: { docType: string; taxPaise: number; seller: unknown; _count: { creditNotes: number } }) => i._count.creditNotes > 0 || notesApply(i, (i.seller as Seller | null)?.status);
  const giveUp = (id: string, no: string, date: string, i: Parameters<typeof who>[0], amount: number) => { withoutNote += amount; book("Credit Note", "C", date, { id, no, who: who(i), what: "Credit notes and cancelled bills" }, [["RETURNS", amount], ["PATIENTS", -amount]]); };
  const within = (x: string) => x >= from && x <= to;
  for (const r of d.refunds) {
    const paper = { id: r.id, no: `${r.invoice.invoiceNo}/${r.id.slice(-6)}`, who: who(r.invoice) }, made = day(r.createdAt), paid = dateOnly(r.businessDate);
    if (r.kind === "PAID_OUT" && within(paid)) book("Payment", "P", paid, { ...paper, what: "Money given back and cheques returned" }, [["PATIENTS", r.amountPaise], [TENDER[r.method] ?? "BANK", -r.amountPaise]]);
    if (r.kind !== "PAID_OUT" && within(made)) book("Journal", "J", made, { ...paper, what: "Deposits used, payers' shares and adjustments" }, [["PATIENTS", r.amountPaise], ["DEPOSITS", -r.amountPaise]]);
    // A plain receipt has no credit note, so the bill itself has to come down by what was given back.
    if (within(made) && !hasNote(r.invoice)) giveUp(r.id, paper.no, made, r.invoice, r.amountPaise);
  }
  // Refunding all that was paid also closes what was never paid. With a credit note, the note covers it.
  const closed = new Map(d.refunds.filter((r) => r.invoice.status === "REFUNDED" && !hasNote(r.invoice)).map((r) => [r.invoiceId, r]));
  for (const [id, r] of closed) {
    const left = r.invoice.totalPaise - r.invoice.creditedPaise - r.invoice.paidPaise, last = await withTenant(db, tenantId, (tx) => tx.refund.findFirst({ where: { invoiceId: id }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }));
    if (left > 0 && last && within(day(last.createdAt))) giveUp(id, `${r.invoice.invoiceNo}/closed`, day(last.createdAt), r.invoice, left);
  }

  // ── what moves without money ──
  const journal = (id: string, no: string, date: Date, whose: string | null, entries: [LedgerKey, number][]) => book("Journal", "J", day(date), { id, no, who: whose, what: "Deposits used, payers' shares and adjustments" }, entries);
  for (const c of d.credits) {
    if (c.kind === "RETURN") { if (!hasNote(c.invoice) && !(c.invoice.status === "VOID" && c.invoice.voidedAt && c.invoice.voidedAt < at.lt)) giveUp(c.id, `${c.invoice.invoiceNo}/${c.id.slice(-6)}`, day(c.createdAt), c.invoice, c.amountPaise); continue; } // with a credit note, the note is the booking
    journal(c.id, `${c.invoice.invoiceNo}/${c.id.slice(-6)}`, c.createdAt, who(c.invoice), c.kind === "TDS" ? [["TDS", c.amountPaise], ["PAYERS", -c.amountPaise]] : [["WRITE_OFF", c.amountPaise], ["PATIENTS", -c.amountPaise]]);
  }
  for (const m of d.shares) book("Journal", "J", dateOnly(m.date), { id: m.id, no: `${m.invoice.invoiceNo}/${m.id.slice(-6)}`, who: who(m.invoice), what: "Deposits used, payers' shares and adjustments" }, [["PAYERS", m.amountPaise], ["PATIENTS", -m.amountPaise]]);
  // A payer paid what the patient had already paid: the money went to a deposit, so the bill is settled by the patient and not by the payer.
  for (const c of d.claimOver) journal(c.id, `${c.claim.claimNo}/${c.id.slice(-6)}`, c.createdAt, null, [["PATIENTS", c.advancePaise], ["PAYERS", -c.advancePaise]]);
  for (const c of d.companyOver) { const over = c.amountPaise - (c.payment?.amountPaise ?? 0); if (over > 0) journal(c.id, `COMPANY/${c.id.slice(-6)}`, c.createdAt, null, [["PATIENTS", over], ["PAYERS", -over]]); }

  // A plain receipt cancelled now, of which goods came back before this period: that part has been taken off already.
  const undone = new Map(g.unwound.filter((r) => r.sign === -1).map((r) => [r.docId, r]));
  if (undone.size) for (const c of await withTenant(db, tenantId, (tx) => tx.invoiceCredit.findMany({ where: { invoiceId: { in: [...undone.keys()] }, kind: "RETURN", createdAt: { lt: at.gte } } }))) { const r = undone.get(c.invoiceId)!; giveUp(`${c.id}-undone`, `${r.docNo}/${c.id.slice(-6)}`, day(r.date), { customerName: r.customer, patient: null }, -c.amountPaise); }

  // Such a note can cover more than was given back or was still open: the part given up before. That part is not given up a second time.
  let noteOver = 0;
  for (const i of d.twice) {
    const until = (t: Date) => {
      const add = (xs: { amountPaise: number; createdAt: Date }[]) => xs.reduce((a, x) => a + (x.createdAt < t ? x.amountPaise : 0), 0), closed = i.status === "REFUNDED" && [...i.refunds, ...i.creditNotes, ...i.credits].every((x) => x.createdAt < t);
      return add(i.creditNotes.map((n) => ({ amountPaise: n.totalPaise, createdAt: n.createdAt }))) - add(i.credits.filter((c) => c.kind === "RETURN")) - add(i.refunds) - (closed ? i.totalPaise - i.creditedPaise - i.paidPaise : 0);
    };
    const over = until(at.lt) - until(at.gte), last = i.creditNotes.filter((n) => n.createdAt < at.lt).at(-1)!;
    if (!over) continue;
    noteOver += over;
    book("Credit Note", "C", day(last.createdAt), { id: `${last.id}-over`, no: `${last.noteNo}/part`, who: who(i), what: "Credit notes and cancelled bills" }, [["PATIENTS", over], ["RETURNS", -over]]);
  }

  // ── medicines bought ──
  let withoutRate = 0;
  for (const x of d.grns) {
    const own = x.branch.gstin ?? d.profile.gstin, theirs = x.supplier.gstin, sum = { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
    // Tax can be set apart only when both sides are registered. A line without a rate stays whole in purchases rather than guessed.
    if (own && theirs && d.profile.gstStatus !== "COMPOSITION") for (const l of x.lines) { if (l.gstPercent === null) { withoutRate++; continue; } const t = splitTax(l.qty * l.costPaise, l.gstPercent, own.slice(0, 2) !== theirs.slice(0, 2)); sum.cgstPaise += t.cgstPaise; sum.sgstPaise += t.sgstPaise; sum.igstPaise += t.igstPaise; }
    book("Purchase", "B", day(x.createdAt), { id: x.id, no: x.grnNo, what: `Medicines bought${o.detail === "BILL" ? ` from ${x.supplier.name}${x.billNo ? `, bill ${x.billNo}` : ""},` : ""}` }, [["PURCHASES", x.totalPaise - sum.cgstPaise - sum.sgstPaise - sum.igstPaise], ["CGST_IN", sum.cgstPaise], ["SGST_IN", sum.sgstPaise], ["IGST_IN", sum.igstPaise], ["SUPPLIERS", -x.totalPaise]]);
  }
  for (const p of d.supplierPaid) book("Payment", "PS", day(p.paidAt), { id: p.id, no: `SUPPLIER/${p.id.slice(-6)}`, what: `Paid to suppliers${o.detail === "BILL" ? `: ${p.supplier.name},` : ""}` }, [["SUPPLIERS", p.amountPaise], [TENDER[p.method] ?? "BANK", -p.amountPaise]]);

  const vouchers = [...made.values()].map(({ papers: _, ...v }) => ({ ...v, entries: Object.fromEntries(Object.entries(v.entries).filter(([, x]) => x !== 0)) as Voucher["entries"] })).filter((v) => Object.keys(v.entries).length > 0)
    .sort((a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
  return { vouchers, gst: g, withoutNotePaise: withoutNote, noteOverPaise: noteOver, withoutRate, unmatched: d.unmatched, branchIds: d.branchIds };
}

const debit = (v: Voucher) => Object.values(v.entries).reduce((a, x) => a + Math.max(0, x), 0);
export interface SumLine { what: string; books: number; elsewhere: number }

/** The report before the download: the same money, added up a second way. */
export async function checkBooks(db: PrismaClient, tenantId: string, o: { from: string; to: string; detail: Detail; names: boolean; ledgers: LedgerNames }) {
  const m = await makeVouchers(db, tenantId, o), g = gstSummary(m.gst).totals.net;
  const total = new Map<LedgerKey, { debitPaise: number; creditPaise: number }>();
  for (const v of m.vouchers) for (const [k, x] of Object.entries(v.entries) as [LedgerKey, number][]) { const t = total.get(k) ?? { debitPaise: 0, creditPaise: 0 }; if (x > 0) t.debitPaise += x; else t.creditPaise -= x; total.set(k, t); }
  const net = (...keys: LedgerKey[]) => keys.reduce((a, k) => a + (total.get(k)?.debitPaise ?? 0) - (total.get(k)?.creditPaise ?? 0), 0);
  const value = (rows: LedgerRow[]) => rows.reduce((a, r) => a + r.sign * r.valuePaise, 0), late = m.gst.late.reduce((a, n) => a + n.totalPaise, 0);
  const reconcile = [
    { what: "Sales in the GST summary, before tax", paise: g.valuePaise }, { what: "Plain receipts, which are in no GST return", paise: value(m.gst.receiptRows) }, { what: "Bills without tax that were cancelled on a later day", paise: value(m.gst.unwound) },
    { what: "Credit notes too late for GST", paise: -late }, { what: "Given back on plain receipts", paise: -m.withoutNotePaise }, { what: "Part of credit notes that had been written off or deducted as tax before", paise: m.noteOverPaise },
  ].filter((x, i) => i === 0 || x.paise !== 0);
  const { book, supplier } = await withTenant(db, tenantId, async (tx) => ({ book: await moneyBetween(tx, m.branchIds, o.from, o.to), supplier: await tx.supplierPayment.groupBy({ by: ["method"], where: { paidAt: { gte: istDay(o.from).from, lt: istDay(o.to).to } }, _sum: { amountPaise: true } }) }));
  const tender = (k: LedgerKey) => Object.entries(TENDER).filter(([, l]) => l === k).reduce((a, [t]) => a + (book.byMethod[t] ?? 0) - (supplier.find((s) => s.method === t)?._sum.amountPaise ?? 0), 0);
  const sums: SumLine[] = [
    { what: "Sales before tax", books: -net(...LEDGER_KEYS.filter((k) => k.startsWith("SALES_")), "RETURNS", "DISCOUNT"), elsewhere: reconcile.reduce((a, x) => a + x.paise, 0) },
    { what: "CGST", books: -net("CGST_OUT"), elsewhere: g.cgstPaise }, { what: "SGST", books: -net("SGST_OUT"), elsewhere: g.sgstPaise }, { what: "IGST", books: -net("IGST_OUT"), elsewhere: g.igstPaise },
    ...([["CASH", "Cash"], ["UPI", "UPI"], ["CARD", "Card"], ["BANK", "Cheque, transfer and insurance"]] as const).map(([k, what]) => ({ what, books: net(k), elsewhere: tender(k) })),
  ];
  const unmapped = [...total.keys()].filter((k) => !o.ledgers[k]).sort((a, b) => LEDGER_KEYS.indexOf(a) - LEDGER_KEYS.indexOf(b));
  const lopsided = m.vouchers.filter((v) => Object.values(v.entries).reduce((a, x) => a + x, 0) !== 0).length, tallies = lopsided === 0 && sums.every((s) => s.books === s.elsewhere);
  const types = new Map<VoucherType, { count: number; totalPaise: number }>();
  for (const v of m.vouchers) { const t = types.get(v.type) ?? { count: 0, totalPaise: 0 }; types.set(v.type, { count: t.count + 1, totalPaise: t.totalPaise + debit(v) }); }
  return {
    vouchers: m.vouchers, tallies, lopsided, unmapped, sums, reconcile, totalPaise: m.vouchers.reduce((a, v) => a + debit(v), 0),
    types: [...types].map(([type, t]) => ({ type, ...t })), ledgers: LEDGER_KEYS.filter((k) => total.has(k)).map((key) => ({ key, name: o.ledgers[key] ?? null, ...total.get(key)! })),
    purchaseLinesWithoutRate: m.withoutRate, unmatchedPayments: m.unmatched, undecidedPaise: gstSummary(m.gst).attention.undecidedPaise,
  };
}

// ───────────── files ─────────────
const xml = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const rs = (p: number) => `${p < 0 ? "-" : ""}${Math.floor(Math.abs(p) / 100)}.${String(Math.abs(p) % 100).padStart(2, "0")}`;
/** Two of our lines may go to one ledger of theirs (UPI and card to the same bank). Debits first, which is how vouchers are read. */
const named = (v: Voucher, names: LedgerNames) => { const by = new Map<string, number>(); for (const [k, x] of Object.entries(v.entries) as [LedgerKey, number][]) by.set(names[k]!, (by.get(names[k]!) ?? 0) + x); return [...by].filter(([, x]) => x !== 0).sort((a, b) => b[1] - a[1]); };

export function tallyVouchers(vouchers: Voucher[], names: LedgerNames): string {
  const one = (v: Voucher) => `<TALLYMESSAGE><VOUCHER REMOTEID="${xml(v.id)}" VCHTYPE="${v.type}" ACTION="Create"><DATE>${v.date.replaceAll("-", "")}</DATE><VOUCHERTYPENAME>${v.type}</VOUCHERTYPENAME><VOUCHERNUMBER>${xml(v.no)}</VOUCHERNUMBER><NARRATION>${xml(v.narration)}</NARRATION><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW><ISINVOICE>No</ISINVOICE>
${named(v, names).map(([name, x]) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${xml(name)}</LEDGERNAME><ISDEEMEDPOSITIVE>${x > 0 ? "Yes" : "No"}</ISDEEMEDPOSITIVE><AMOUNT>${rs(-x)}</AMOUNT></ALLLEDGERENTRIES.LIST>`).join("\n")}
</VOUCHER></TALLYMESSAGE>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Import</TALLYREQUEST><TYPE>Data</TYPE><ID>Vouchers</ID></HEADER><BODY><DESC></DESC><DATA>\n${vouchers.map(one).join("\n")}\n</DATA></BODY></ENVELOPE>\n`;
}
/** The ledgers themselves, for a Tally company that does not have them yet. One that is there already is left as it is. */
export function tallyLedgers(names: LedgerNames): string {
  const seen = new Set<string>(), all = LEDGER_KEYS.flatMap((k) => { const n = names[k]; if (!n || seen.has(n.toLowerCase())) return []; seen.add(n.toLowerCase()); return [{ n, group: LEDGERS[k][1] }]; });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Import</TALLYREQUEST><TYPE>Data</TYPE><ID>All Masters</ID></HEADER><BODY><DESC><STATICVARIABLES><IMPORTDUPS>@@DUPIGNORECOMBINE</IMPORTDUPS></STATICVARIABLES></DESC><DATA>\n${all.map((l) => `<TALLYMESSAGE><LEDGER NAME="${xml(l.n)}" ACTION="Create"><NAME>${xml(l.n)}</NAME><PARENT>${xml(l.group)}</PARENT></LEDGER></TALLYMESSAGE>`).join("\n")}\n</DATA></BODY></ENVELOPE>\n`;
}
export function vouchersCsv(vouchers: Voucher[], names: LedgerNames): string {
  const rows: Cell[][] = vouchers.flatMap((v) => named(v, names).map(([name, x]): Cell[] => [v.date, v.type, v.no, name, x > 0 ? rs(x) : "", x < 0 ? rs(-x) : "", v.narration, v.id]));
  return `${CSV_BOM}${[["Date", "Voucher type", "Voucher no", "Ledger", "Debit (Rs)", "Credit (Rs)", "Narration", "Voucher id"], ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}
export const fingerprint = (body: string) => createHash("sha256").update(body).digest("hex");

/** Where the next file starts: the day after the last one ended. Null when nothing has gone out yet. */
export async function nextDay(tx: TenantTx): Promise<string | null> {
  const last = await tx.accountingExport.findFirst({ orderBy: { toDate: "desc" }, select: { toDate: true } });
  return last && addDays(dateOnly(last.toDate), 1);
}
