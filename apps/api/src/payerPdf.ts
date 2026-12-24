import { calendarDay, dayOf, Letter, rs, type Letterhead } from "./letter";
import { rupeesInWords } from "./taxPdf";

const printed = () => `Printed ${dayOf(new Date())}`;

export interface ClaimPaper {
  claimNo: string; kind: string; payTo: string; diagnosis: string | null; serviceDate: Date; preauthRequestedPaise: number; preauthApprovedPaise: number; billedPaise: number; claimedPaise: number; preauthNo: string | null; payerClaimNo: string | null; packageCode: string | null; notes: string | null;
  patient: { fullName: string; patientNo: string; phone: string | null; gender: string | null; dateOfBirth: Date | null }; payer: { name: string; kind: string }; branch: { name: string };
  policy: { policyNo: string; memberId: string | null; insurerName: string | null; holderName: string | null; relationship: string | null; validFrom: Date | null; validUntil: Date | null; sumInsuredPaise: number | null } | null;
  admission: { admissionNo: string; admittedAt: Date; dischargedAt: Date | null; doctor: string | null; reason: string; room: string; roomRatePaise: number } | null;
  invoice: { invoiceNo: string; totalPaise: number; createdAt: Date; lines: { description: string; amountPaise: number }[] } | null; documents: { document: { title: string; createdAt: Date } }[];
}
const REL: Record<string, string> = { SELF: "Self", SPOUSE: "Spouse", CHILD: "Child", PARENT: "Parent", OTHER: "Other" };

/** The covering letter with a claim, or the pre-authorisation request, laid out in a plain format of our own: it copies no insurer's, TPA's or regulator's form. */
export function claimPdf(kind: "summary" | "preauth", c: ClaimPaper, h: Letterhead): Promise<Buffer> {
  const pre = kind === "preauth", d = new Letter(h, pre ? "Pre-authorisation request" : "Claim summary", c.claimNo, [printed()]);
  d.para(`To: ${c.payer.name}${c.policy?.insurerName ? ` (for ${c.policy.insurerName})` : ""}`, { bold: true, size: 9.5 });
  d.para(pre ? `We request pre-authorisation of ${rs(c.preauthRequestedPaise)} for cashless treatment of the patient named below.` : `Please find our claim of ${rs(c.claimedPaise)} for the treatment of the patient named below, with the papers listed.`, { size: 9.5 }).gap(6);
  d.heading("Patient").facts([["Name", c.patient.fullName], ["Hospital no.", c.patient.patientNo], ["Date of birth", c.patient.dateOfBirth ? calendarDay(c.patient.dateOfBirth) : null], ["Sex", c.patient.gender ? c.patient.gender[0] + c.patient.gender.slice(1).toLowerCase() : null], ["Phone", c.patient.phone]]);
  if (c.policy) d.heading("Policy").facts([["Policy no.", c.policy.policyNo], ["Member ID", c.policy.memberId], ["Policy holder", c.policy.holderName], ["Relationship", c.policy.relationship ? REL[c.policy.relationship]! : null], ["Valid", c.policy.validFrom || c.policy.validUntil ? `${calendarDay(c.policy.validFrom)} to ${calendarDay(c.policy.validUntil)}` : null], ["Sum insured", c.policy.sumInsuredPaise ? rs(c.policy.sumInsuredPaise) : null]]);
  d.heading("Treatment").facts([["Diagnosis", c.diagnosis], ["Admitted for", c.admission?.reason], ["Doctor", c.admission?.doctor], ["Admission no.", c.admission?.admissionNo], [c.admission ? "Admitted" : "Treated on", c.admission ? dayOf(c.admission.admittedAt) : calendarDay(c.serviceDate)], ["Discharged", c.admission?.dischargedAt ? dayOf(c.admission.dischargedAt) : null], ["Room", c.admission?.room], ["Room rate", c.admission?.roomRatePaise ? `${rs(c.admission.roomRatePaise)} a day` : null], ["Package code", c.packageCode], ["Pre-auth no.", c.preauthNo], ["Your claim no.", c.payerClaimNo]]);
  if (pre) { d.totals([["Amount requested", rs(c.preauthRequestedPaise), true]]).para(rupeesInWords(c.preauthRequestedPaise), { bold: true }); if (c.notes) d.para(c.notes); d.gap(6); }
  if (!pre && c.invoice) {
    d.heading(`Final bill ${c.invoice.invoiceNo}, ${dayOf(c.invoice.createdAt)}`);
    d.table([{ label: "Particulars", w: 390 }, { label: "Amount", w: 117, right: true }], c.invoice.lines.map((l) => [l.description, rs(l.amountPaise)]));
    d.totals([["Total of the bill", rs(c.invoice.totalPaise)], ["Pre-authorised", rs(c.preauthApprovedPaise)], ["Amount claimed", rs(c.claimedPaise), true]]).para(rupeesInWords(c.claimedPaise), { bold: true }).gap(6);
  }
  d.heading("Papers enclosed");
  if (!c.documents.length) d.para("None listed.");
  c.documents.forEach((x, i) => d.para(`${i + 1}. ${x.document.title} (added ${dayOf(x.document.createdAt)})`));
  d.sign([pre ? "Treating doctor: name, registration no. and signature" : "Patient or relative: signature", `For ${h.name}: name, signature and seal`]);
  return d.finish("The hospital's own format. If the insurer or TPA has a form of its own, attach that too.");
}

