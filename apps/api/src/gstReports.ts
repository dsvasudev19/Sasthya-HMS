import { DOC_TITLE, GST_STATES, linesWithTax, taxOf, type DocType, type TaxSplit } from "@hms/billing-core";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { istDay } from "./billing";
import type { Seller } from "./tax";

/** An inter-State sale to someone without a GSTIN is listed bill by bill above this value (FORM GSTR-1, table 5; Notification 12/2024-Central Tax, from 1 Aug 2024). */
const LARGE_BILL_PAISE = 10_000_000;

/** One line of one bill or credit note. Credit notes count backwards. */
export interface LedgerRow extends TaxSplit {
  sign: 1 | -1; docId: string; docNo: string; docTitle: string; against: string | null; date: Date; branch: string; gstin: string; customer: string; customerGstin: string | null; place: string | null;
  kind: string; discountPaise: number; category: string; gstPercent: number; hsn: string | null; unit: string | null; quantity: number; source: string; status: string; /** The whole bill, to tell a large inter-State bill. */ billPaise: number;
}
export interface Ledger { rows: LedgerRow[]; cancelled: { docNo: string; date: Date; branch: string; docTitle: string }[]; late: { noteId: string; noteNo: string; against: string; date: Date; taxPaise: number; totalPaise: number }[]; receipts: { bills: number; totalPaise: number; taxablePaise: number };
  /** Bills of a hospital that is not registered: on the register so that no bill is missing, never in a return figure. */ receiptRows: LedgerRow[];
  /** For the accounts only: bills cancelled without a credit note. A return leaves them out altogether; the books show the bill on its day and take it back on the day it was cancelled, unless both are in this range. */ unwound: LedgerRow[] }

const PAGE = 1000;

/**
 * Every line of every bill and credit note dated in the range. A cancelled bill that got a credit note stays in, with the note against it, so a month already
 * reported never changes; one cancelled without tax simply drops out. Receipts of a hospital that is not registered are only counted.
 */
