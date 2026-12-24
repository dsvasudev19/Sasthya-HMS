import PDFDocument from "pdfkit";
import type { chartOf } from "./wardMedicines";

const date = (d: Date | string) => new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const time = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const dr = (n: string) => (n ? `Dr ${n.replace(/^Dr\.? /i, "")}` : "");
const TEAL = "#0f5a5b", INK = "#111827", MUTE = "#6b7280", LINE = "#d1d5db", RED = "#b91c1c";
const TYPE_LABEL: Record<string, string> = { RECOVERED: "Recovered, sent home", REFERRED: "Referred to another hospital", LAMA: "Left against medical advice", ABSCONDED: "Left without telling the hospital", DEATH: "Died" };

// The built-in fonts hold Western letters only. Signs with a plain twin are written with it; anything else is said to be missing, because a garbled
// instruction on a discharge paper is worse than a gap that sends the reader to the screen.
const TWIN: Record<string, string> = { "₂": "2", "₹": "Rs ", "−": "-", "≥": ">=", "≤": "<=", "→": "to", "′": "'", "″": '"', "\u00a0": " ", "\u202f": " ", "\u2011": "-" };
export const printable = (t: string) => t.replace(/[₂₹−≥≤→′″\u00a0\u202f\u2011]/g, (c) => TWIN[c]!).replace(/[^\n\r\t\x20-\x7e\u00a1-\u00ff‘’‚“”„–—•…€™ŠšŽžŒœŸƒˆ˜†‡‰‹›]+(?:\s+[^\n\r\t\x20-\x7e\u00a1-\u00ff‘’‚“”„–—•…€™ŠšŽžŒœŸƒˆ˜†‡‰‹›]+)*/g, "[in another script: read it on screen]");

const pages = (o: PDFKit.PDFDocumentOptions, draw: (pdf: PDFKit.PDFDocument) => void) => new Promise<Buffer>((resolve, reject) => {
  const pdf = new PDFDocument({ size: "A4", bufferPages: true, ...o }), chunks: Buffer[] = [];
  const text = pdf.text.bind(pdf) as (t: string, ...r: unknown[]) => PDFKit.PDFDocument, height = pdf.heightOfString.bind(pdf);
  pdf.text = ((t: string, ...r: unknown[]) => text(printable(String(t)), ...r)) as typeof pdf.text; pdf.heightOfString = (t, o) => height(printable(String(t)), o);
  pdf.on("data", (c: Buffer) => chunks.push(c)); pdf.on("end", () => resolve(Buffer.concat(chunks))); pdf.on("error", reject);
  draw(pdf); pdf.end();
});

export interface TakeHome { name: string; dose: string; howOften: string; days?: number; instructions?: string }
export interface SummaryPdf {
  hospital: { name: string; address?: string | null; phone?: string | null }; admissionNo: string; admittedAt: Date; dischargedAt: Date; type: string; doctor: string; signedBy: string; ward: string; reason: string;
  patient: { name: string; patientNo: string; gender?: string | null; ageYears?: number | null; phone?: string | null; allergies: string[]; allergyStatus?: string };
  summary: { diagnosis: string; course?: string; treatment?: string; condition?: string; advice?: string; medicines?: string; noMedicines?: boolean; takeHome?: TakeHome[]; warningSigns?: string; followUpOn?: string; followUpWith?: string };
}

