import { anyScript } from "./anyScript";
import PDFDocument from "./pdfDoc";
import { rupeesInWords } from "./taxPdf";

const rs = (p: number) => `Rs ${(p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = (d: Date | string | null | undefined, tz = "Asia/Kolkata") => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: tz }) : "-");
/** A calendar day (a policy's start, a statement's end) has no time zone to shift it. */
const day = (d: Date | string | null | undefined) => date(d, "UTC");
/** The built-in PDF font has no arrow or rupee sign. */
const plain = (s: string) => s.replace(/→/g, "to").replace(/₹/g, "Rs ");
const GREEN = "#0f5a5b", MUTE = "#6b7280", L = 44, W = 507;

export interface Letterhead { name: string; address?: string | null; phone?: string | null; gstin?: string | null }
type Pdf = InstanceType<typeof PDFDocument>;

function page(h: Letterhead, title: string, no: string, draw: (pdf: Pdf, at: { y: number }) => void, footer: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = anyScript(new PDFDocument({ size: "A4", margins: { top: 44, left: L, right: 44, bottom: 20 }, bufferPages: true, info: { Title: `${title} ${no}`, Producer: "Swasthya HMS" } }));
    const chunks: Buffer[] = [];
    pdf.on("data", (c: Buffer) => chunks.push(c)); pdf.on("end", () => resolve(Buffer.concat(chunks))); pdf.on("error", reject);
    pdf.fillColor(GREEN).font("Helvetica-Bold").fontSize(16).text(h.name, L, 40, { width: 280 });
    pdf.fillColor("#444").font("Helvetica").fontSize(9);
    for (const l of [h.address, h.phone ? `Phone ${h.phone}` : "", h.gstin ? `GSTIN ${h.gstin}` : ""].filter(Boolean) as string[]) pdf.text(l, L, pdf.y, { width: 280 });
    const left = pdf.y;
    pdf.fillColor(GREEN).font("Helvetica-Bold").fontSize(14).text(title, 330, 42, { width: 221, align: "right" });
    pdf.fillColor("#444").font("Helvetica").fontSize(9).text(`No. ${no}`, 330, pdf.y + 2, { width: 221, align: "right" }).text(`Printed ${date(new Date())}`, { width: 221, align: "right" });
    const at = { y: Math.max(left, pdf.y, 92) + 8 };
    pdf.moveTo(L, at.y).lineTo(L + W, at.y).lineWidth(1).strokeColor(GREEN).stroke(); at.y += 12;
    draw(pdf, at);
    const n = pdf.bufferedPageRange().count;
    for (let i = 0; i < n; i++) { pdf.switchToPage(i); pdf.font("Helvetica").fontSize(7.5).fillColor(MUTE).text(`${footer}   Page ${i + 1} of ${n}`, L, 806, { width: W, align: "center", lineBreak: false }); }
    pdf.end();
  });
}
const room = (pdf: Pdf, at: { y: number }, h: number) => { if (at.y + h > 780) { pdf.addPage(); at.y = 50; } };
const heading = (pdf: Pdf, at: { y: number }, t: string) => { room(pdf, at, 40); pdf.fillColor(GREEN).font("Helvetica-Bold").fontSize(10).text(t, L, at.y); at.y = pdf.y + 4; };
/** Label and value, two pairs to a row. */
function facts(pdf: Pdf, at: { y: number }, rows: [string, string | null | undefined][]) {
  const f = rows.filter((r): r is [string, string] => !!r[1]);
  for (let i = 0; i < f.length; i += 2) {
    const pair = f.slice(i, i + 2);
    pdf.font("Helvetica").fontSize(9);
    const h = Math.max(...pair.map(([, v]) => pdf.heightOfString(plain(v), { width: 150 })));
    room(pdf, at, h + 6);
    pair.forEach(([k, v], j) => { const x = L + j * 256; pdf.fillColor(MUTE).text(k, x, at.y, { width: 95 }); pdf.fillColor("#111").text(plain(v), x + 98, at.y, { width: 150 }); });
    at.y += h + 5;
  }
  at.y += 6;
}
function table(pdf: Pdf, at: { y: number }, cols: { label: string; w: number; right?: boolean }[], rows: string[][]) {
  const head = () => { pdf.rect(L, at.y, W, 18).fill("#e6f4f3"); pdf.fillColor(GREEN).font("Helvetica-Bold").fontSize(8.5); let x = L + 4; for (const c of cols) { pdf.text(c.label, x, at.y + 5, { width: c.w - 6, align: c.right ? "right" : "left" }); x += c.w; } at.y += 22; pdf.font("Helvetica").fontSize(8.5).fillColor("#111"); };
  room(pdf, at, 50); head();
  for (const r of rows) {
    const h = Math.max(...r.map((v, i) => pdf.heightOfString(plain(v), { width: cols[i]!.w - 6 })));
    if (at.y + h > 780) { pdf.addPage(); at.y = 50; head(); }
    let x = L + 4;
    r.forEach((v, i) => { pdf.text(plain(v), x, at.y, { width: cols[i]!.w - 6, align: cols[i]!.right ? "right" : "left" }); x += cols[i]!.w; });
    at.y += h + 5; pdf.moveTo(L, at.y - 2).lineTo(L + W, at.y - 2).lineWidth(0.5).strokeColor("#e5e7eb").stroke();
  }
  at.y += 6;
}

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
  const pre = kind === "preauth";
  return page(h, pre ? "Pre-authorisation request" : "Claim summary", c.claimNo, (pdf, at) => {
    pdf.fillColor("#111").font("Helvetica").fontSize(9.5).text(`To: ${c.payer.name}${c.policy?.insurerName ? ` (for ${c.policy.insurerName})` : ""}`, L, at.y);
    pdf.moveDown(0.6).text(pre ? `We request pre-authorisation of ${rs(c.preauthRequestedPaise)} for cashless treatment of the patient named below.` : `Please find our claim of ${rs(c.claimedPaise)} for the treatment of the patient named below, with the papers listed.`, { width: W });
    at.y = pdf.y + 12;
    heading(pdf, at, "Patient");
    facts(pdf, at, [["Name", c.patient.fullName], ["Hospital no.", c.patient.patientNo], ["Date of birth", c.patient.dateOfBirth ? day(c.patient.dateOfBirth) : null], ["Sex", c.patient.gender ? c.patient.gender[0] + c.patient.gender.slice(1).toLowerCase() : null], ["Phone", c.patient.phone]]);
    if (c.policy) { heading(pdf, at, "Policy"); facts(pdf, at, [["Policy no.", c.policy.policyNo], ["Member ID", c.policy.memberId], ["Policy holder", c.policy.holderName], ["Relationship", c.policy.relationship ? REL[c.policy.relationship]! : null], ["Valid", c.policy.validFrom || c.policy.validUntil ? `${day(c.policy.validFrom)} to ${day(c.policy.validUntil)}` : null], ["Sum insured", c.policy.sumInsuredPaise ? rs(c.policy.sumInsuredPaise) : null]]); }
    heading(pdf, at, "Treatment");
    facts(pdf, at, [["Diagnosis", c.diagnosis], ["Reason for admission", c.admission?.reason], ["Doctor", c.admission?.doctor], ["Admission no.", c.admission?.admissionNo], [c.admission ? "Admitted" : "Date of treatment", c.admission ? date(c.admission.admittedAt) : day(c.serviceDate)], ["Discharged", c.admission?.dischargedAt ? date(c.admission.dischargedAt) : null], ["Room", c.admission?.room], ["Room rate", c.admission?.roomRatePaise ? `${rs(c.admission.roomRatePaise)} a day` : null], ["Package code", c.packageCode], ["Pre-auth no.", c.preauthNo], ["Your claim no.", c.payerClaimNo]]);
    if (pre) facts(pdf, at, [["Amount requested", rs(c.preauthRequestedPaise)], ["Notes", c.notes]]);
    if (!pre && c.invoice) {
      heading(pdf, at, `Final bill ${c.invoice.invoiceNo}, ${date(c.invoice.createdAt)}`);
      table(pdf, at, [{ label: "Particulars", w: 390 }, { label: "Amount", w: 117, right: true }], [...c.invoice.lines.map((l) => [l.description, rs(l.amountPaise)]), ["Total of the bill", rs(c.invoice.totalPaise)], ["Pre-authorised", rs(c.preauthApprovedPaise)], ["Amount claimed", rs(c.claimedPaise)]]);
      pdf.font("Helvetica-Oblique").fontSize(9).text(`Amount claimed in words: ${rupeesInWords(c.claimedPaise)}`, L, at.y, { width: W }); at.y = pdf.y + 10;
    }
    heading(pdf, at, "Papers enclosed");
    pdf.font("Helvetica").fontSize(9).fillColor("#111");
    if (!c.documents.length) { pdf.text("None listed.", L, at.y); at.y = pdf.y + 6; }
    c.documents.forEach((d, i) => { room(pdf, at, 16); pdf.text(`${i + 1}. ${plain(d.document.title)} (added ${date(d.document.createdAt)})`, L, at.y, { width: W }); at.y = pdf.y + 3; });
    room(pdf, at, 90); at.y += 46;
    pdf.moveTo(L, at.y).lineTo(L + 190, at.y).moveTo(L + 300, at.y).lineTo(L + W, at.y).lineWidth(0.7).strokeColor("#111").stroke();
    pdf.fontSize(8.5).fillColor(MUTE).text(pre ? "Treating doctor: name, registration no. and signature" : "Patient or relative: signature", L, at.y + 4, { width: 220 }).text("For the hospital: name, signature and seal", L + 300, at.y + 4, { width: 207 });
  }, "Hospital's own format. If your insurer or TPA has a form of its own, attach that too.");
}

export interface StatementPaper {
  statementNo: string; fromDate: Date; toDate: Date; issuedAt: Date; dueOn: Date; status: string; totalPaise: number; duePaise: number;
  company: { name: string; address: string | null; gstin: string | null; contactName: string | null };
  lines: { invoiceNo: string; date: Date; patient: string; employeeNo: string | null; letterNo: string | null; billPaise: number; amountPaise: number; duePaise: number }[];
  receipts: { reference: string; receivedOn: Date; amountPaise: number; tdsPaise: number }[];
}
/** One consolidated bill to a company. It lists bills already raised; it is not a further tax invoice. */
export const statementPdf = (s: StatementPaper, h: Letterhead) => page(h, s.status === "CANCELLED" ? "Statement (cancelled)" : "Consolidated statement", s.statementNo, (pdf, at) => {
  pdf.fillColor("#111").font("Helvetica-Bold").fontSize(10).text(`Billed to ${s.company.name}`, L, at.y, { width: 280 });
  pdf.font("Helvetica").fontSize(9);
  for (const l of [s.company.address, s.company.gstin ? `GSTIN ${s.company.gstin}` : "", s.company.contactName ? `Attention: ${s.company.contactName}` : ""].filter(Boolean) as string[]) pdf.text(l, L, pdf.y, { width: 280 });
  const left = pdf.y;
  pdf.text(`Bills from ${day(s.fromDate)} to ${day(s.toDate)}`, 330, at.y, { width: 221, align: "right" }).text(`Issued ${date(s.issuedAt)}`, { width: 221, align: "right" }).text(`Please pay by ${day(s.dueOn)}`, { width: 221, align: "right" });
  at.y = Math.max(left, pdf.y) + 14;
  table(pdf, at, [{ label: "Date", w: 62 }, { label: "Bill no.", w: 92 }, { label: "Patient", w: 128 }, { label: "Employee / letter", w: 85 }, { label: "Bill total", w: 70, right: true }, { label: "Your share", w: 70, right: true }], s.lines.map((l) => [date(l.date), l.invoiceNo, l.patient, [l.employeeNo, l.letterNo].filter(Boolean).join(" / ") || "-", rs(l.billPaise), rs(l.amountPaise)]));
  room(pdf, at, 90);
  for (const [k, v, b] of [["Total of this statement", s.totalPaise, true], ["Received or adjusted", s.totalPaise - s.duePaise, false], ["Balance to pay", s.duePaise, true]] as const) { pdf.font(b ? "Helvetica-Bold" : "Helvetica").fontSize(b ? 10.5 : 9).fillColor("#111").text(k, 300, at.y, { width: 150, align: "right" }).text(rs(v), 455, at.y, { width: 96, align: "right" }); at.y += b ? 17 : 14; }
  pdf.font("Helvetica-Oblique").fontSize(9).text(`Total in words: ${rupeesInWords(s.totalPaise)}`, L, at.y + 4, { width: W }); at.y = pdf.y + 12;
  if (s.receipts.length) { heading(pdf, at, "Received against these bills"); table(pdf, at, [{ label: "Date", w: 90 }, { label: "Reference", w: 217 }, { label: "Amount", w: 100, right: true }, { label: "Tax deducted", w: 100, right: true }], s.receipts.map((r) => [day(r.receivedOn), r.reference, rs(r.amountPaise), rs(r.tdsPaise)])); }
}, "A list of bills already issued to the patients named. It is not a further tax invoice.");
