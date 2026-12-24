import type { StayAccount } from "./ipdBill";
import { dayOf, Letter, rs, type Letterhead } from "./letter";

/** What a stay comes to so far, for the family to read and plan by. Says on its face that it is an estimate and not a tax invoice. */
export function interimBillPdf(o: { hospital: Letterhead; patient: { name: string; patientNo: string }; admissionNo: string; admittedAt: Date; ward: string; doctor: string; at: Date; account: StayAccount }): Promise<Buffer> {
  const a = o.account, d = new Letter(o.hospital, "Interim bill", null, [`As on ${dayOf(o.at)}`, "Not a tax invoice"]);
  d.sides({ title: "Patient", name: o.patient.name, lines: [`Patient no. ${o.patient.patientNo}`] }, [`Admission ${o.admissionNo}, ${dayOf(o.admittedAt)}`, o.ward, o.doctor && `Under ${o.doctor}`].filter(Boolean) as string[]);
  const cols = (label: string) => [{ label, w: 390 }, { label: "Amount", w: 117, right: true }];
  const inside = (p: { quantity: number; saleNo: string } | null) => (p ? `, ${p.quantity} in package ${p.saleNo}` : "");
  const stay = [
    ...a.beds.map((b) => [`${b.description} at ${rs(b.unitPaise)} a day${inside(b.inPackage)}`, rs(b.amountPaise)]),
    ...a.charges.map((c) => [`${c.description}${c.quantity > 1 ? ` x ${c.quantity}` : ""} (${dayOf(c.chargedOn)})${inside(c.inPackage)}`, rs(c.amountPaise)]),
    ...a.packages.map((p) => [p.line.description, rs(p.amountPaise)]),
    ...a.theatreUnpriced.map((t) => [`${t.procedure}, theatre (${dayOf(t.on)})`, "to be added"]),
    ["Total for the stay", rs(a.stayPaise)],
  ];
  d.table(cols("This stay so far"), stay, [stay.length - 1]);
  const during = a.otherBills.filter((b) => b.duringStay), before = a.otherBills.filter((b) => !b.duringStay);
  if (during.length) d.table(cols("Billed separately during this stay and still unpaid"), [...during.map((b) => [`${b.invoiceNo} (${dayOf(b.createdAt)}): ${b.items.join(", ")}`, rs(b.duePaise)]), ["Total", rs(a.otherPaise)]], [during.length]);
  if (a.deposits.length) d.table(cols("Deposits not yet used"), a.deposits.map((r) => [`${r.receiptNo} (${dayOf(r.createdAt)})${r.chequeStatus === "PENDING" ? ", cheque not cleared yet" : ""}`, rs(-r.balancePaise)]));
  if (a.insurer?.expectedPaise) d.table(cols(`${a.insurer.payer}, claim ${a.insurer.claimNo}`), [["Expected from the insurer", rs(-Math.min(a.stayPaise, a.insurer.expectedPaise))]]);
  d.totals([[a.toReturnPaise > 0 ? "Deposit left over so far" : "To pay so far", rs(a.toReturnPaise > 0 ? a.toReturnPaise : a.toPayPaise), true]]);
  if (before.length) d.para(`Also unpaid from before this stay: ${before.map((b) => `${b.invoiceNo} ${rs(b.duePaise)}`).join(", ")}`, { muted: true });
  d.para("An estimate up to the date above. Bed charges grow with each day, and charges may still be added. The final bill is given at discharge.", { muted: true, size: 8 });
  return d.finish(`Interim bill, ${o.patient.name}, admission ${o.admissionNo}`);
}