/** The paper a patient takes home, and the next doctor reads. The family's part (medicines, what to watch for, when to come back) is set apart from the clinical one. */
export function dischargeSummaryPdf(d: SummaryPdf): Promise<Buffer> {
  const L = 44, W = 507, END = 770;
  return pages({ margins: { top: 44, left: L, right: 44, bottom: 20 }, info: { Title: `Discharge summary ${d.admissionNo}`, Producer: "Swasthya HMS" } }, (pdf) => {
    let y = 44;
    const room = (h: number) => { if (y + h > END) { pdf.addPage(); y = 44; pdf.fillColor(MUTE).font("Helvetica").fontSize(8.5).text(`${d.patient.name}  ·  ${d.patient.patientNo}  ·  ${d.admissionNo}`, L, y); y += 20; } };
    pdf.fillColor(TEAL).font("Helvetica-Bold").fontSize(16).text(d.hospital.name, L, y, { width: 320 });
    pdf.fillColor("#444").font("Helvetica").fontSize(9);
    for (const l of [d.hospital.address, d.hospital.phone && `Phone ${d.hospital.phone}`].filter(Boolean) as string[]) pdf.text(l, { width: 320 });
    const left = pdf.y;
    pdf.fillColor(TEAL).font("Helvetica-Bold").fontSize(14).text(d.type === "DEATH" ? "Death summary" : "Discharge summary", 371, y + 1, { width: 180, align: "right" });
    pdf.fillColor("#444").font("Helvetica").fontSize(9).text(d.admissionNo, 371, y + 20, { width: 180, align: "right" });
    y = Math.max(left, y + 36) + 8;
    pdf.moveTo(L, y).lineTo(L + W, y).lineWidth(1).strokeColor(TEAL).stroke(); y += 10;

    const age = d.patient.ageYears != null ? `${d.patient.ageYears} years` : "", sex = d.patient.gender ? d.patient.gender[0]! + d.patient.gender.slice(1).toLowerCase() : "";
    pdf.fillColor(INK).font("Helvetica-Bold").fontSize(12.5).text(d.patient.name, L, y); y = pdf.y + 1;
    pdf.fillColor("#374151").font("Helvetica").fontSize(9.5).text([d.patient.patientNo, age, sex, d.patient.phone].filter(Boolean).join("   ·   "), L, y); y = pdf.y + 8;
    const facts: [string, string][] = [["Admitted", `${date(d.admittedAt)}, ${time(d.admittedAt)}`], [d.type === "DEATH" ? "Died" : "Discharged", `${date(d.dischargedAt)}, ${time(d.dischargedAt)}`], ["Under", dr(d.doctor) || "-"], ["Ward and bed", d.ward || "-"], ["Outcome", TYPE_LABEL[d.type] ?? d.type]];
    const col = W / 3;
    for (let i = 0; i < facts.length; i += 3) {
      const row = facts.slice(i, i + 3);
      pdf.font("Helvetica-Bold").fontSize(9.5);
      const h = Math.max(...row.map(([, v]) => pdf.heightOfString(v, { width: col - 12 })));
      row.forEach(([k, v], n) => { pdf.fillColor(MUTE).font("Helvetica").fontSize(8).text(k, L + n * col, y); pdf.fillColor(INK).font("Helvetica-Bold").fontSize(9.5).text(v, L + n * col, y + 10, { width: col - 12 }); });
      y += h + 17;
    }
    const allergy = d.patient.allergies.length ? `Allergic to: ${d.patient.allergies.join(", ")}` : d.patient.allergyStatus === "NONE_KNOWN" ? "No known allergies" : "Allergies: not recorded. Ask before giving any medicine.";
    const bad = d.patient.allergies.length > 0 || d.patient.allergyStatus !== "NONE_KNOWN";
    pdf.font("Helvetica-Bold").fontSize(9.5); const ah = pdf.heightOfString(allergy, { width: W - 16 }) + 10;
    pdf.roundedRect(L, y, W, ah, 3).fillAndStroke(bad ? "#fef2f2" : "#f0fdfa", bad ? "#fecaca" : "#ccfbf1"); pdf.fillColor(bad ? RED : TEAL).text(allergy, L + 8, y + 5.5, { width: W - 16 }); y += ah + 12;

    const block = (title: string, body?: string | null) => {
      if (!body?.trim()) return;
      pdf.font("Helvetica").fontSize(10); room(Math.min(60, pdf.heightOfString(body, { width: W })) + 18);
      pdf.fillColor(TEAL).font("Helvetica-Bold").fontSize(10).text(title, L, y); y = pdf.y + 2;
      // Paragraph by paragraph, so that a long course in hospital breaks over the page without running into the foot.
      for (const p of body.split("\n")) { pdf.font("Helvetica").fontSize(10); const h = pdf.heightOfString(p || " ", { width: W, lineGap: 1.5 }); room(Math.min(h, 200)); pdf.fillColor(INK).text(p || " ", L, y, { width: W, lineGap: 1.5 }); y = pdf.y; }
      y += 9;
    };
    const s = d.summary;
    block("Why admitted", d.reason); block(d.type === "DEATH" ? "Diagnosis" : "Final diagnosis", s.diagnosis); block("In hospital", s.course); block("Treatment and operations", s.treatment); block("Condition on leaving", s.condition);
    if (d.type !== "DEATH") {
      const cols = [168, 82, 128, 45, 84], heads = ["Medicine", "Dose", "When", "Days", "Notes"], x = cols.reduce<number[]>((a, w) => [...a, a.at(-1)! + w], [L]);
      if (s.takeHome?.length) {
        room(60); pdf.fillColor(TEAL).font("Helvetica-Bold").fontSize(10).text("Medicines to take at home", L, y); y = pdf.y + 4;
        const head = () => { pdf.rect(L, y, W, 17).fill("#e6f4f3"); heads.forEach((h, i) => pdf.fillColor(TEAL).font("Helvetica-Bold").fontSize(8.5).text(h, x[i]! + 6, y + 4.5, { width: cols[i]! - 8 })); y += 17; };
        head();
        s.takeHome.forEach((m, n) => {
          const cells = [`${n + 1}. ${m.name}`, m.dose, m.howOften, m.days ? String(m.days) : "Until told", m.instructions ?? ""];
          pdf.fontSize(9.5); const h = Math.max(...cells.map((c, i) => pdf.font(i ? "Helvetica" : "Helvetica-Bold").heightOfString(c || " ", { width: cols[i]! - 10 }))) + 9;
          if (y + h > END) { room(h + 20); head(); }
          cells.forEach((c, i) => pdf.fillColor(INK).font(i ? "Helvetica" : "Helvetica-Bold").fontSize(9.5).text(c, x[i]! + 6, y + 5, { width: cols[i]! - 10 }));
          y += h; pdf.moveTo(L, y).lineTo(L + W, y).lineWidth(0.5).strokeColor(LINE).stroke();
        });
        y += 11;
        if (s.medicines) block("More about the medicines", s.medicines);
      } else block("Medicines to take at home", s.medicines || (s.noMedicines ? "None." : ""));
      block("Advice", s.advice); block("Come back at once if", s.warningSigns);
      if (s.followUpOn) block("Follow-up", `Please come on ${date(s.followUpOn)}${s.followUpWith ? `, to see ${s.followUpWith}` : ""}. Bring this paper and your medicines.`);
    }
    room(64); y += 30;
    pdf.moveTo(371, y).lineTo(551, y).lineWidth(0.7).strokeColor("#9ca3af").stroke();
    pdf.fillColor(INK).font("Helvetica-Bold").fontSize(9.5).text(dr(d.signedBy || d.doctor) || "Doctor", 341, y + 4, { width: 210, align: "right" });
    pdf.fillColor(MUTE).font("Helvetica").fontSize(8.5).text("Signature", 341, pdf.y, { width: 210, align: "right" });
    foot(pdf, L, W, 800, "Prepared from the hospital's record.");
  });
}
function foot(pdf: PDFKit.PDFDocument, L: number, W: number, y: number, words: string) {
  const { count } = pdf.bufferedPageRange();
  for (let i = 0; i < count; i++) { pdf.switchToPage(i); pdf.fillColor("#9ca3af").font("Helvetica").fontSize(8).text(words, L, y, { width: W - 80, lineBreak: false }).text(`Page ${i + 1} of ${count}`, L + W - 80, y, { width: 80, align: "right", lineBreak: false }); }
}