export interface StatementPaper {
  statementNo: string; fromDate: Date; toDate: Date; issuedAt: Date; dueOn: Date; status: string; totalPaise: number; duePaise: number;
  company: { name: string; address: string | null; gstin: string | null; contactName: string | null };
  lines: { invoiceNo: string; date: Date; patient: string; employeeNo: string | null; letterNo: string | null; billPaise: number; amountPaise: number; duePaise: number }[];
  receipts: { reference: string; receivedOn: Date; amountPaise: number; tdsPaise: number }[];
}
/** One consolidated bill to a company. It lists bills already raised; it is not a further tax invoice. */
export function statementPdf(s: StatementPaper, h: Letterhead): Promise<Buffer> {
  const d = new Letter(h, s.status === "CANCELLED" ? "Statement (cancelled)" : "Statement of bills", s.statementNo, [`Issued ${dayOf(s.issuedAt)}`]);
  d.sides({ title: "Billed to", name: s.company.name, lines: [s.company.address, s.company.gstin && `GSTIN ${s.company.gstin}`, s.company.contactName && `Attention: ${s.company.contactName}`] }, [`Bills from ${calendarDay(s.fromDate)} to ${calendarDay(s.toDate)}`, `Please pay by ${calendarDay(s.dueOn)}`]);
  d.table([{ label: "#", w: 20 }, { label: "Date", w: 60 }, { label: "Bill no.", w: 96 }, { label: "Patient", w: 128 }, { label: "Employee / letter", w: 80 }, { label: "Bill total", w: 70, right: true }, { label: "Your share", w: 70, right: true }], s.lines.map((l, i) => [String(i + 1), dayOf(l.date), l.invoiceNo, l.patient, [l.employeeNo, l.letterNo].filter(Boolean).join(" / ") || "-", rs(l.billPaise), rs(l.amountPaise)]));
  d.totals([["Total of this statement", rs(s.totalPaise), true], ["Received or adjusted", rs(s.totalPaise - s.duePaise)], ["Balance to pay", rs(s.duePaise), true]]).para(rupeesInWords(s.totalPaise), { bold: true }).gap(8);
  if (s.receipts.length) d.heading("Received against these bills").table([{ label: "Date", w: 90 }, { label: "Reference", w: 217 }, { label: "Amount", w: 100, right: true }, { label: "Tax deducted", w: 100, right: true }], s.receipts.map((r) => [calendarDay(r.receivedOn), r.reference, rs(r.amountPaise), rs(r.tdsPaise)]));
  d.sign([`For ${h.name}`]);
  return d.finish("A list of bills already issued to the patients named. It is not a further tax invoice.");
}

