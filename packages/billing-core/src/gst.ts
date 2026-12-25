/**
 * GST arithmetic, document types and numbers. Pure functions: the rates themselves live in the database (platform.gst_rules), each with its
 * dates and the notification it comes from, so a change of rate is a new row and not a release.
 */
export type TaxCategory = "TAXABLE" | "NIL" | "EXEMPT" | "UNSPECIFIED";
export type GstStatus = "REGISTERED" | "COMPOSITION" | "UNREGISTERED" | "NOT_SET";
export type DocType = "TAX_INVOICE" | "BILL_OF_SUPPLY" | "INVOICE_CUM_BILL_OF_SUPPLY" | "RECEIPT";

/** State codes as the GST registration portal lists them (reg.gst.gov.in/master/states). The first two digits of a GSTIN. */
export const GST_STATES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh",
  "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal",
  "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka",
  "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory",
};
/** Union territories without their own GST law pay union territory tax in place of state tax (UTGST Act 2017). */
const UTGST = new Set(["04", "26", "31", "35", "38", "97"]);
export const stateTaxName = (stateCode?: string | null) => (stateCode && UTGST.has(stateCode) ? "UTGST" : "SGST");

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
/**
 * The last character of a GSTIN is a check character over the first fourteen (CGST Rules 2017, rule 10(1)): base 36, weights 1 and 2 in turn, the two
 * digits of each product added up. The portal does not publish the steps; this is the method in general use, and it agrees with the numbers
 * printed in advance rulings on gstcouncil.gov.in (see the tests).
 */
export function gstinCheckCharacter(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) { const p = ALPHABET.indexOf(first14[i]!) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  return ALPHABET[(36 - (sum % 36)) % 36]!;
}
/** What is wrong with a GSTIN in words a person can act on, or null when it is fine. */
export function gstinProblem(gstin: string): string | null {
  if (!GSTIN.test(gstin)) return "Enter a valid 15-character GSTIN";
  if (!GST_STATES[gstin.slice(0, 2)]) return `${gstin.slice(0, 2)} is not a state code`;
  return gstinCheckCharacter(gstin) === gstin[14] ? null : "This GSTIN has a typing mistake: its last character does not match the rest";
}
export const isGstin = (gstin: string) => gstinProblem(gstin) === null;

/** HSN and SAC codes have 4, 6 or 8 digits (Notification 78/2020-Central Tax: 4 up to Rs 5 crore turnover, 6 above it). */
export const isHsn = (code: string) => /^\d{4}(\d{2}){0,2}$/.test(code);

/** The few service codes we fill in ourselves, from the Scheme of Classification of Services annexed to Notification 11/2017-Central Tax (Rate). */
export const SAC = { INPATIENT: "999311", MEDICAL: "999312", LABORATORY: "999316" } as const;
/** Offered when an accountant sets up a price list item. Same annexure, same wording. */
export const SAC_CHOICES: { code: string; label: string }[] = [
  { code: "999311", label: "Inpatient services" }, { code: "999312", label: "Medical and dental services" }, { code: "999313", label: "Childbirth and related services" },
  { code: "999314", label: "Nursing and physiotherapeutic services" }, { code: "999315", label: "Ambulance services" }, { code: "999316", label: "Medical laboratory and diagnostic-imaging services" },
  { code: "999317", label: "Blood, sperm and organ bank services" }, { code: "999319", label: "Other human health services, including homeopathy, unani, ayurveda and naturopathy" },
  { code: "999722", label: "Cosmetic treatment (including cosmetic or plastic surgery)" }, { code: "996333", label: "Services provided in canteen and other similar establishments" }, { code: "996337", label: "Other contract food services" },
];

const ist = (d: Date) => new Date(d.getTime() + 19_800_000);
/** The financial year runs April to March, on the Indian calendar. "2627" for 2026-27. */
export function financialYear(d: Date): string {
  const t = ist(d), y = t.getUTCFullYear() - (t.getUTCMonth() < 3 ? 1 : 0);
  return `${String(y % 100).padStart(2, "0")}${String((y + 1) % 100).padStart(2, "0")}`;
}
/** Tax on a credit note can come down only until 30 November after the financial year of the supply (CGST Act, section 34(2)). */
export function creditNoteInTime(supplied: Date, noted: Date): boolean {
  const t = ist(supplied), endYear = t.getUTCFullYear() + (t.getUTCMonth() < 3 ? 0 : 1);
  return noted.getTime() < Date.UTC(endYear, 11, 1) - 19_800_000;
}

