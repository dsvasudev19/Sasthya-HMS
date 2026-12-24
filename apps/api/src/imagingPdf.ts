import PDFDocument from "pdfkit";
import { FORM_F_DOCTOR, FORM_F_INDICATIONS, FORM_F_WOMAN, MODALITIES, PCPNDT_NOTICE, type Modality } from "@hms/contracts";
import type { StoredFormF } from "./imaging";
import { verificationLines, type LabReportData } from "./pdf";

const day = (d: Date | string) => new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const at = (d: Date | string) => new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const age = (dob?: Date | null) => (dob ? `${Math.floor((Date.now() - dob.getTime()) / (365.25 * 86_400_000))} y` : "-");

export interface Letterhead { name: string; branchName?: string | null; address?: string | null; phone?: string | null }
/** A plain A4 document with the hospital's letterhead, a title, pairs of facts and blocks of text. Used for reports, Form F and register extracts. */
export function sheet(o: { hospital: Letterhead; title: string; number: string; footer: string }, body: (d: Sheet) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: "A4", margins: { top: 44, left: 44, right: 44, bottom: 30 }, bufferPages: true, info: { Title: `${o.title} ${o.number}`, Producer: "Swasthya HMS" } });
    const chunks: Buffer[] = [];
    pdf.on("data", (c: Buffer) => chunks.push(c)); pdf.on("end", () => resolve(Buffer.concat(chunks))); pdf.on("error", reject);
    const brand = "#0f706f";
    pdf.fillColor(brand).font("Helvetica-Bold").fontSize(17).text(o.hospital.name, 44, 44, { width: 270 });
    pdf.fillColor("#444").font("Helvetica").fontSize(8.5);
    for (const l of [o.hospital.branchName !== o.hospital.name ? o.hospital.branchName : null, o.hospital.address, o.hospital.phone && `Tel: ${o.hospital.phone}`]) if (l) pdf.text(l, { width: 270 });
    const left = pdf.y;
    pdf.fillColor(brand).font("Helvetica-Bold").fontSize(14).text(o.title, 320, 44, { width: 231, align: "right" });
    pdf.fillColor("#444").font("Helvetica").fontSize(9).text(o.number, 320, pdf.y + 2, { width: 231, align: "right" });
    let y = Math.max(left, pdf.y, 92) + 6;
    const line = () => { pdf.moveTo(44, y).lineTo(551, y).lineWidth(0.7).strokeColor("#cbd5e1").stroke(); y += 9; };
    const room = (need: number) => { if (y + need > 760) { pdf.addPage(); y = 50; } };
    line();
    const d: Sheet = {
      line, room,
      band(title, text, kind) { const c = kind === "red" ? ["#fee2e2", "#991b1b"] : ["#fef3c7", "#92400e"]; pdf.font("Helvetica").fontSize(8.5); const h = pdf.heightOfString(text, { width: 487 }) + 24; room(h); pdf.rect(44, y, 507, h).fill(c[0]!); pdf.fillColor(c[1]!).font("Helvetica-Bold").fontSize(10.5).text(title, 54, y + 5, { width: 487 }); pdf.font("Helvetica").fontSize(8.5).text(text, 54, y + 18, { width: 487 }); y += h + 8; },
      facts(rows) {
        for (let i = 0; i < rows.length; i += 2) {
          const pair = rows.slice(i, i + 2);
          const h = Math.max(...pair.map(([, v]) => pdf.font("Helvetica-Bold").fontSize(9.5).heightOfString(v || "-", { width: 235 }))) + 14;
          room(h);
          pair.forEach(([k, v], j) => { const x = j ? 306 : 44; pdf.fillColor("#64748b").font("Helvetica").fontSize(7.5).text(k.toUpperCase(), x, y, { width: 235 }); pdf.fillColor("#0f172a").font("Helvetica-Bold").fontSize(9.5).text(v || "-", x, y + 9, { width: 235 }); });
          y += h;
        }
      },
      block(title, text, strong) {
        if (!text?.trim()) return;
        room(40);
        pdf.fillColor(brand).font("Helvetica-Bold").fontSize(9).text(title.toUpperCase(), 44, y, { width: 507 }); y = pdf.y + 2;
        // Long text is split by line, so a report runs on to the next page instead of off this one.
        for (const l of text.split(/\r?\n/)) { pdf.font(strong ? "Helvetica-Bold" : "Helvetica").fontSize(10); const h = l.trim() ? pdf.heightOfString(l, { width: 507, lineGap: 1.5 }) : 6; room(Math.min(h, 700)); if (l.trim()) { pdf.fillColor("#111").text(l, 44, y, { width: 507, lineGap: 1.5 }); if (h > 700) y = pdf.y - h; } y += h; }
        y += 9;
      },
      small(text, color = "#475569") { pdf.font("Helvetica").fontSize(8.5); const h = pdf.heightOfString(text, { width: 507 }); room(h); pdf.fillColor(color).text(text, 44, y, { width: 507 }); y += h + 4; },
      sign(leftText, rightTitle, rightText) {
        room(74); y = Math.max(y + 34, 0);
        pdf.moveTo(44, y).lineTo(230, y).strokeColor("#94a3b8").stroke(); pdf.fillColor("#475569").font("Helvetica").fontSize(8).text(leftText, 44, y + 4, { width: 240 });
        pdf.moveTo(330, y).lineTo(551, y).strokeColor("#94a3b8").stroke(); pdf.fillColor("#0f172a").font("Helvetica-Bold").fontSize(8.5).text(rightTitle, 330, y + 4, { width: 221, align: "right" }); pdf.fillColor("#64748b").font("Helvetica").fontSize(7.5).text(rightText, { width: 221, align: "right" });
        y = pdf.y + 10;
      },
    };
    body(d);
    const pages = pdf.bufferedPageRange();
    for (let i = 0; i < pages.count; i++) { pdf.switchToPage(i); pdf.fillColor("#94a3b8").font("Helvetica").fontSize(7.5).text(`${o.footer}  Page ${i + 1} of ${pages.count}`, 44, 800, { width: 507, align: "center", lineBreak: false }); }
    pdf.end();
  });
}
export interface Sheet {
  line(): void; room(need: number): void; band(title: string, text: string, kind: "red" | "amber"): void; facts(rows: [string, string][]): void;
  block(title: string, text: string | null | undefined, strong?: boolean): void; small(text: string, color?: string): void; sign(left: string, rightTitle: string, rightText: string): void;
}