export interface OrderPaper {
  poNo: string; status: string; orderedAt: Date | null; createdAt: Date; notes: string | null; supplier: { name: string; address: string | null; phone: string | null; gstin: string | null };
  lines: { name: string; qty: number; costPaise: number }[]; deliverTo: string; drugLicence: string;
}
/** What the pharmacy sends to a supplier. */
export function orderPdf(o: OrderPaper, h: Letterhead): Promise<Buffer> {
  const draft = o.status === "DRAFT", d = new Letter(h, draft ? "Purchase order (draft)" : o.status === "CANCELLED" ? "Purchase order (cancelled)" : "Purchase order", o.poNo, [`Date ${dayOf(o.orderedAt ?? o.createdAt)}`]);
  d.sides({ title: "To", name: o.supplier.name, lines: [o.supplier.address, o.supplier.phone && `Phone ${o.supplier.phone}`, o.supplier.gstin && `GSTIN ${o.supplier.gstin}`] }, [`Deliver to ${o.deliverTo}`, ...(o.drugLicence ? [`Our drug licence ${o.drugLicence}`] : [])]);
  const total = o.lines.reduce((a, l) => a + l.qty * l.costPaise, 0);
  d.table([{ label: "#", w: 22 }, { label: "Item", w: 270 }, { label: "Quantity", w: 60, right: true }, { label: "Expected cost", w: 80, right: true }, { label: "Amount", w: 90, right: true }], o.lines.map((l, i) => [String(i + 1), l.name, l.qty.toLocaleString("en-IN"), l.costPaise ? rs(l.costPaise) : "-", l.costPaise ? rs(l.qty * l.costPaise) : "-"]));
  if (total) d.totals([["Expected total", rs(total), true]]);
  if (o.notes) d.para(o.notes);
  d.para("Quantities are in single units. Please print batch number, expiry, HSN and GST on your bill, and quote this order number.", { muted: true, size: 8 });
  d.sign([`For ${h.name}`]);
  return d.finish(`Purchase order ${o.poNo}`);
}

export interface PayoutPaper { doctor: string; period: string; grossPaise: number; sharePaise: number; broughtPaise: number; payablePaise: number; carryPaise: number; lines: { source: string; bills: number; receivedPaise: number; refundedPaise: number; netPaise: number; percent: number; sharePaise: number }[]; payout: { status: string; sharePaise: number; paidAt: Date | null; reference: string | null } | null }
/** What a doctor earned in a month and how it was worked out. */
export function payoutPdf(s: PayoutPaper, h: Letterhead): Promise<Buffer> {
  const month = new Date(`${s.period}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  const d = new Letter(h, "Doctor payout statement", null, [month, printed()]);
  d.sides({ title: "Doctor", name: s.doctor, lines: [] }, [s.payout?.status === "PAID" ? `Paid ${dayOf(s.payout.paidAt)}${s.payout.reference ? `, reference ${s.payout.reference}` : ""}` : s.payout?.status === "CARRIED" ? "Approved, nothing to pay for this month" : s.payout ? "Approved, not paid yet" : "Not approved yet, the figures may still change"]);
  d.table([{ label: "For", w: 120 }, { label: "Bills", w: 40, right: true }, { label: "Received", w: 80, right: true }, { label: "Refunded", w: 80, right: true }, { label: "Net", w: 80, right: true }, { label: "Share", w: 45, right: true }, { label: "Amount", w: 80, right: true }], s.lines.map((l) => [l.source === "IPD" ? "Inpatient stays" : "Consultations", String(l.bills), rs(l.receivedPaise), rs(l.refundedPaise), rs(l.netPaise), `${l.percent}%`, rs(l.sharePaise)]));
  // Once a month is approved its share is what was fixed then, whatever moved on the bills since.
  const earned = s.payout ? s.payablePaise + s.carryPaise - s.broughtPaise : s.sharePaise;
  d.totals([["Net received", rs(s.grossPaise)], ["Doctor's share", rs(earned)], ...(s.broughtPaise ? [["Below zero from earlier months", rs(s.broughtPaise)] as [string, string]] : []), ["To pay", rs(s.payablePaise), true], ...(s.carryPaise ? [["Goes on to the next month", rs(s.carryPaise)] as [string, string]] : [])]).para(rupeesInWords(s.payablePaise), { bold: true });
  if (s.carryPaise) d.para("More was refunded than received on this doctor's bills. The difference is taken off the next month that is approved.", { muted: true, size: 8 });
  if (s.payout && earned !== s.sharePaise) d.para("The share was fixed when the month was approved. Money received or refunded since then for that month is not in it.", { muted: true, size: 8 });
  d.para("Worked out on money received in the month for this doctor's bills, less refunds made in the month. No tax has been deducted here.", { muted: true, size: 8 });
  d.sign([`For ${h.name}`]);
  return d.finish(`Doctor payout statement, ${s.doctor}, ${month}`);
}