/** T: tax invoice or invoice-cum-bill of supply. B: bill of supply. R: receipt of a hospital that is not registered. C: credit note. */
export type DocKind = "T" | "B" | "R" | "C";
export const docKind = (t: DocType): DocKind => (t === "BILL_OF_SUPPLY" ? "B" : t === "RECEIPT" ? "R" : "T");
export const documentCounter = (series: string, kind: DocKind, fy: string) => `doc:${series}:${kind}:${fy}`;
/**
 * SUN-T2627-00042: branch series, kind of document, financial year, running number. At most 16 characters, letters, digits and hyphens only
 * (rules 46(b), 49(b), 53(1A)). The letter after the first hyphen also keeps it apart from every older number, which had the year there.
 */
export function documentNumber(series: string, kind: DocKind, fy: string, seq: number): string {
  const no = `${series}-${kind}${fy}-${String(seq).padStart(5, "0")}`;
  if (!/^[A-Z0-9]{1,3}$/.test(series) || no.length > 16) throw new Error(`Bill numbers for series ${series} are used up for this year. Give the branch a new series.`);
  return no;
}

/** Splits a whole amount in proportion to the weights. The parts always add up to the total, none is negative, and none is more than its weight when the total is not. */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.map(() => 0);
  // Whole-number arithmetic: rupee amounts multiplied together do not fit a floating-point number exactly.
  const parts = weights.map((w, i) => { const n = BigInt(total) * BigInt(w); return { i, base: Number(n / BigInt(sum)), rest: n % BigInt(sum) }; });
  let left = total - parts.reduce((a, p) => a + p.base, 0);
  for (const p of [...parts].sort((a, b) => (a.rest === b.rest ? a.i - b.i : a.rest > b.rest ? -1 : 1))) { if (left === 0) break; p.base++; left--; }
  return parts.map((p) => p.base);
}