export interface ScanReportData {
  hospital: Letterhead; accessionNo: string; study: string; modality: string; laterality?: string | null; performedAt: Date | null; referrer: string | null; clinicalQuestion: string; contrastGiven?: string | null; dose?: Record<string, number> | null; obstetric: boolean;
  patient: { name: string; patientNo: string; gender?: string | null; dob?: Date | null };
  report: { technique?: string | null; findings: string; impression: string; critical: boolean; criticalText?: string | null };
  writtenBy: string | null; issued: LabReportData["issued"]; earlier: { version: number; at: Date; by: string | null; reason: string | null; impression: string }[];
}
const DOSE: Record<string, [string, string]> = { ctdiVolMgy: ["CTDIvol", "mGy"], dlpMgyCm: ["DLP", "mGy·cm"], dapGyCm2: ["Dose-area product", "Gy·cm²"], fluoroSeconds: ["Screening time", "s"], exposures: ["Exposures", ""] };

export function scanReportPdf(d: ScanReportData): Promise<Buffer> {
  const amended = !!d.issued && d.issued.version > 1;
  return sheet({ hospital: d.hospital, title: "RADIOLOGY REPORT", number: `${d.accessionNo}${d.issued ? `  ·  reported ${day(d.issued.firstAt)}` : `  ·  printed ${day(new Date())}`}`, footer: `${d.issued ? "" : "PROVISIONAL. "}Printed from the hospital's radiology record.` }, (s) => {
    if (!d.issued) s.band("PROVISIONAL", "Not verified. The report may change before it is final.", "amber");
    else if (amended) s.band(`Amended report, version ${d.issued.version}, ${day(d.issued.at)}`, `Reason: ${d.earlier.length ? d.earlier.at(-1)!.reason ?? "not recorded" : "not recorded"}. This replaces every earlier version.`, "red");
    s.facts([
      ["Patient", d.patient.name], ["Patient number", d.patient.patientNo], ["Age / sex", `${age(d.patient.dob)} / ${d.patient.gender ? d.patient.gender[0] + d.patient.gender.slice(1).toLowerCase() : "-"}`], ["Referred by", d.referrer ?? "-"],
      ["Scan", `${d.study}${d.laterality ? `, ${d.laterality.toLowerCase()}` : ""} (${MODALITIES[d.modality as Modality] ?? d.modality})`], ["Performed", d.performedAt ? at(d.performedAt) : "-"],
      ...(d.contrastGiven ? [["Contrast given", d.contrastGiven] as [string, string]] : []), ...(d.dose && Object.keys(d.dose).length ? [["Radiation dose", Object.entries(d.dose).map(([k, v]) => `${DOSE[k]?.[0] ?? k} ${v} ${DOSE[k]?.[1] ?? ""}`.trim()).join(", ")] as [string, string]] : []),
    ]);
    s.line();
    s.block("Clinical question", d.clinicalQuestion); s.block("Technique", d.report.technique); s.block("Findings", d.report.findings); s.block("Impression", d.report.impression, true);
    if (d.report.critical) s.block("Critical finding", d.report.criticalText, true);
    for (const e of d.earlier) s.small(`Version ${e.version - 1} was replaced on ${day(e.at)}${e.by ? ` by ${e.by}` : ""}. Reason: ${e.reason ?? "not recorded"}. Its impression was: ${e.impression}`, "#991b1b");
    if (d.obstetric) s.small(PCPNDT_NOTICE);
    const [who, how] = verificationLines(d.issued);
    s.sign(`Reported by: ${d.writtenBy ?? "not recorded"}`, who, [d.issued?.by && d.issued.registrationNo ? `Registration No. ${d.issued.registrationNo}` : "", how].filter(Boolean).join("\n"));
  });
}

