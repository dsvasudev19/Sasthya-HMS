/**
 * Working out a payslip. Pure functions with no database. Every amount is in paise and every figure on a payslip is a whole rupee.
 *
 * No rate is used unless the hospital's accountant has confirmed it: a payroll is made with a set of rules kept in the database, and SUGGESTED_RULES below only
 * fills in the form for them. Percentages are in basis points (12% = 1200), so there is no rounding hidden in a decimal.
 */
export interface PayComponent { key: string; label: string; /** Part of "wages" under section 2(88) of the Code on Social Security, 2020, and not on its list of exclusions. */ countsAsWages: boolean; taxable: boolean }
export interface PtSlab { gender: "ANY" | "MALE" | "FEMALE"; fromPaise: number; monthlyPaise: number; februaryPaise: number }
export interface PayrollRules {
  components: PayComponent[];
  /** Excluded pay above this share of the total is added back to wages (first proviso to section 2(88)). */
  excludedShareBp: number;
  pf: { employeeBp: number; employerBp: number; ceilingPaise: number; epsBp: number; epsCeilingPaise: number; edliBp: number; adminBp: number; adminMinPaise: number };
  esi: { employeeBp: number; employerBp: number; ceilingPaise: number };
  pt: { state: string; slabs: PtSlab[] }[];
  tds: { /** The year that starts on 1 April of this number. */ taxYear: number; slabs: { abovePaise: number; bp: number }[]; standardDeductionPaise: number; rebateLimitPaise: number; rebateMaxPaise: number; cessBp: number; /** Above this the surcharge begins, and the accountant's own figure is needed. */ surchargeFromPaise: number; noPanBp: number };
  unpaidLeave: string[];
  /** Deductions above this share of the wages are pointed out (section 18(3) of the Code on Wages, 2019). */
  deductionCapBp: number;
}

export const RUPEE = 100;
/** To the nearest rupee, half a rupee up. */
export const toRupee = (paise: number) => Math.floor((paise + 50) / RUPEE) * RUPEE;
const share = (paise: number, bp: number) => (paise * bp) / 10_000;
/** To the next higher rupee, unless it is a whole rupee already. */
const upRupee = (paise: number) => Math.ceil(paise / RUPEE) * RUPEE;

// ── days ──