export interface TaxSplit { valuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }
/** Takes the tax out of a tax-inclusive amount. Central and state tax are always equal, and value plus tax is the amount to the paisa. */
export function splitTax(netPaise: number, ratePercent: number, interState = false): TaxSplit {
  if (ratePercent <= 0 || netPaise <= 0) return { valuePaise: netPaise, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
  if (interState) { const igst = Math.round((netPaise * ratePercent) / (100 + ratePercent)); return { valuePaise: netPaise - igst, cgstPaise: 0, sgstPaise: 0, igstPaise: igst }; }
  const half = Math.round((netPaise * ratePercent) / (2 * (100 + ratePercent)));
  return { valuePaise: netPaise - 2 * half, cgstPaise: half, sgstPaise: half, igstPaise: 0 };
}
export const taxOf = (t: Pick<TaxSplit, "cgstPaise" | "sgstPaise" | "igstPaise">) => t.cgstPaise + t.sgstPaise + t.igstPaise;

export interface TaxableLine { amountPaise: number; category: TaxCategory; gstPercent: number; goods: boolean }
export interface TaxedLine extends TaxSplit { discountPaise: number; gstPercent: number; category: TaxCategory }
/**
 * Works out a whole bill. Only a registered hospital charges tax (CGST Act, section 32). Health and other services are taxed where they are performed
 * (IGST Act, section 12(4)), so only goods for a customer in another state carry integrated tax (section 10(1)).
 */
export function taxBill(lines: TaxableLine[], discountPaise: number, o: { status: GstStatus; sellerState?: string | null; customerState?: string | null }): TaxedLine[] {
  const shares = allocate(discountPaise, lines.map((l) => l.amountPaise));
  return lines.map((l, i) => {
    const rate = o.status === "REGISTERED" && l.category === "TAXABLE" ? l.gstPercent : 0;
    const away = l.goods && !!o.sellerState && !!o.customerState && o.customerState !== o.sellerState;
    return { ...splitTax(l.amountPaise - shares[i]!, rate, away), discountPaise: shares[i]!, gstPercent: rate, category: l.category };
  });
}

/**
 * Which document the law asks for. Registered and taxable: tax invoice (section 31). Only exempt or nil: bill of supply (section 31(3)(c)). Both, to
 * someone without a GSTIN: one invoice-cum-bill of supply (rule 46A). Composition: bill of supply. Not registered: a plain receipt.
 */
export function documentType(categories: TaxCategory[], status: GstStatus): DocType {
  if (status === "COMPOSITION") return "BILL_OF_SUPPLY";
  if (status !== "REGISTERED") return "RECEIPT";
  const taxed = categories.filter((c) => c === "TAXABLE").length;
  return taxed === 0 ? "BILL_OF_SUPPLY" : taxed === categories.length ? "TAX_INVOICE" : "INVOICE_CUM_BILL_OF_SUPPLY";
}
export const DOC_TITLE: Record<DocType | "INVOICE", string> = { TAX_INVOICE: "Tax invoice", BILL_OF_SUPPLY: "Bill of supply", INVOICE_CUM_BILL_OF_SUPPLY: "Invoice-cum-bill of supply", RECEIPT: "Receipt", INVOICE: "Invoice" };
/** Rule 5(1)(f) of the CGST Rules: the words at the top of every bill of supply of a hospital under the composition scheme. */
export const COMPOSITION_WORDS = "Composition taxable person, not eligible to collect tax on supplies";
/** Rule 46(s) of the CGST Rules, for hospitals above the e-invoice turnover whose bills need no e-invoice. */
export const E_INVOICE_DECLARATION = "I/We hereby declare that though our aggregate turnover in any preceding financial year from 2017-18 onwards is more than the aggregate turnover notified under sub-rule (4) of rule 48, we are not required to prepare an invoice in terms of the provisions of the said sub-rule.";
/** Rules 46(e) and (f): from this taxable value on, a bill needs the name and address even when the buyer has no GSTIN. */
export const NAME_AND_ADDRESS_FROM_PAISE = 5_000_000;

// ───────────── dated rules ─────────────
export interface GstRule { kind: string; label: string; ratePercent: number | null; thresholdPaise: number | null; exemptWardKinds: string[]; effectiveFrom: Date; effectiveTo: Date | null; source: string; sourceUrl: string | null }
/** The Indian calendar day of a moment, as the midnight-UTC date the rules are stored with. */
export const indianDay = (d: Date) => { const t = ist(d); return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())); };
export const inForce = <R extends Pick<GstRule, "effectiveFrom" | "effectiveTo">>(rules: R[], on: Date): R[] => { const day = indianDay(on); return rules.filter((r) => r.effectiveFrom <= day && (!r.effectiveTo || r.effectiveTo >= day)); };
export const ratesFor = (rules: GstRule[], kind: "GOODS_RATE" | "SERVICE_RATE", on: Date) => [...new Set(inForce(rules, on).filter((r) => r.kind === kind).map((r) => r.ratePercent!))].sort((a, b) => a - b);

/**
 * Room rent: taxable when the day's charge is above the limit, on the whole charge ("to the extent of amount charged for the room", PIB release on the 47th
 * Council meeting), never for intensive care. The limit is compared with the ward's own daily rate for that stay.
 */
export function roomRentTax(rules: GstRule[], o: { wardKind: string | null; dailyRatePaise: number; on: Date }): { category: TaxCategory; gstPercent: number; hsnSac: string } {
  const r = inForce(rules, o.on).find((x) => x.kind === "ROOM_RENT");
  const taxed = r && o.dailyRatePaise > r.thresholdPaise! && !r.exemptWardKinds.includes(o.wardKind ?? "");
  return taxed ? { category: "TAXABLE", gstPercent: r.ratePercent!, hsnSac: SAC.INPATIENT } : { category: "EXEMPT", gstPercent: 0, hsnSac: SAC.INPATIENT };
}