/**
 * The particulars Form F asks for, laid out in its order, for checking, signing and copying on to the form or portal of the Appropriate Authority. It is not
 * the statutory form itself, and it covers scans without an invasive procedure only (sections A, B and D).
 */
export function formFPdf(d: { hospital: Letterhead; accessionNo: string; regNo: string; revision: number; savedAt: Date; patient: { name: string; patientNo: string }; form: StoredFormF; declaredAt: Date | null; doctorDeclaredAt: Date | null; study: string }): Promise<Buffer> {
  const f = d.form;
  return sheet({ hospital: d.hospital, title: "FORM F PARTICULARS", number: `${d.accessionNo}  ·  version ${d.revision}, ${day(d.savedAt)}`, footer: "Particulars for Form F under the PC-PNDT Rules, 1996. Not the statutory form." }, (s) => {
    s.band("For the hospital's records and for filling in the authority's form", "Check it against the form in use by your Appropriate Authority. Sending the monthly report to the authority is the hospital's own step. The rules ask for a printed, signed copy to be kept (rule 9).", "amber");
    s.block("Section A", "To be filled in for every scan");
    s.facts([
      ["1. Centre", [d.hospital.name, d.hospital.address].filter(Boolean).join(", ")], ["2. Registration number under the Act", d.regNo], ["3. Patient's name", `${d.patient.name} (${d.patient.patientNo})`], ["   Age", `${f.ageYears} years`],
      ["4. Living children, with sex and age", f.children.length ? f.children.map((c) => `${c.sex === "FEMALE" ? "Girl" : "Boy"}, ${c.ageYears} y`).join("; ") : "None"], ["5. Husband's, wife's, father's or mother's name", f.relativeName], ["6. Full postal address", f.address], ["   Contact number", f.contact ?? "-"],
      ["7. Referred by", f.selfReferral ? "Self-referral" : f.referredBy ?? "-"], ["8. Last menstrual period or weeks of pregnancy", [f.lmp, f.weeks !== undefined ? `${f.weeks} weeks` : null].filter(Boolean).join(", ")],
    ]);
    s.block("Section B", "Non-invasive examination");
    s.block("Indications", [...f.indications].sort((a, b) => a - b).map((n) => `(${n}) ${FORM_F_INDICATIONS[n - 1]}`).join("\n") + (f.indicationNote ? `\nNote: ${f.indicationNote}` : ""));
    s.facts([
      ["Doctor who did the scan", f.doctor ? `${f.doctor.name}, registration no. ${f.doctor.registrationNo}` : "Not signed yet"], ["Procedure", `Ultrasound: ${d.study}`], ["Date of the woman's declaration", d.declaredAt ? day(d.declaredAt) : "Not signed yet"], ["Date of the scan", f.procedureOn ? day(`${f.procedureOn}T00:00:00+05:30`) : "-"],
      ["Result", `See radiology report ${d.accessionNo}`], ["Result told to, and when", f.resultConveyedTo ? `${f.resultConveyedTo}, ${f.resultConveyedOn ?? "-"}` : "-"], ["Indication for MTP from the findings", f.mtpIndication ?? "None recorded"], ["", ""],
    ]);
    s.block("Section D: declaration of the woman", `I, ${d.patient.name}, declare that by undergoing this pre-natal diagnostic procedure ${FORM_F_WOMAN}.${f.womanDeclared?.how === "THUMB" ? `\nThumb impression attested by: ${f.womanDeclared.witness}` : ""}`);
    s.sign("Date", d.patient.name, "Signature or thumb impression");
    s.block("Section D: declaration of the doctor", `I, ${f.doctor?.name ?? "________________"}, declare that while conducting the scan on ${d.patient.name}, ${FORM_F_DOCTOR}.`);
    s.sign("Date", f.doctor?.name ?? "Name of the doctor", `Signature, seal and registration number${f.doctor ? ` ${f.doctor.registrationNo}` : ""}`);
    s.small(PCPNDT_NOTICE);
  });
}
