import {
  COMPOSITION_WORDS, NAME_AND_ADDRESS_FROM_PAISE, SAC, allocate, creditNoteInTime, creditPart, docKind, documentCounter, documentNumber, documentType, financialYear, gstinProblem,
  linesWithTax, ratesFor, taxBill, taxOf, type DocKind, type GstRule, type GstStatus, type TaxCategory, type TaxSplit,
} from "@hms/billing-core";
import { nextSeq, type TenantTx } from "@hms/db";
import type { LineInput, NewInvoice } from "./billing";
import type { Letterhead } from "./letter";
import { httpError } from "./util";

// ───────────── who issues the bill ─────────────

export interface Profile {
  legalName: string; address: string; phone: string; gstin: string; upiVpa: string; drugLicence: string;
  gstStatus?: "REGISTERED" | "COMPOSITION" | "UNREGISTERED"; stateCode?: string; hsnDigits?: 4 | 6; eInvoiceDeclaration?: boolean;
  pharmacistName?: string; pharmacistRegNo?: string; inpatientMedicines?: "TAXED" | "EXEMPT";
  cardTax?: { taxCategory: TaxCategory; gstPercent: number; hsnSac: string };
}

/** The hospital's details for its papers. Until someone saves them in Settings, what the operator recorded at onboarding is used. */
export async function getProfile(tx: TenantTx, tenantId: string, fallbackName: string): Promise<Profile> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "profile" } } });
  const blank = { legalName: fallbackName, address: "", phone: "", gstin: "", upiVpa: "", drugLicence: "" };
  if (row) return { ...blank, ...(row.value as Partial<Profile>) };
  const p = await tx.tenantProfile.findUnique({ where: { tenantId } });
  return p ? { ...blank, legalName: p.legalName, address: [p.addressLine1, p.addressLine2, p.city, p.state, p.pincode].filter(Boolean).join(", "), phone: p.contactPhone ?? "", gstin: p.gstin ?? "", drugLicence: p.drugLicenceNo ?? "" } : blank;
}

/** The hospital's logo, for its printed papers. Null when it has none. */
export async function logoOf(tx: TenantTx, tenantId: string): Promise<Buffer | null> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "logo" } } });
  const image = (row?.value as { image?: string | null } | undefined)?.image;
  return image ? Buffer.from(image.slice(image.indexOf(",") + 1), "base64") : null;
}
/** Name, address, registration and logo of the branch a paper comes from. */
export async function headOf(tx: TenantTx, tenantId: string, branchId: string): Promise<Letterhead> {
  const { seller } = await issuerOf(tx, tenantId, branchId), several = (await tx.branch.count({ where: { active: true } })) > 1;
  return { name: seller.name, branch: several && seller.branch !== seller.name ? seller.branch : null, address: seller.address, phone: seller.phone, gstin: seller.gstin, logo: await logoOf(tx, tenantId) };
}

/** Kept with every bill, so a reprint years later shows the name, address and registration of that day. */
export interface Seller {
  name: string; branch: string; address: string; phone: string; gstin: string; status: GstStatus; stateCode: string | null; drugLicence: string;
  pharmacistName?: string; pharmacistRegNo?: string; eInvoiceDeclaration?: boolean; statement?: string;
}
interface Issuer { seller: Seller; profile: Profile; series: string | null; isMain: boolean }

