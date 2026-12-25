import { calendarDay, dayOf, Letter, rs, type Letterhead } from "./letter";
import type { MonthFigures, Months } from "./routes/executive";

const SOURCE: Record<string, string> = { CONSULTATION: "Consultations", IPD: "Inpatient stays", ER: "Emergency", OT: "Day-care surgery", PHARMACY: "Pharmacy", LAB: "Laboratory", PACKAGE: "Packages", HEALTH_CARD: "Health cards", MANUAL: "Services and other" };
const METHOD: Record<string, string> = { CASH: "Cash", UPI: "UPI", CARD: "Card", CHEQUE: "Cheque", BANK_TRANSFER: "Bank transfer", INSURANCE: "Insurers" };
const count = (n: number) => n.toLocaleString("en-IN");
const share = (n: number | null) => (n === null ? "-" : `${n}%`);

/** One month on paper: what was billed and received, by whom and for what, who still owes, and how the wards and the pharmacy stand. */
export function monthlyPdf(f: MonthFigures, m: Months, o: { head: Letterhead; title: string; branches: string; doctor: (id: string | null) => string }): Promise<Buffer> {
  const d = new Letter(o.head, "Monthly summary", null, [o.title, o.branches, m.running ? `Up to ${calendarDay(m.to)}` : `${calendarDay(m.from)} to ${calendarDay(m.to)}`]);
  const n = f.now, p = f.prev, before = m.running ? "Same days, month before" : "Month before";
  const cols = [{ label: "Money", w: 260 }, { label: m.running ? "This month so far" : o.title, w: 130, right: true }, { label: before, w: 130, right: true }];
  d.table(cols, [
    [`Billed, ${count(n.bills)} ${n.bills === 1 ? "bill" : "bills"}`, rs(n.billedPaise), rs(p.billedPaise)],
    ["Discounts given on these bills", rs(n.discountPaise), rs(p.discountPaise)],
    [`Credit notes, ${count(n.creditNotes)}`, rs(n.creditedPaise), rs(p.creditedPaise)],
    ["Received, deposits included", rs(n.receivedPaise), rs(p.receivedPaise)],
    ["Given back to patients", rs(n.refundedPaise), rs(p.refundedPaise)],
    ["Received less given back", rs(n.receivedPaise - n.refundedPaise), rs(p.receivedPaise - p.refundedPaise)],
    ["Of the bills of the month, paid by now", share(n.settledPercent), share(p.settledPercent)],
  ], [5]);
  d.para("Received counts all money that came in during the month, also for older bills and as deposits, so it is not a part of what was billed.", { muted: true, size: 8 }).gap(6);
  const ways = Object.entries(n.byMethod).filter(([, v]) => v !== 0);
  if (ways.length) d.table([{ label: "How the money came, less what was given back", w: 390 }, { label: "Amount", w: 130, right: true }], [...ways.map(([k, v]) => [METHOD[k] ?? k, rs(v)]), ["Total", rs(ways.reduce((a, [, v]) => a + v, 0))]], [ways.length]);
  if (f.sources.length) d.table([{ label: "Billed by department", w: 280 }, { label: "Bills", w: 80, right: true }, { label: "Share", w: 70, right: true }, { label: "Amount", w: 130, right: true }],
    [...f.sources.map((s) => [SOURCE[s.source] ?? s.source, count(s.bills), share(n.billedPaise ? Math.round((s.billedPaise / n.billedPaise) * 1000) / 10 : null), rs(s.billedPaise)]), ["Total", count(n.bills), "", rs(n.billedPaise)]], [f.sources.length]);
  if (f.doctors.length) d.table([{ label: "Billed on each doctor's visits and admissions", w: 280 }, { label: "Visits done", w: 80, right: true }, { label: "Bills", w: 70, right: true }, { label: "Amount", w: 130, right: true }],
    [...f.doctors.map((x) => [o.doctor(x.doctorId), x.doctorId ? count(x.visits) : "", count(x.bills), rs(x.billedPaise)]), ["Total", "", count(n.bills), rs(n.billedPaise)]], [f.doctors.length]);
  const v = f.visits, w = f.prevVisits;
  d.table([{ label: "Patients", w: 260 }, cols[1]!, cols[2]!], [
    ["Visits booked", count(v.booked), count(w.booked)], ["Visits done", count(v.completed), count(w.completed)], ["Cancelled", count(v.cancelled), count(w.cancelled)],
    ["Did not come", `${count(v.noShows)}${v.noShowPercent === null ? "" : ` (${v.noShowPercent}%)`}`, `${count(w.noShows)}${w.noShowPercent === null ? "" : ` (${w.noShowPercent}%)`}`], ["New patients registered", count(v.newPatients), count(w.newPatients)],
  ]);
  const b = f.beds;
  if (b.beds) { d.heading("Wards"); d.facts([["Beds in service", count(b.beds)], ["Beds used", share(b.occupancyPercent)], ["Admitted", count(b.admitted)], ["Discharged", count(b.discharged)], ["Average stay", b.averageStayDays === null ? null : `${b.averageStayDays} ${b.averageStayDays === 1 ? "day" : "days"}`]]); }
  // Dues and stock are only known as they stand: there is no picture of them kept for a day in the past.
  d.heading(`As it stands on ${dayOf(new Date())}`);
  d.facts([
    ["Patients owe", `${rs(f.dues.patientsPaise)} on ${count(f.dues.bills)} ${f.dues.bills === 1 ? "bill" : "bills"}`], ["Over 30 days", `${rs(f.dues.overMonth.paise)} on ${count(f.dues.overMonth.bills)}`],
    ["Companies owe", f.dues.companiesPaise ? rs(f.dues.companiesPaise) : null],
    ["Stock at cost", f.stock.valuePaise || f.stock.batchesWithoutCost ? `${rs(f.stock.valuePaise)}${f.stock.batchesWithoutCost ? `, ${count(f.stock.batchesWithoutCost)} batches have no cost noted` : ""}` : null],
    ["Expires in 60 days", f.stock.expiringBatches ? rs(f.stock.expiringPaise) : null], ["Expired on shelf", f.stock.expiredBatches ? rs(f.stock.expiredPaise) : null],
  ]);
  return d.finish(`Monthly summary, ${o.title}`);
}