export type MedicineTaxIssue = "RATE_NOT_CHOSEN" | "RATE_ENDED" | "HSN_MISSING" | "HSN_INVALID" | "HSN_TOO_SHORT" | "MAY_BE_NIL" | "SCHEDULE_NOT_CHOSEN";
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** What a pharmacist or accountant still has to settle for one medicine. The first two affect the tax on every sale. */
export function medicineTaxIssues(m: { name: string; genericName?: string | null; gstPercent: number; taxCategory: string; hsnCode?: string | null; scheduleClass: string }, rules: GstRule[], on: Date, hsnDigits = 4): MedicineTaxIssue[] {
  const out: MedicineTaxIssue[] = [];
  if (m.taxCategory === "UNSPECIFIED") out.push("RATE_NOT_CHOSEN");
  else if (m.taxCategory === "TAXABLE" && !ratesFor(rules, "GOODS_RATE", on).includes(m.gstPercent)) out.push("RATE_ENDED");
  if (!m.hsnCode) out.push("HSN_MISSING");
  else if (!isHsn(m.hsnCode)) out.push("HSN_INVALID");
  else if (m.hsnCode.length < hsnDigits) out.push("HSN_TOO_SHORT");
  if (m.taxCategory !== "NIL" && nilMedicine(rules, on, m)) out.push("MAY_BE_NIL");
  if (m.scheduleClass === "UNCLASSIFIED") out.push("SCHEDULE_NOT_CHOSEN");
  return out;
}
/** The exempt-list entry whose name appears in this medicine's name or generic name, if any. A hint for a person, never applied by itself. */
export function nilMedicine(rules: GstRule[], on: Date, m: { name: string; genericName?: string | null }): GstRule | undefined {
  const text = ` ${plain(m.name)} ${plain(m.genericName ?? "")} `;
  return inForce(rules, on).find((r) => r.kind === "NIL_MEDICINE" && text.includes(` ${plain(r.label)} `));
}

/** Older bills kept one tax figure for the whole bill. This shares it out over their lines, so reports and credit notes can treat old and new alike. */
export function linesWithTax<L extends { amountPaise: number; gstPercent: number; discountPaise: number | null; valuePaise: number | null; cgstPaise: number; sgstPaise: number; igstPaise: number }>(
  inv: { discountPaise: number; taxPaise: number; lines: L[] },
): (L & { netPaise: number; discountPaise: number; valuePaise: number })[] {
  if (inv.lines.every((l) => l.valuePaise !== null)) return inv.lines.map((l) => ({ ...l, discountPaise: l.discountPaise!, valuePaise: l.valuePaise!, netPaise: l.amountPaise - l.discountPaise! }));
  const disc = allocate(inv.discountPaise, inv.lines.map((l) => l.amountPaise));
  const nets = inv.lines.map((l, i) => l.amountPaise - disc[i]!);
  const taxes = allocate(inv.taxPaise, nets.map((n, i) => taxInsideRounded(n, inv.lines[i]!.gstPercent)));
  return inv.lines.map((l, i) => { const cgst = Math.floor(taxes[i]! / 2); return { ...l, discountPaise: disc[i]!, netPaise: nets[i]!, valuePaise: nets[i]! - taxes[i]!, cgstPaise: cgst, sgstPaise: taxes[i]! - cgst, igstPaise: 0 }; });
}
const taxInsideRounded = (net: number, rate: number) => (rate === 0 ? 0 : net - Math.round((net * 100) / (100 + rate)));

/**
 * Part of a line taken back, given what earlier credit notes already took. Part-credits add up to the line's own value and tax once all of it is
 * credited. A credit of a paisa or two may carry no tax; the next one picks it up.
 */
export function creditPart(line: { netPaise: number } & TaxSplit, already: TaxSplit, amount: number): TaxSplit {
  const gone = already.valuePaise + taxOf(already) + amount;
  const piece = (part: number, had: number) => Math.max(0, line.netPaise === 0 ? 0 : Number((BigInt(part) * BigInt(gone) * 2n + BigInt(line.netPaise)) / (2n * BigInt(line.netPaise))) - had);
  const t = { cgstPaise: piece(line.cgstPaise, already.cgstPaise), sgstPaise: piece(line.sgstPaise, already.sgstPaise), igstPaise: piece(line.igstPaise, already.igstPaise) };
  return taxOf(t) > amount ? { valuePaise: amount, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 } : { valuePaise: amount - taxOf(t), ...t };
}