/** A branch may have its own address, drug licence and registration; everything it leaves empty comes from the hospital. */
export async function issuerOf(tx: TenantTx, tenantId: string, branchId: string): Promise<Issuer> {
  const [tenant, branch] = await Promise.all([tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } }), tx.branch.findUniqueOrThrow({ where: { id: branchId } })]);
  const p = await getProfile(tx, tenantId, tenant.name);
  const gstin = branch.gstin ?? p.gstin;
  const status: GstStatus = gstin ? (p.gstStatus === "COMPOSITION" ? "COMPOSITION" : "REGISTERED") : p.gstStatus === "UNREGISTERED" ? "UNREGISTERED" : "NOT_SET";
  return {
    profile: p, series: branch.invoiceSeries, isMain: branch.isMain || branch.code === "MAIN",
    seller: {
      name: p.legalName || tenant.name, branch: branch.name, address: (branch.isMain ? p.address || branch.address : branch.address || p.address) ?? "", phone: (branch.isMain ? p.phone || branch.phone : branch.phone || p.phone) ?? "",
      gstin, status, stateCode: gstin ? gstin.slice(0, 2) : p.stateCode ?? null, drugLicence: branch.drugLicence ?? p.drugLicence,
      ...(p.pharmacistName ? { pharmacistName: p.pharmacistName, pharmacistRegNo: p.pharmacistRegNo } : {}),
      ...(status === "REGISTERED" && p.eInvoiceDeclaration ? { eInvoiceDeclaration: true } : {}), ...(status === "COMPOSITION" ? { statement: COMPOSITION_WORDS } : {}),
    },
  };
}
export const gstRules = (tx: Pick<TenantTx, "gstRule">): Promise<GstRule[]> => tx.gstRule.findMany({ orderBy: [{ kind: "asc" }, { effectiveFrom: "asc" }] });

// ───────────── numbers ─────────────