type Order = ReturnType<typeof chartOf>[number];
/** The medicine chart on paper: one row per order, one column per day, with the time and the initials of whoever gave each dose. */
export function medicineChartPdf(d: { hospital: string; admissionNo: string; admittedAt: Date; bed: string; doctor: string; patient: { fullName: string; patientNo: string; allergies: string[]; allergyStatus: string }; from: Date; to: Date; orders: Order[] }): Promise<Buffer> {
  const L = 30, W = 782, END = 545, FIRST = 218;
  const days = Array.from({ length: Math.round((d.to.getTime() + 1 - d.from.getTime()) / 86_400_000) }, (_, i) => new Date(d.from.getTime() + i * 86_400_000));
  const cw = (W - FIRST) / Math.max(days.length, 1);
  const initials = (n: string | null) => (n ?? "?").replace(/^Dr\.?\s+/i, "").split(/\s+/).map((x) => x[0]).join("").slice(0, 3).toUpperCase();
  const inDay = (at: Date | null, day: Date) => !!at && at >= day && at.getTime() < day.getTime() + 86_400_000;
  return pages({ layout: "landscape", margins: { top: 30, left: L, right: 30, bottom: 10 }, info: { Title: `Medicine chart ${d.admissionNo}`, Producer: "Swasthya HMS" } }, (pdf) => {
    let y = 30;
    const top = () => {
      y = 30;
      pdf.fillColor(TEAL).font("Helvetica-Bold").fontSize(13).text("Medicine chart", L, y); pdf.fillColor("#444").font("Helvetica").fontSize(9).text(d.hospital, L + 400, y + 2, { width: W - 400, align: "right" });
      pdf.fillColor(INK).font("Helvetica-Bold").fontSize(10.5).text(d.patient.fullName, L, y + 18, { continued: true }).font("Helvetica").fontSize(9).text(`   ${d.patient.patientNo}  ·  ${d.admissionNo}  ·  ${d.bed || "no bed"}  ·  ${dr(d.doctor)}`);
      const a = d.patient.allergies.length ? `Allergic to: ${d.patient.allergies.join(", ")}` : d.patient.allergyStatus === "NONE_KNOWN" ? "No known allergies" : "Allergies not recorded";
      pdf.fillColor(d.patient.allergyStatus === "NONE_KNOWN" ? TEAL : RED).font("Helvetica-Bold").fontSize(9.5).text(a, L, y + 33, { width: W });
      y = pdf.y + 6;
      pdf.rect(L, y, W, 17).fill("#e6f4f3"); pdf.fillColor(TEAL).font("Helvetica-Bold").fontSize(8.5).text("Medicine, dose and order", L + 6, y + 4.5, { width: FIRST - 10 });
      days.forEach((x, i) => pdf.text(x.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" }), L + FIRST + i * cw + 4, y + 4.5, { width: cw - 6 }));
      y += 17;
    };
    top();
    if (!d.orders.length) pdf.fillColor(MUTE).font("Helvetica").fontSize(10).text("No medicines have been ordered.", L, y + 12);
    for (const o of d.orders) {
      const said = [o.when, o.instructions, o.secondCheck ? "Second person checks" : "", `${dr(o.orderedBy ?? "")}, ${date(o.startAt)} ${time(o.startAt)}`, o.stopped ? `STOPPED ${date(o.stopped.at)} ${time(o.stopped.at)}: ${o.stopped.reason}` : ""].filter(Boolean).join("\n");
      const cells = days.map((day) => {
        const marks = o.kind === "PRN" ? o.doses.filter((x) => inDay(x.at, day)).map((x) => ({ at: x.at, x })) : o.slots.filter((s) => inDay(s.dueAt, day)).map((s) => ({ at: s.dueAt, x: s.dose }));
        return marks.sort((a, b) => a.at.getTime() - b.at.getTime()).map(({ at, x }) => !x || x.outcome === "NOT_DONE" ? { t: `${time(at)}  ____`, c: MUTE } : x.outcome === "GIVEN" ? { t: `${time(x.at)}  ${initials(x.by)}${x.second ? `+${initials(x.second)}` : ""}`, c: INK } : { t: `${time(at)}  ${x.outcome === "REFUSED" ? "REFUSED" : "HELD"} ${initials(x.by)}`, c: RED });
      });
      pdf.font("Helvetica-Bold").fontSize(9.5); const nh = pdf.heightOfString(`${o.name}, ${o.dose}, ${o.route}`, { width: FIRST - 12 });
      pdf.font("Helvetica").fontSize(8); const h = Math.max(nh + pdf.heightOfString(said, { width: FIRST - 12 }), Math.max(1, ...cells.map((c) => c.length)) * 11) + 10;
      if (y + h > END) { pdf.addPage(); top(); }
      if (o.stopped) pdf.rect(L, y, W, h).fill("#f8fafc");
      pdf.fillColor(INK).font("Helvetica-Bold").fontSize(9.5).text(`${o.name}, ${o.dose}, ${o.route}`, L + 6, y + 5, { width: FIRST - 12 });
      pdf.fillColor("#374151").font("Helvetica").fontSize(8).text(said, L + 6, y + 5 + nh, { width: FIRST - 12 });
      cells.forEach((c, i) => c.forEach((m, n) => pdf.fillColor(m.c).font("Helvetica").fontSize(cw < 85 ? 7.5 : 8.5).text(m.t, L + FIRST + i * cw + 4, y + 5 + n * 11, { width: cw - 5, lineBreak: false })));
      for (let i = 0; i <= days.length; i++) pdf.moveTo(L + FIRST + i * cw, y).lineTo(L + FIRST + i * cw, y + h).lineWidth(0.5).strokeColor(LINE).stroke();
      y += h; pdf.moveTo(L, y).lineTo(L + W, y).lineWidth(0.5).strokeColor(LINE).stroke();
    }
    const people = new Map(d.orders.flatMap((o) => [...o.doses, ...o.slots.flatMap((s) => (s.dose ? [s.dose] : []))]).flatMap((x) => [x.by, x.second]).filter((n): n is string => !!n).map((n) => [initials(n), n]));
    foot(pdf, L, W, 562, `Blank line: due and not recorded.${people.size ? `   ${[...people].map(([i, n]) => `${i} ${n}`).join(", ")}` : ""}   Printed ${date(new Date())} ${time(new Date())}`);
  });
}