export async function gstLedger(db: PrismaClient, tenantId: string, from: string, to: string, branchIds?: string[]): Promise<Ledger> {
  const range = { gte: istDay(from).from, lt: istDay(to).to }, scope = branchIds ? { branchId: { in: branchIds } } : {};
  const out: Ledger = { rows: [], cancelled: [], late: [], receipts: { bills: 0, totalPaise: 0, taxablePaise: 0 }, receiptRows: [], unwound: [] };
  const select = { id: true, invoiceNo: true, docType: true, createdAt: true, seller: true, customerName: true, customerGstin: true, placeOfSupply: true, source: true, status: true, totalPaise: true, discountPaise: true, taxPaise: true, patient: { select: { fullName: true } }, branch: { select: { code: true } } } as const;
  const lineSelect = { id: true, kind: true, amountPaise: true, gstPercent: true, taxCategory: true, hsnSac: true, unitLabel: true, quantity: true, discountPaise: true, valuePaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true } as const;
  const head = (i: { id: string; invoiceNo: string; docType: string; seller: unknown; customerName: string | null; customerGstin: string | null; placeOfSupply: string | null; source: string; status: string; totalPaise: number; patient: { fullName: string } | null; branch: { code: string } }) => ({
    branch: i.branch.code, gstin: (i.seller as Seller | null)?.gstin ?? "", customer: i.patient?.fullName ?? i.customerName ?? "Walk-in", customerGstin: i.customerGstin, place: i.placeOfSupply ?? (i.seller as Seller | null)?.stateCode ?? null, source: i.source, status: i.status, billPaise: i.totalPaise,
  });
  const each = async <T extends { id: string }>(read: (tx: TenantTx, after?: string) => Promise<T[]>, use: (x: T) => void) => {
    for (let after: string | undefined; ;) { const page = await withTenant(db, tenantId, (tx) => read(tx, after)); page.forEach(use); if (page.length < PAGE) return; after = page.at(-1)!.id; }
  };
  const next = (after?: string) => ({ orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }], take: PAGE, ...(after ? { cursor: { id: after }, skip: 1 } : {}) });

  await each((tx, after) => tx.invoice.findMany({ where: { ...scope, createdAt: range }, select: { ...select, lines: { select: lineSelect }, creditNotes: { where: { kind: "VOID" }, select: { id: true } } }, ...next(after) }), (i) => {
    const title = DOC_TITLE[i.docType as DocType | "INVOICE"];
    if (i.status === "VOID") out.cancelled.push({ docNo: i.invoiceNo, date: i.createdAt, branch: i.branch.code, docTitle: title });
    if (i.status === "VOID" && i.creditNotes.length === 0) return;
    if (i.docType === "RECEIPT") { out.receipts.bills++; out.receipts.totalPaise += i.totalPaise; for (const l of linesWithTax(i)) if (l.taxCategory === "TAXABLE") out.receipts.taxablePaise += l.netPaise; }
    for (const l of linesWithTax(i)) (i.docType === "RECEIPT" ? out.receiptRows : out.rows).push({ sign: 1, docId: i.id, docNo: i.invoiceNo, docTitle: title, against: null, date: i.createdAt, ...head(i), kind: l.kind, discountPaise: l.discountPaise ?? 0, category: l.taxCategory, gstPercent: l.gstPercent, hsn: l.hsnSac, unit: l.unitLabel, quantity: l.quantity, valuePaise: l.valuePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise });
  });
  await each((tx, after) => tx.creditNote.findMany({ where: { ...scope, createdAt: range }, include: { invoice: { select: { ...select, creditNotes: { where: { kind: "VOID" }, select: { id: true } } } }, lines: { include: { invoiceLine: { select: lineSelect } } } }, ...next(after) }), (n) => {
    if (n.invoice.status === "VOID" && n.invoice.creditNotes.length === 0) return; // its bill is not in the figures either
    if (!n.withinTime) { out.late.push({ noteId: n.id, noteNo: n.noteNo, against: n.invoice.invoiceNo, date: n.createdAt, taxPaise: taxOf(n), totalPaise: n.totalPaise }); return; }
    for (const l of n.lines) out.rows.push({ sign: -1, docId: n.id, docNo: n.noteNo, docTitle: "Credit note", against: n.invoice.invoiceNo, date: n.createdAt, ...head(n.invoice), gstin: (n.seller as unknown as Seller).gstin, kind: l.invoiceLine.kind, discountPaise: 0, category: l.invoiceLine.taxCategory, gstPercent: l.invoiceLine.gstPercent, hsn: l.invoiceLine.hsnSac, unit: l.invoiceLine.unitLabel, quantity: l.quantity ?? 0, valuePaise: l.valuePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise });
  });
  // Made in this range and cancelled after it, or made before it and cancelled in it.
  const after = { createdAt: range, voidedAt: { gte: range.lt } }, before = { createdAt: { lt: range.gte }, voidedAt: range };
  for (const [when, sign] of [[after, 1], [before, -1]] as const)
    await each((tx, from) => tx.invoice.findMany({ where: { ...scope, ...when, status: "VOID", creditNotes: { none: { kind: "VOID" } } }, select: { ...select, voidedAt: true, lines: { select: lineSelect } }, ...next(from) }), (i) => {
      for (const l of linesWithTax(i)) out.unwound.push({ sign, docId: i.id, docNo: i.invoiceNo, docTitle: DOC_TITLE[i.docType as DocType | "INVOICE"], against: sign === -1 ? i.invoiceNo : null, date: sign === 1 ? i.createdAt : i.voidedAt!, ...head(i), kind: l.kind, discountPaise: l.discountPaise ?? 0, category: l.taxCategory, gstPercent: l.gstPercent, hsn: l.hsnSac, unit: l.unitLabel, quantity: l.quantity, valuePaise: l.valuePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise });
    });
  return out;
}

export interface Sums extends TaxSplit { totalPaise: number }
const zero = (): Sums => ({ valuePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 0 });
const plus = (a: Sums, r: LedgerRow) => { a.valuePaise += r.sign * r.valuePaise; a.cgstPaise += r.sign * r.cgstPaise; a.sgstPaise += r.sign * r.sgstPaise; a.igstPaise += r.sign * r.igstPaise; a.totalPaise += r.sign * (r.valuePaise + taxOf(r)); };
function group<K extends object>(rows: LedgerRow[], key: (r: LedgerRow) => K): (K & Sums & { quantity: number })[] {
  const m = new Map<string, K & Sums & { quantity: number }>();
  for (const r of rows) { const k = key(r), id = JSON.stringify(k); const g = m.get(id) ?? { ...k, ...zero(), quantity: 0 }; plus(g, r); g.quantity += r.sign * r.quantity; m.set(id, g); }
  return [...m.values()];
}
const placeName = (code: string | null) => (code && GST_STATES[code] ? `${code}-${GST_STATES[code]}` : "");
const isLarge = (r: LedgerRow) => !r.customerGstin && r.igstPaise > 0 && r.billPaise > LARGE_BILL_PAISE;