/** The letters a branch's bill numbers start with. Chosen once, on its first bill, never the same as another branch's. */
async function seriesOf(tx: TenantTx, tenantId: string, branch: { id: string; code: string }, prefix: string, known: string | null, isMain: boolean): Promise<string> {
  if (known) return known;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`series:${tenantId}`}, 0))`;
  const all = await tx.branch.findMany({ select: { id: true, invoiceSeries: true } });
  const mine = all.find((b) => b.id === branch.id)?.invoiceSeries;
  if (mine) return mine;
  const taken = new Set(all.map((b) => b.invoiceSeries).filter(Boolean));
  const letters = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const base = (isMain ? letters(prefix) : letters(branch.code)).slice(0, 3) || "HMS";
  const tries = [base, ...[..."23456789ABCDEFGHIJKLMNOPQRSTUVWXYZ01"].flatMap((c) => [`${base.slice(0, 2)}${c}`, `${base.slice(0, 1)}${c}`])];
  const free = tries.find((t) => !taken.has(t));
  if (!free) throw httpError(409, "Give this branch its own bill number series in Settings");
  await tx.branch.update({ where: { id: branch.id }, data: { invoiceSeries: free } });
  return free;
}

/** Gap-free: the counter moves in the same transaction as the document, so a document that fails takes no number. */
async function nextNumber(tx: TenantTx, tenantId: string, branch: { id: string; code: string }, prefix: string, issuer: Issuer, kind: DocKind, on: Date): Promise<string> {
  const series = await seriesOf(tx, tenantId, branch, prefix, issuer.series, issuer.isMain);
  const fy = financialYear(on);
  const seq = await nextSeq(tx, tenantId, documentCounter(series, kind, fy));
  try { return documentNumber(series, kind, fy, seq); } catch (e) { throw httpError(409, (e as Error).message); }
}

/** Papers about money that are not tax documents: deposit receipts and vouchers, packages, claims, statements. One run for the hospital, by financial year. */
const PAPERS = { ADV: "advance", DR: "advance-refund", PKG: "package", CLM: "claim", CST: "company-statement" } as const;
export async function paperNumber(tx: TenantTx, tenantId: string, paper: keyof typeof PAPERS, on = new Date()): Promise<string> {
  const fy = financialYear(on);
  return `${paper}-${fy}-${String(await nextSeq(tx, tenantId, `${PAPERS[paper]}:${fy}`)).padStart(5, "0")}`;
}

// ───────────── tax on a new bill ─────────────

export interface LineTax { taxCategory: TaxCategory; gstPercent: number; hsnSac?: string | null }

/**
 * What a line is when nobody said. Consultations and laboratory tests are health care services by a clinical establishment, exempt under serial 74 of
 * Notification 12/2017-Central Tax (Rate). Cards follow the hospital's own setting. Anything else stays "not chosen" for the accountant.
 */
function usualTax(l: LineInput, p: Profile): LineTax {
  if (l.taxCategory) return { taxCategory: l.taxCategory, gstPercent: l.taxCategory === "TAXABLE" ? l.gstPercent ?? 0 : 0, hsnSac: l.hsnSac };
  if (l.gstPercent) return { taxCategory: "TAXABLE", gstPercent: l.gstPercent, hsnSac: l.hsnSac };
  if (l.kind === "CONSULTATION") return { taxCategory: "EXEMPT", gstPercent: 0, hsnSac: l.hsnSac ?? SAC.MEDICAL };
  if (l.kind === "LAB") return { taxCategory: "EXEMPT", gstPercent: 0, hsnSac: l.hsnSac ?? SAC.LABORATORY };
  if ((l.kind === "CARD_ISSUE" || l.kind === "CARD_PLAN") && p.cardTax) return { taxCategory: p.cardTax.taxCategory, gstPercent: p.cardTax.taxCategory === "TAXABLE" ? p.cardTax.gstPercent : 0, hsnSac: p.cardTax.hsnSac || null };
  return { taxCategory: "UNSPECIFIED", gstPercent: 0, hsnSac: l.hsnSac };
}

const list = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", "));

/** Everything the law decides about a bill before it is saved: the document type, its number, the seller's particulars and the tax inside each line. */
export async function taxDocument(tx: TenantTx, inv: NewInvoice, discountPaise: number) {
  const now = new Date();
  const issuer = await issuerOf(tx, inv.tenantId, inv.branch.id);
  const { seller, profile } = issuer;
  const chosen = inv.lines.map((l) => ({ ...usualTax(l, profile), goods: l.kind === "MEDICINE", unitLabel: l.unitLabel, medicineId: l.medicineId, description: l.description }));
  const taxed = taxBill(chosen.map((c, i) => ({ amountPaise: inv.lines[i]!.quantity * inv.lines[i]!.unitPaise, category: c.taxCategory, gstPercent: c.gstPercent, goods: c.goods })), discountPaise, { status: seller.status, sellerState: seller.stateCode, customerState: inv.customerState });
  const docType = documentType(chosen.map((c) => c.taxCategory), seller.status);
  // Rule 46A allows one paper for taxable and exempt items only when the buyer has no GSTIN.
  if (inv.customerGstin && docType === "INVOICE_CUM_BILL_OF_SUPPLY") throw httpError(400, "For a customer with a GSTIN, put the taxable and the exempt items on separate bills");

  const warnings: string[] = [];
  const taxable = chosen.filter((c) => c.taxCategory === "TAXABLE");
  if (seller.status === "NOT_SET" && taxable.length) warnings.push("No GSTIN is set, so this bill carries no GST. Add the hospital's GSTIN in Settings, or mark the hospital as not registered.");
  if (seller.status === "REGISTERED") {
    const wrong = gstinProblem(seller.gstin);
    if (wrong) warnings.push(`The GSTIN printed on this bill looks wrong (${seller.gstin}). Correct it in Settings.`);
    const open = chosen.filter((c) => c.taxCategory === "UNSPECIFIED").map((c) => c.description);
    if (open.length) warnings.push(`GST has not been chosen for ${list(open)}. Billed without GST.`);
    if (taxable.some((c) => c.goods)) {
      const rates = ratesFor(await gstRules(tx), "GOODS_RATE", now);
      const old = taxable.filter((c) => c.goods && !rates.includes(c.gstPercent));
      if (old.length) warnings.push(`The GST rate on ${list(old.map((c) => `${c.description} (${c.gstPercent}%)`))} is no longer in force. Confirm the new rate under Pharmacy, Tax check.`);
    }
    const value = taxed.reduce((a, t) => a + (t.category === "TAXABLE" ? t.valuePaise : 0), 0);
    if (value >= NAME_AND_ADDRESS_FROM_PAISE && !inv.customerAddress) {
      const need = "Taxable items of Rs 50,000 or more need the customer's name and address on the bill";
      // At the counter the customer is standing there and can be asked; a patient's discharge is never held up for it.
      if (!inv.patientId) throw httpError(400, `${need}. Enter them and try again.`);
      warnings.push(`${need}. No address was entered.`);
    }
  }
  const igst = taxed.some((t) => t.igstPaise > 0);
  return {
    warnings, taxPaise: taxed.reduce((a, t) => a + taxOf(t), 0),
    head: {
      invoiceNo: await nextNumber(tx, inv.tenantId, inv.branch, inv.tenantPrefix, issuer, docKind(docType), now), docType, seller: seller as object, customerGstin: inv.customerGstin, customerAddress: inv.customerAddress || undefined,
      placeOfSupply: igst ? inv.customerState : undefined,
    },
    lines: taxed.map((t, i) => ({
      gstPercent: t.gstPercent, taxCategory: t.category, hsnSac: chosen[i]!.hsnSac || null, unitLabel: chosen[i]!.unitLabel ?? null, medicineId: chosen[i]!.medicineId ?? null,
      discountPaise: t.discountPaise, valuePaise: t.valuePaise, cgstPaise: t.cgstPaise, sgstPaise: t.sgstPaise, igstPaise: t.igstPaise,
    })),
  };
}

/** A typed rate must be one in force today; an ended rate cannot be chosen afresh. */
export async function checkRate(tx: TenantTx, kind: "GOODS_RATE" | "SERVICE_RATE", o: { taxCategory?: TaxCategory; gstPercent?: number }): Promise<{ taxCategory: TaxCategory; gstPercent: number } | null> {
  if (o.taxCategory === undefined && o.gstPercent === undefined) return null;
  const category = o.taxCategory ?? (o.gstPercent! > 0 ? "TAXABLE" : "UNSPECIFIED");
  if (category !== "TAXABLE") { if (o.gstPercent) throw httpError(400, "Only a taxable item has a GST rate"); return { taxCategory: category, gstPercent: 0 }; }
  const rules = await gstRules(tx), rates = ratesFor(rules, kind, new Date());
  if (!o.gstPercent) throw httpError(400, "Choose the GST rate");
  if (!rates.includes(o.gstPercent)) {
    const ended = rules.filter((r) => r.kind === kind && r.ratePercent === o.gstPercent && r.effectiveTo).at(-1);
    throw httpError(400, `${o.gstPercent}% GST ${ended ? `ended on ${ended.effectiveTo!.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}` : "is not a rate in force"}. Choose ${rates.map((r) => `${r}%`).join(", ")}`, { rates });
  }
  return { taxCategory: "TAXABLE", gstPercent: o.gstPercent };
}

/** The tax fields a bill line takes from a medicine. Sold as part of an inpatient's treatment it is exempt with the treatment, if the hospital chose so. */
export const medicineLine = (m: { id: string; taxCategory: string; gstPercent: number; hsnCode: string | null; unitLabel: string }, exempt = false) => ({
  medicineId: m.id, unitLabel: m.unitLabel, hsnSac: m.hsnCode, taxCategory: (exempt ? "EXEMPT" : m.taxCategory) as TaxCategory, gstPercent: exempt ? 0 : m.gstPercent,
});
/** Medicines, stents and implants used for inpatients were held part of the exempt treatment (TN AAR 50/ARA/2019); a challenge is pending elsewhere, so the hospital decides. */
export async function inpatientExempt(tx: TenantTx, tenantId: string, patientId?: string): Promise<boolean> {
  if (!patientId) return false;
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "profile" } } });
  return (row?.value as Partial<Profile> | undefined)?.inpatientMedicines === "EXEMPT" && (await tx.admission.count({ where: { patientId, status: "ADMITTED" } })) > 0;
}

// ───────────── credit notes ─────────────

const NONE: TaxSplit = { valuePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
const add = (a: TaxSplit, b: TaxSplit): TaxSplit => ({ valuePaise: a.valuePaise + b.valuePaise, cgstPaise: a.cgstPaise + b.cgstPaise, sgstPaise: a.sgstPaise + b.sgstPaise, igstPaise: a.igstPaise + b.igstPaise });

/** Whether money or goods given back on this bill come with a credit note. A plain receipt, or an old bill without tax, has none. */
export const notesApply = (inv: { docType: string; taxPaise: number }, sellerStatus: string | undefined) => inv.docType !== "RECEIPT" && ["REGISTERED", "COMPOSITION"].includes(sellerStatus ?? "") && !(inv.docType === "INVOICE" && inv.taxPaise === 0);

/**
 * The credit note that goes with goods returned, money refunded or a bill cancelled after it was issued (CGST Act, section 34; rule 53(1A)). Call it in the
 * same transaction, after the return, refund or void itself. It never moves money. Nothing is issued, and null returned, when the hospital is not
 * registered, when all of the bill is already credited, or when a bill without tax is cancelled.
 *
 * `lines` says exactly what came back (returns); without it the amount is shared over the bill in proportion.
 */
export async function issueCreditNote(tx: TenantTx, o: {
  tenantId: string; invoiceId: string; kind: "RETURN" | "REFUND" | "VOID"; reason: string; by?: string; saleReturnId?: string; amountPaise?: number;
  lines?: { invoiceLineId: string; amountPaise: number; quantity?: number }[];
}) {
  // Two refunds at the same moment take turns, so together they cannot credit more than the bill.
  await tx.$executeRaw`SELECT 1 FROM hms.invoices WHERE id = ${o.invoiceId}::uuid FOR UPDATE`;
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: o.invoiceId }, include: { lines: { orderBy: { id: "asc" }, include: { creditLines: true } }, branch: { select: { id: true, code: true } }, tenant: { select: { slug: true } } } });
  // A bill without tax simply drops out of the figures when it is cancelled, unless part of it was credited before: then the rest is credited too.
  if (o.kind === "VOID" && inv.taxPaise === 0 && !inv.lines.some((l) => l.creditLines.length)) return null;
  const issuer = await issuerOf(tx, o.tenantId, inv.branchId);
  const seller = (inv.seller as Seller | null) ?? issuer.seller;
  if (!notesApply(inv, seller.status)) return null;

  const rows = linesWithTax(inv).map((l) => { const done = l.creditLines.reduce(add, NONE); return { line: l, done, left: l.netPaise - done.valuePaise - taxOf(done) }; });
  const left = rows.reduce((a, r) => a + r.left, 0);
  let want: { row: (typeof rows)[number]; amount: number; quantity?: number }[];
  if (o.lines) {
    want = rows.map((row) => { const mine = o.lines!.filter((x) => x.invoiceLineId === row.line.id); return { row, amount: Math.min(row.left, mine.reduce((a, x) => a + x.amountPaise, 0)), quantity: mine.reduce((a, x) => a + (x.quantity ?? 0), 0) || undefined }; });
  } else {
    const parts = allocate(Math.min(left, o.amountPaise ?? left), rows.map((r) => r.left));
    want = rows.map((row, i) => ({ row, amount: parts[i]! }));
  }
  want = want.filter((w) => w.amount > 0);
  if (want.length === 0) return null;
  const parts = want.map((w) => ({ ...w, tax: creditPart(w.row.line, w.row.done, w.amount) }));
  const sum = parts.reduce((a, p) => add(a, p.tax), NONE);
  const now = new Date();
  // Same registration as the bill, even if the hospital's details changed since.
  const noteNo = await nextNumber(tx, o.tenantId, inv.branch, inv.tenant.slug.slice(0, 3), issuer, "C", now);
  const note = await tx.creditNote.create({ data: { tenantId: o.tenantId, branchId: inv.branchId, invoiceId: inv.id, saleReturnId: o.saleReturnId, noteNo, kind: o.kind, reason: o.reason, seller: seller as object, ...sum, totalPaise: sum.valuePaise + taxOf(sum), withinTime: creditNoteInTime(inv.createdAt, now), createdBy: o.by } });
  await tx.creditNoteLine.createMany({ data: parts.map((p) => ({ tenantId: o.tenantId, creditNoteId: note.id, invoiceLineId: p.row.line.id, quantity: p.quantity, ...p.tax, amountPaise: p.amount })) });
  return note;
}

/** GST per rate with the central, state and integrated parts, from what was stored on the lines. */
export function taxBreakup(inv: { discountPaise: number; taxPaise: number; lines: Parameters<typeof linesWithTax>[0]["lines"] }) {
  const byRate = new Map<number, TaxSplit>();
  for (const l of linesWithTax(inv)) if (l.gstPercent > 0) byRate.set(l.gstPercent, add(byRate.get(l.gstPercent) ?? NONE, l));
  return [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([gstPercent, t]) => ({ gstPercent, taxablePaise: t.valuePaise, cgstPaise: t.cgstPaise, sgstPaise: t.sgstPaise, igstPaise: t.igstPaise }));
}