export const monthDays = (period: string) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).getUTCDate();
/** "November 2026". */
export const monthText = (period: string) => new Date(`${period}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
export const dayOf = (period: string, n: number) => `${period}-${String(n).padStart(2, "0")}`;
export const nextPeriod = (period: string, by = 1) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7);

export interface DayFacts { /** Signed in that day. */ attended: Set<string>; /** Rostered for duty; on-call shifts are not counted. */ rostered: Set<string>; /** Approved leave: day -> kind. */ leave: Map<string, string> }
export interface DayCount { employed: number; worked: number; paidLeave: number; unpaidLeave: number; absent: number; rest: number }
/**
 * Which days of the month are paid. A day somebody was rostered for and neither came nor had leave is unpaid; a day without a shift is a rest day and paid.
 * Someone who signed in without a shift worked. A day that has not come yet counts as paid. `half[i]` is day i+1 in half days: 2 paid, 0 unpaid, -1 not employed.
 */
export function countDays(period: string, joinedOn: string, leftOn: string | null, f: DayFacts, unpaidLeave: string[], today: string): { count: DayCount; half: number[]; noRecords: boolean } {
  const count: DayCount = { employed: 0, worked: 0, paidLeave: 0, unpaidLeave: 0, absent: 0, rest: 0 }, half: number[] = [];
  let seen = false;
  for (let n = 1; n <= monthDays(period); n++) {
    const d = dayOf(period, n);
    if (d < joinedOn || (leftOn !== null && d > leftOn)) { half.push(-1); continue; }
    count.employed++;
    const leave = f.leave.get(d), came = f.attended.has(d), due = f.rostered.has(d);
    seen ||= came || due || leave !== undefined;
    if (came) { count.worked++; half.push(2); }
    else if (leave !== undefined) { if (unpaidLeave.includes(leave)) { count.unpaidLeave++; half.push(0); } else { count.paidLeave++; half.push(2); } }
    else if (due && d < today) { count.absent++; half.push(0); }
    else { count.rest++; half.push(2); }
  }
  return { count, half, noRecords: count.employed > 0 && !seen };
}

// ── pay for the days ──

export interface Structure { effectiveFrom: string; components: { key: string; paise: number }[] }
/** The pay in force on a day. `list` runs from the oldest to the newest; of two for the same date the later one counts. */
export const structureOn = (list: Structure[], day: string): Structure | null => list.reduce<Structure | null>((best, s) => (s.effectiveFrom <= day && (!best || s.effectiveFrom >= best.effectiveFrom) ? s : best), null);

/**
 * What each component comes to for the paid days, at one calendar month's pay divided by the days in that month. When the pay changed in the middle of the month,
 * each day is paid at the rate of that day. `paidHalf` is a corrected number of half days: it is then spread evenly over the days the person was employed.
 */
export function earnedFor(period: string, list: Structure[], half: number[], paidHalf?: number): Map<string, number> {
  const dim = monthDays(period), employedHalf = half.filter((h) => h >= 0).length * 2;
  const sum = new Map<string, number>();
  half.forEach((h, i) => {
    if (h < 0) return;
    const w = paidHalf === undefined ? h : employedHalf === 0 ? 0 : (2 * paidHalf) / employedHalf;
    if (w === 0) return;
    for (const c of structureOn(list, dayOf(period, i + 1))?.components ?? []) sum.set(c.key, (sum.get(c.key) ?? 0) + c.paise * w);
  });
  // Rounded once at the end, so 31 days of a salary are exactly the salary. The small nudge takes back what binary fractions lose.
  return new Map([...sum].map(([k, v]) => [k, toRupee(Math.round((v / (2 * dim)) * 1000) / 1000)]));
}

// ── wages and contributions ──

/** Left out of the test of half the pay as well: section 2(88), clauses on gratuity and retrenchment compensation. */
export const OUTSIDE_WAGES = ["GRATUITY", "RETRENCHMENT"];
export interface Earning { code: string; amountPaise: number; countsAsWages: boolean }
/**
 * "Wages" for provident fund, insurance and gratuity. What is on the exclusion list (house rent, conveyance, overtime, commission and the like) counts only for the
 * part of it that is more than half of everything paid. Example in the Ministry of Labour's questions and answers of 25.10.2026, no. 9: Rs 60,000 with a basic of
 * Rs 20,000 gives wages of Rs 30,000.
 */
export function wagesOf(lines: Earning[], excludedShareBp: number): number {
  const inTest = lines.filter((l) => !OUTSIDE_WAGES.includes(l.code));
  const counted = inTest.filter((l) => l.countsAsWages).reduce((a, l) => a + l.amountPaise, 0), all = inTest.reduce((a, l) => a + l.amountPaise, 0);
  return toRupee(counted + Math.max(0, all - counted - share(all, excludedShareBp)));
}

export interface PfFigures { basePaise: number; employeePaise: number; employerPaise: number; epsPaise: number; edliPaise: number; adminBasePaise: number }
/** Each contribution to the nearest rupee: Employees' Provident Funds Scheme, 2026, paragraph 18(5). The pension part comes out of the employer's twelve per cent. */
export function pfOn(wages: number, who: { member: boolean; onFull: boolean; eps: boolean }, r: PayrollRules["pf"]): PfFigures {
  if (!who.member) return { basePaise: 0, employeePaise: 0, employerPaise: 0, epsPaise: 0, edliPaise: 0, adminBasePaise: 0 };
  const base = who.onFull ? wages : Math.min(wages, r.ceilingPaise);
  const eps = who.eps ? toRupee(share(Math.min(base, r.epsCeilingPaise), r.epsBp)) : 0, employer = toRupee(share(base, r.employerBp));
  return { basePaise: base, employeePaise: toRupee(share(base, r.employeeBp)), employerPaise: Math.max(0, employer - eps), epsPaise: eps, edliPaise: toRupee(share(Math.min(wages, r.ceilingPaise), r.edliBp)), adminBasePaise: base };
}
/** Each share to the next higher rupee: Social Security (Central) Rules, 2026, rule 19(1). On the whole wage of someone who stays insured above the ceiling. */
export const esiOn = (wages: number, member: boolean, r: PayrollRules["esi"]) => (member && wages > 0 ? { basePaise: wages, employeePaise: upRupee(share(wages, r.employeeBp)), employerPaise: upRupee(share(wages, r.employerBp)) } : { basePaise: 0, employeePaise: 0, employerPaise: 0 });

export function professionTax(grossPaise: number, state: string | null, gender: string | null, period: string, rules: PayrollRules["pt"]): number {
  const slabs = (rules.find((x) => x.state === state)?.slabs ?? []).filter((s) => s.gender === "ANY" || s.gender === gender);
  const s = slabs.filter((x) => grossPaise >= x.fromPaise).sort((a, b) => b.fromPaise - a.fromPaise)[0];
  return s ? (period.endsWith("-02") ? s.februaryPaise : s.monthlyPaise) : 0;
}

// ── income tax ──

export const taxYearOf = (period: string) => Number(period.slice(0, 4)) - (Number(period.slice(5, 7)) < 4 ? 1 : 0);
/** Months of the tax year still to come after this one. */
export const monthsAfter = (period: string) => (15 - Number(period.slice(5, 7))) % 12;
const toTen = (paise: number) => Math.floor((Math.floor(paise / RUPEE) + 5) / 10) * 1000;
/**
 * A year's tax on salary in the regime that applies unless the employee chooses the other one: Income-tax Act, 2025, section 202 for the rates, section 156 for the
 * rebate and its relief just above the limit, section 516 for rounding to ten rupees. Null when a surcharge would be due.
 */
export function yearlyTax(taxablePayPaise: number, r: PayrollRules["tds"]): number | null {
  const income = toTen(Math.max(0, taxablePayPaise - r.standardDeductionPaise));
  if (income > r.surchargeFromPaise) return null;
  const slabs = [...r.slabs].sort((a, b) => a.abovePaise - b.abovePaise);
  let tax = slabs.reduce((t, s, i) => t + share(Math.max(0, Math.min(income, slabs[i + 1]?.abovePaise ?? Infinity) - s.abovePaise), s.bp), 0);
  if (income <= r.rebateLimitPaise) tax -= Math.min(tax, r.rebateMaxPaise);
  else tax = Math.min(tax, income - r.rebateLimitPaise);
  return toTen(tax + share(tax, r.cessBp));
}
/** This month's part of the year's tax: what is still owed, spread over this month and the months to come (section 392(1) and (5)). */
export function monthlyTds(o: { yearPayPaise: number; deductedPaise: number; monthsAfter: number; thisMonthPaise: number; hasPan: boolean }, r: PayrollRules["tds"]): { yearTaxPaise: number; tdsPaise: number } | null {
  const year = yearlyTax(o.yearPayPaise, r);
  if (year === null) return null;
  const even = toRupee(Math.max(0, year - o.deductedPaise) / (o.monthsAfter + 1));
  // Section 397: without a PAN, at the higher of the usual rate and twenty per cent.
  return { yearTaxPaise: year, tdsPaise: !o.hasPan && year > 0 ? Math.max(even, toRupee(share(o.thisMonthPaise, r.noPanBp))) : even };
}

// ── one payslip ──

export interface SlipLine { kind: "EARNING" | "DEDUCTION" | "EMPLOYER"; code: string; label: string; amountPaise: number; countsAsWages: boolean; taxable: boolean; source: "AUTO" | "MANUAL" | "ARREAR"; forPeriod?: string | null }
export interface SlipFlag { text: string; /** Must be settled before the payroll can go on. */ stop?: boolean }
export interface SlipInput {
  period: string; rules: PayrollRules;
  who: { pfMember: boolean; pfOnFull: boolean; epsMember: boolean; esiMember: boolean; ptState: string | null; gender: string | null; tdsMode: "NONE" | "ESTIMATE" | "FIXED"; tdsMonthlyPaise: number; hasPan: boolean; leaving: boolean };
  structures: Structure[]; half: number[]; paidHalf?: number;
  /** Typed in for this month. */
  extra: SlipLine[];
  /** Differences for months already paid, earnings and contributions both. */
  arrears: SlipLine[];
  /** Taxable pay and tax already in this tax year, here and from an earlier employer. */
  yearSoFar: { taxablePaise: number; tdsPaise: number };
}
export interface Slip { lines: SlipLine[]; grossPaise: number; wagesPaise: number; taxablePaise: number; deductionsPaise: number; netPaise: number; employerPaise: number; figures: Record<string, number>; flags: SlipFlag[] }

const PF_LABEL = { PF: "Provident fund", EPF_EMPLOYER: "Provident fund, employer", EPS_EMPLOYER: "Pension fund, employer", EDLI_EMPLOYER: "Deposit-linked insurance, employer", ESI: "State insurance (ESI)", ESI_EMPLOYER: "State insurance (ESI), employer", PT: "Profession tax", TDS: "Income tax (TDS)" } as const;
const line = (kind: SlipLine["kind"], code: keyof typeof PF_LABEL, amountPaise: number, more: Partial<SlipLine> = {}): SlipLine[] => (amountPaise > 0 ? [{ kind, code, label: PF_LABEL[code], amountPaise, countsAsWages: false, taxable: false, source: "AUTO", ...more }] : []);
export const statutoryLines = (pf: PfFigures, esi: ReturnType<typeof esiOn>, more: Partial<SlipLine> = {}): SlipLine[] => [
  ...line("DEDUCTION", "PF", pf.employeePaise, more), ...line("DEDUCTION", "ESI", esi.employeePaise, more),
  ...line("EMPLOYER", "EPF_EMPLOYER", pf.employerPaise, more), ...line("EMPLOYER", "EPS_EMPLOYER", pf.epsPaise, more), ...line("EMPLOYER", "EDLI_EMPLOYER", pf.edliPaise, more), ...line("EMPLOYER", "ESI_EMPLOYER", esi.employerPaise, more),
];
const total = (l: SlipLine[], kind: SlipLine["kind"], pick: (x: SlipLine) => boolean = () => true) => l.filter((x) => x.kind === kind && pick(x)).reduce((a, x) => a + x.amountPaise, 0);

export const earningLines = (rules: PayrollRules, earned: Map<string, number>, more: Partial<SlipLine> = {}): SlipLine[] =>
  rules.components.flatMap((c) => { const v = earned.get(c.key) ?? 0; return v > 0 ? [{ kind: "EARNING" as const, code: c.key, label: c.label, amountPaise: v, countsAsWages: c.countsAsWages, taxable: c.taxable, source: "AUTO" as const, ...more }] : []; });

export function computeSlip(i: SlipInput): Slip {
  const { rules: r, who, period } = i, flags: SlipFlag[] = [];
  const now = [...earningLines(r, earnedFor(i.period, i.structures, i.half, i.paidHalf)), ...i.extra.filter((l) => l.kind === "EARNING")];
  const wages = wagesOf(now, r.excludedShareBp), pf = pfOn(wages, { member: who.pfMember, onFull: who.pfOnFull, eps: who.epsMember }, r.pf), esi = esiOn(wages, who.esiMember, r.esi);
  const earnings = [...now, ...i.arrears.filter((l) => l.kind === "EARNING")];
  const gross = total(earnings, "EARNING"), taxable = total(earnings, "EARNING", (l) => l.taxable), pt = professionTax(gross, who.ptState, who.gender, period, r.pt);
  // What a whole month pays now, for the months still to come and to see who falls under a ceiling.
  const last = [...i.half].map((h, n) => ({ h, n })).filter((x) => x.h >= 0).at(-1), current = last ? structureOn(i.structures, dayOf(period, last.n + 1)) : null;
  const full = earningLines(r, new Map((current?.components ?? []).map((c) => [c.key, c.paise]))), fullWages = wagesOf(full, r.excludedShareBp), fullTaxable = total(full, "EARNING", (l) => l.taxable);
  let tds = 0, yearTax = 0, yearPay = 0;
  if (who.tdsMode === "FIXED") tds = who.tdsMonthlyPaise;
  if (who.tdsMode === "ESTIMATE") {
    const months = who.leaving ? 0 : monthsAfter(period);
    yearPay = i.yearSoFar.taxablePaise + taxable + fullTaxable * months;
    const t = taxYearOf(period) === r.tds.taxYear ? monthlyTds({ yearPayPaise: yearPay, deductedPaise: i.yearSoFar.tdsPaise, monthsAfter: months, thisMonthPaise: taxable, hasPan: who.hasPan }, r.tds) : null;
    if (t) { tds = t.tdsPaise; yearTax = t.yearTaxPaise; }
    else flags.push({ stop: true, text: taxYearOf(period) === r.tds.taxYear ? "A surcharge may be due on this income. The accountant has to work out the tax and enter a fixed amount." : `The confirmed tax rates are for ${r.tds.taxYear}-${String(r.tds.taxYear + 1).slice(2)}. Confirm the rates for this year.` });
    if (!who.hasPan && yearTax > 0) flags.push({ text: "No PAN: tax is taken at the higher rate." });
  }
  const deductions = [...statutoryLines(pf, esi).filter((l) => l.kind === "DEDUCTION"), ...line("DEDUCTION", "PT", pt), ...line("DEDUCTION", "TDS", tds), ...i.arrears.filter((l) => l.kind === "DEDUCTION"), ...i.extra.filter((l) => l.kind === "DEDUCTION")];
  const employer = [...statutoryLines(pf, esi).filter((l) => l.kind === "EMPLOYER"), ...i.arrears.filter((l) => l.kind === "EMPLOYER")];
  const lines = [...earnings, ...deductions, ...employer], off = total(lines, "DEDUCTION"), net = gross - off;

  if (!current && i.half.some((h) => h >= 0)) flags.push({ stop: true, text: "No salary is entered for this month." });
  if (net < 0) flags.push({ stop: true, text: "The deductions are more than the pay. Move part of them to a later month." });
  else if (off > share(wages, r.deductionCapBp) && off > 0) flags.push({ text: `Deductions are more than ${r.deductionCapBp / 100}% of the wages. The Code on Wages, 2019, section 18(3), allows no more in one wage period.` });
  if (!who.pfMember && fullWages > 0 && fullWages <= r.pf.ceilingPaise) flags.push({ text: "Wages are within the provident fund ceiling, but this person is not marked as a member." });
  if (!who.esiMember && fullWages > 0 && fullWages <= r.esi.ceilingPaise) flags.push({ text: "Wages are within the ESI ceiling, but this person is not marked as insured." });
  if (who.esiMember && fullWages > r.esi.ceilingPaise) flags.push({ text: "Wages are above the ESI ceiling. Someone who crosses it stays insured until the contribution period ends (30 September or 31 March)." });
  if (who.ptState && !r.pt.some((x) => x.state === who.ptState)) flags.push({ stop: true, text: `No profession tax rates are confirmed for ${who.ptState}.` });
  return { lines, grossPaise: gross, wagesPaise: wages, taxablePaise: taxable, deductionsPaise: off, netPaise: net, employerPaise: total(lines, "EMPLOYER"), flags, figures: { pfBasePaise: pf.basePaise, adminBasePaise: pf.adminBasePaise, esiBasePaise: esi.basePaise, yearPayPaise: yearPay, yearTaxPaise: yearTax } };
}

// ── months already paid ──

export interface PaidMonth { period: string; rules: PayrollRules; half: number[]; paidHalf?: number; /** Everything already paid or taken for that month, in its own payslip or as an arrear in a later one. */ lines: SlipLine[]; who: SlipInput["who"] }
/** What a back-dated change of pay still owes for a month that is already paid. Only additions: money is never taken back here, it is pointed out. */
export function arrearsFor(m: PaidMonth, structures: Structure[]): { lines: SlipLine[]; overpaid: boolean } {
  const tag = { source: "ARREAR" as const, forPeriod: m.period }, sumOf = (code: string, kind: SlipLine["kind"]) => m.lines.filter((l) => l.code === code && l.kind === kind && l.source !== "MANUAL").reduce((a, l) => a + l.amountPaise, 0);
  const due = earningLines(m.rules, earnedFor(m.period, structures, m.half, m.paidHalf)), codes = new Set([...due.map((l) => l.code), ...m.lines.filter((l) => l.kind === "EARNING" && l.source !== "MANUAL").map((l) => l.code)]);
  const out: SlipLine[] = [];
  let overpaid = false;
  for (const code of codes) {
    const want = due.find((l) => l.code === code), diff = (want?.amountPaise ?? 0) - sumOf(code, "EARNING");
    if (diff > 0) out.push({ ...want!, ...tag, amountPaise: diff, label: `${want!.label}, arrears for ${monthText(m.period)}` });
    if (diff < 0) overpaid = true;
  }
  if (out.length === 0) return { lines: [], overpaid };
  const typed = m.lines.filter((l) => l.kind === "EARNING" && l.source === "MANUAL"), paid = m.lines.filter((l) => l.kind === "EARNING" && l.source !== "MANUAL");
  const wages = wagesOf([...typed, ...paid, ...out], m.rules.excludedShareBp);
  const want = statutoryLines(pfOn(wages, { member: m.who.pfMember, onFull: m.who.pfOnFull, eps: m.who.epsMember }, m.rules.pf), esiOn(wages, m.who.esiMember, m.rules.esi), tag);
  for (const l of want) { const diff = l.amountPaise - sumOf(l.code, l.kind); if (diff > 0) out.push({ ...l, amountPaise: diff, label: `${l.label}, arrears for ${monthText(m.period)}` }); }
  return { lines: out, overpaid };
}

// ── what the form for the accountant starts with ──

/** Where each suggested figure comes from, shown next to the form. The accountant confirms or changes every one of them. */
export const RULE_SOURCES: { about: string; source: string }[] = [
  { about: "What counts as wages, and the limit of half on what does not", source: "Code on Social Security, 2020, section 2(88), and Code on Wages, 2019, section 2(y), in force since 21 November 2025. Ministry of Labour and Employment, questions and answers as on 25.10.2026, nos. 2, 6, 9, 24, 46 and 122." },
  { about: "Provident fund, 12% each", source: "S.O. 3582(E) of 1 July 2026 (rate). Employees' Provident Funds Scheme, 2026, paragraph 18 (ceiling, nearest rupee)." },
  { about: "Provident fund ceiling of Rs 25,000", source: "S.O. 5109(E) of 17 September 2026, which raised it from Rs 15,000 from that day. September 2026 itself has two ceilings, so work out that month by hand." },
  { about: "Pension 8.33%, deposit-linked insurance 0.5%, administration 0.5% (at least Rs 500 a month)", source: "Rate notifications of 29 June and 1 July 2026 and EPFO's questions and answers on the new ceiling, no. 13." },
  { about: "ESI 0.75% and 3.25%, each to the next higher rupee", source: "Social Security (Central) Rules, 2026 (G.S.R. 344(E) of 8 May 2026), rule 19(1)." },
  { about: "ESI ceiling of Rs 21,000 (Rs 25,000 for a person with a disability)", source: "S.O. 6339(E) of 20 November 2026." },
  { about: "Income tax slabs, rebate and rounding", source: "Income-tax Act, 2025, sections 202, 156, 392, 397 and 516, for the year from 1 April 2026. Check the standard deduction of Rs 75,000 and the cess of 4% as well." },
  { about: "Profession tax, Karnataka", source: "Karnataka Act 33 of 2025, from 1 April 2025: Rs 200 a month, Rs 300 in February, on salaries of Rs 25,000 and more." },
  { about: "Profession tax, Maharashtra", source: "Schedule I to the Act of 1975 as amended from 1 April 2023." },
  { about: "Every other State", source: "Not filled in. Enter the slabs from the State's own schedule. A State that charges by the half-year (Tamil Nadu, Kerala) is entered by hand in the month it falls due." },
];
const L = 10_000_000; // one lakh rupees in paise
export const SUGGESTED_FROM = "2026-10-01";
export const SUGGESTED_RULES: PayrollRules = {
  components: [
    { key: "BASIC", label: "Basic pay", countsAsWages: true, taxable: true }, { key: "DA", label: "Dearness allowance", countsAsWages: true, taxable: true },
    // An allowance paid to everybody every month is not on the list of exclusions, so it starts as wages. The accountant decides.
    { key: "SPECIAL", label: "Special allowance", countsAsWages: true, taxable: true }, { key: "HRA", label: "House rent allowance", countsAsWages: false, taxable: true }, { key: "CONVEYANCE", label: "Conveyance allowance", countsAsWages: false, taxable: true },
  ],
  excludedShareBp: 5000,
  pf: { employeeBp: 1200, employerBp: 1200, ceilingPaise: 2_500_000, epsBp: 833, epsCeilingPaise: 2_500_000, edliBp: 50, adminBp: 50, adminMinPaise: 50_000 },
  esi: { employeeBp: 75, employerBp: 325, ceilingPaise: 2_100_000 },
  pt: [
    { state: "Karnataka", slabs: [{ gender: "ANY", fromPaise: 2_500_000, monthlyPaise: 20_000, februaryPaise: 30_000 }] },
    { state: "Maharashtra", slabs: [{ gender: "MALE", fromPaise: 750_001, monthlyPaise: 17_500, februaryPaise: 17_500 }, { gender: "MALE", fromPaise: 1_000_001, monthlyPaise: 20_000, februaryPaise: 30_000 }, { gender: "FEMALE", fromPaise: 2_500_001, monthlyPaise: 20_000, februaryPaise: 30_000 }] },
  ],
  tds: { taxYear: 2026, slabs: [{ abovePaise: 4 * L, bp: 500 }, { abovePaise: 8 * L, bp: 1000 }, { abovePaise: 12 * L, bp: 1500 }, { abovePaise: 16 * L, bp: 2000 }, { abovePaise: 20 * L, bp: 2500 }, { abovePaise: 24 * L, bp: 3000 }], standardDeductionPaise: 7_500_000, rebateLimitPaise: 12 * L, rebateMaxPaise: 6_000_000, cessBp: 400, surchargeFromPaise: 50 * L, noPanBp: 2000 },
  unpaidLeave: ["OTHER"],
  deductionCapBp: 5000,
};