/** The figures an accountant copies into the outward supplies return, arranged the way FORM GSTR-1 asks for them. */
export function gstSummary(l: Ledger) {
  const taxed = l.rows.filter((r) => r.gstPercent > 0), free = l.rows.filter((r) => r.gstPercent === 0);
  const sales = zero(), credits = zero(), net = zero();
  for (const r of l.rows) { plus(net, r); plus(r.sign === 1 ? sales : credits, r.sign === 1 ? r : { ...r, sign: 1 }); }
  const perDoc = (rows: LedgerRow[]) => group(rows, (r) => ({ gstin: r.gstin, docNo: r.docNo, against: r.against, date: r.date.toISOString(), branch: r.branch, customer: r.customer, customerGstin: r.customerGstin, place: placeName(r.place), gstPercent: r.gstPercent }));
  const series = new Map<string, { gstin: string; nature: string; first: string; last: string; count: number; cancelled: number }>();
  const seen = new Set<string>();
  const note = (docNo: string, gstin: string, title: string, dead: boolean) => {
    if (seen.has(docNo)) return;
    seen.add(docNo);
    const nature = title === "Credit note" ? "Credit note" : title === "Bill of supply" ? "Bill of supply" : "Invoices for outward supply", key = `${gstin}|${nature}|${docNo.slice(0, docNo.lastIndexOf("-"))}`;
    const s = series.get(key) ?? { gstin, nature, first: docNo, last: docNo, count: 0, cancelled: 0 };
    if (docNo < s.first) s.first = docNo; if (docNo > s.last) s.last = docNo; // padded numbers of one series sort by themselves
    s.count++; if (dead) s.cancelled++;
    series.set(key, s);
  };
  const dead = new Set(l.cancelled.map((c) => c.docNo));
  for (const r of l.rows) note(r.docNo, r.gstin, r.docTitle, dead.has(r.docNo));
  for (const c of l.cancelled) if (c.docTitle !== DOC_TITLE.RECEIPT) note(c.docNo, l.rows.find((r) => r.branch === c.branch)?.gstin ?? "", c.docTitle, true);
  return {
    totals: { sales, credits, net, documents: new Set(l.rows.filter((r) => r.sign === 1).map((r) => r.docId)).size, creditNotes: new Set(l.rows.filter((r) => r.sign === -1).map((r) => r.docId)).size },
    b2b: perDoc(taxed.filter((r) => r.customerGstin && r.sign === 1)),
    b2cLarge: perDoc(taxed.filter((r) => isLarge(r) && r.sign === 1)),
    // Net of their own credit notes, which is how table 7 asks for them.
    b2c: group(taxed.filter((r) => !r.customerGstin && !isLarge(r)), (r) => ({ gstin: r.gstin, place: placeName(r.place), gstPercent: r.gstPercent })).sort((a, b) => a.gstPercent - b.gstPercent),
    exempt: group(free, (r) => ({ gstin: r.gstin, buyer: r.customerGstin ? "Registered" : "Not registered", category: r.category })),
    hsn: group(l.rows, (r) => ({ gstin: r.gstin, buyer: r.customerGstin ? "B2B" : "B2C", hsn: r.hsn ?? "", unit: r.unit ?? "", gstPercent: r.gstPercent })).sort((a, b) => a.hsn.localeCompare(b.hsn) || a.gstPercent - b.gstPercent),
    creditNotes: perDoc(l.rows.filter((r) => r.sign === -1)).map((r) => ({ ...r, valuePaise: -r.valuePaise, cgstPaise: -r.cgstPaise, sgstPaise: -r.sgstPaise, igstPaise: -r.igstPaise, totalPaise: -r.totalPaise })),
    documents: [...series.values()],
    // What the accountant should look at before using any of this.
    attention: {
      undecidedPaise: free.reduce((a, r) => a + (r.category === "UNSPECIFIED" ? r.sign * r.valuePaise : 0), 0), withoutHsnPaise: l.rows.reduce((a, r) => a + (r.hsn ? 0 : r.sign * (r.valuePaise + taxOf(r))), 0),
      withoutGstin: new Set(taxed.filter((r) => !r.gstin).map((r) => r.docId)).size, lateCreditNotes: l.late, receipts: l.receipts,
    },
  };
}
export type GstSummary = ReturnType<typeof gstSummary>;
