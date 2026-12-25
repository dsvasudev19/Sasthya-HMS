import { FIELDS, GROUPS } from "@hms/clinical-safety/icu";
import { headOn, type Letterhead } from "../letter";
import { foot, pages } from "../wardPdf";
import type { Cell, Flowsheet } from "./flow";

const TEAL = "#0f5a5b", INK = "#111827", MUTE = "#6b7280", LINE = "#d1d5db", RED = "#b91c1c", HOUR = 3_600_000;
const date = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const time = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const initials = (n: string | null | undefined) => (n ?? "?").replace(/^Dr\.?\s+/i, "").split(/\s+/).map((x) => x[0]).join("").slice(0, 3).toUpperCase();
const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`;
const FLUID: Record<string, string> = { ORAL: "By mouth", IV: "IV fluid", BLOOD: "Blood", TUBE_FEED: "Tube feed", URINE: "Urine", VOMIT: "Vomit", DRAIN: "Drain", STOOL: "Stool", ASPIRATE: "Aspirate", OTHER: "Other" };
/** Short words for a column of an hour. */
const CHOICE: Record<string, string> = { BRISK: "brisk", SLUGGISH: "slow", NONE: "none", NT: "NT" };

/** The fonts of the paper have no small digits below the line. */
const plain = (t: string) => t.replace(/[₀-₉]/g, (c) => String(c.charCodeAt(0) - 0x2080));
/** What was written down later, one line for each time it was measured and written: "at 8:00 am, written down at 9:10 am by Nurse A: Pulse 88, SpO2 96". */
function lateLines(all: { at: Date; writtenAt?: Date | null; by: string; what: string }[], name: (id: string) => string | null) {
  const sets = new Map<string, { at: Date; writtenAt: Date; by: string; what: string[] }>();
  for (const x of all) { if (!x.writtenAt) continue; const k = `${x.at.getTime()}|${time(x.writtenAt)}|${x.by}`, s = sets.get(k); if (s) s.what.push(x.what); else sets.set(k, { at: x.at, writtenAt: x.writtenAt, by: x.by, what: [x.what] }); }
  return [...sets.values()].sort((a, b) => a.at.getTime() - b.at.getTime()).map((x) => `For ${time(x.at)}, written down at ${time(x.writtenAt)} by ${name(x.by) ?? "?"}: ${x.what.join(", ")}`);
}

/** Twenty-four hours of intensive care on paper: a column for each hour, a line for each reading, then infusions, fluids, lines, and every late or corrected entry in words. */
export function icuChartPdf(d: { hospital: Letterhead; admissionNo: string; bed: string; doctor: string; patient: { fullName: string; patientNo: string; allergies: string[]; allergyStatus: string }; f: Flowsheet; names: Map<string, string | null> }): Promise<Buffer> {
  const { f } = d, L = 24, W = 794, FIRST = 98, cw = (W - FIRST) / 24, END = 556, name = (id: string) => d.names.get(id) ?? null;
  const hourOf = (at: Date) => Math.floor((at.getTime() - f.from.getTime()) / HOUR);
  return pages({ layout: "landscape", margins: { top: 24, left: L, right: 24, bottom: 8 }, info: { Title: `Intensive care chart ${d.admissionNo} ${f.day}`, Producer: "Swasthya HMS" } }, (pdf) => {
    let y = 24;
    const heads = () => {
      pdf.rect(L, y, W, 14).fill("#e6f4f3"); pdf.fillColor(TEAL).font("Helvetica-Bold").fontSize(7.5).text("Hour beginning", L + 4, y + 4, { width: FIRST - 6 });
      for (let h = 0; h < 24; h++) pdf.text(new Date(f.from.getTime() + h * HOUR).toLocaleTimeString("en-IN", { hour: "numeric", timeZone: "Asia/Kolkata" }).replace(" ", "\u00a0"), L + FIRST + h * cw, y + 4, { width: cw, align: "center", lineBreak: false });
      y += 14;
    };
    const top = (first: boolean, table = true) => {
      if (first) y = headOn(pdf, d.hospital, { title: "Intensive care chart", strong: d.admissionNo, right: [`${date(f.from)}, from ${time(f.from)} for 24 hours`] }, { x: L, w: W, top: 24 });
      else { y = 24; pdf.fillColor(TEAL).font("Helvetica-Bold").fontSize(10).text("Intensive care chart, continued", L, y); y += 14; }
      pdf.fillColor(INK).font("Helvetica-Bold").fontSize(10).text(d.patient.fullName, L, y, { continued: true }).font("Helvetica").fontSize(8.5).text(`   ${d.patient.patientNo}  ·  ${d.admissionNo}  ·  ${d.bed || "no bed"}  ·  ${d.doctor ? `Dr ${d.doctor.replace(/^Dr\.? /i, "")}` : ""}  ·  ${date(f.from)}`);
      const none = d.patient.allergyStatus === "NONE_KNOWN";
      pdf.fillColor(none ? TEAL : RED).font("Helvetica-Bold").fontSize(8.5).text(d.patient.allergies.length ? `Allergic to: ${d.patient.allergies.join(", ")}` : none ? "No known allergies" : "Allergies not recorded", L, y + 13, { width: W }); y = pdf.y + 4;
      if (table) heads();
    };
    const row = (label: string, cells: ({ t: string; c?: string; bold?: boolean } | null)[], o: { bold?: boolean } = {}) => {
      const lines = Math.max(1, ...cells.map((c) => (c ? c.t.split("\n").length : 0))), h = 4 + lines * 8;
      if (y + h > END) { pdf.addPage(); top(false); }
      pdf.fillColor(INK).font(o.bold ? "Helvetica-Bold" : "Helvetica").fontSize(7.5).text(plain(label), L + 4, y + 3, { width: FIRST - 6, height: 9, ellipsis: true });
      cells.forEach((c, h2) => { if (c?.t) pdf.fillColor(c.c ?? INK).font(c.bold || o.bold ? "Helvetica-Bold" : "Helvetica").fontSize(c.t.length > 6 && !c.t.includes("\n") ? 6 : 7.5).text(c.t, L + FIRST + h2 * cw, y + 3, { width: cw, align: "center", lineGap: 0.2 }); });
      y += h; pdf.moveTo(L, y).lineTo(L + W, y).lineWidth(0.3).strokeColor(LINE).stroke();
    };
    const title = (t: string) => { if (y + 26 > END) { pdf.addPage(); top(false); } pdf.rect(L, y, W, 11).fill("#f3f4f6"); pdf.fillColor(TEAL).font("Helvetica-Bold").fontSize(7.5).text(t, L + 4, y + 2.5, { lineBreak: false }); y += 11; };
    top(true);
    const mark = (c: Cell) => (c.writtenAt || c.corrected ? "*" : "");
    for (const g of GROUPS) {
      const rows = FIELDS.filter((x) => x.group === g.key && f.cells.some((c) => c.field === x.key));
      if (!rows.length) continue;
      title(g.label);
      for (const x of rows) row(`${x.key === "sedation" && f.settings.sedation ? f.settings.sedation.name : x.short}${x.unit ? `, ${x.unit}` : ""}`, Array.from({ length: 24 }, (_, h) => {
        const c = f.cells.filter((k) => k.field === x.key && hourOf(k.at) === h).at(-1);
        return c ? { t: `${c.choice ? CHOICE[c.choice] ?? c.choice : x.decimals ? c.value!.toFixed(x.decimals) : c.value}${mark(c)}`, ...(c.limit ? { c: RED, bold: true } : {}) } : null;
      }));
    }
    if (!f.cells.length) { pdf.fillColor(MUTE).font("Helvetica").fontSize(9).text("No readings were written down in these 24 hours.", L + 4, y + 6); y += 22; }
    if (f.infusions.length) {
      title("Infusions: rate in ml/h, and the dose worked out from it");
      for (const i of f.infusions) row(i.name, Array.from({ length: 24 }, (_, h) => {
        const from = new Date(f.from.getTime() + h * HOUR), now = f.now < new Date(from.getTime()) ? null : i.rates.filter((r) => r.at.getTime() < from.getTime() + HOUR).at(-1);
        if (!now || (now.ended && now.at < from)) return null;
        return { t: `${now.ended ? "end" : now.rateMlH}${now.at >= from && (now.writtenAt || now.corrected) ? "*" : ""}${now.dose !== null && now.dose > 0 ? `\n(${now.dose})` : ""}` };
      }));
    }
    title("Fluids, ml");
    for (const [dir, words] of [["IN", "in"], ["OUT", "out"]] as const) for (const kind of new Set(f.fluids.filter((x) => x.direction === dir).map((x) => x.kind))) row(`${FLUID[kind]}, ${words}`, Array.from({ length: 24 }, (_, h) => { const m = f.fluids.filter((x) => x.direction === dir && x.kind === kind && hourOf(x.at) === h); return m.length ? { t: `${m.reduce((n, x) => n + x.ml, 0)}${m.some((x) => x.writtenAt || x.corrected) ? "*" : ""}` } : null; }));
    if (f.perHour.some((h) => h.pumpMl)) row("Infusions, from the rates", f.perHour.map((h) => (h.pumpMl ? { t: String(h.pumpMl) } : null)));
    const past = f.perHour.map((h, n) => (f.from.getTime() + n * HOUR <= f.now.getTime() ? h : null));
    row("All in", past.map((h) => (h ? { t: String(h.inMl) } : null)), { bold: true }); row("All out", past.map((h) => (h ? { t: String(h.outMl) } : null)), { bold: true });
    row("Balance of the day", past.map((h) => (h ? { t: signed(h.balanceMl) } : null)), { bold: true }); row("Balance since ICU", past.map((h) => (h ? { t: signed(h.stayMl) } : null)));
    const say = (head: string, lines: string[]) => {
      if (!lines.length) return;
      if (y + 30 > END) { pdf.addPage(); top(false, false); }
      y += 6; pdf.fillColor(TEAL).font("Helvetica-Bold").fontSize(8.5).text(head, L, y); y = pdf.y + 2;
      for (const l of lines.map(plain)) { pdf.font("Helvetica").fontSize(7.5); const h = pdf.heightOfString(l, { width: W }); if (y + h > END) { pdf.addPage(); top(false, false); pdf.font("Helvetica").fontSize(7.5); } pdf.fillColor(INK).text(l, L, y, { width: W }); y = pdf.y + 1; }
    };
    say("In 24 hours", [`In ${f.totals.inMl} ml (of which ${f.totals.pumpedMl} ml by infusions, worked out from their rates), out ${f.totals.outMl} ml, balance ${signed(f.totals.balanceMl)} ml. Since the patient came into intensive care: ${signed(f.totals.stayMl)} ml.`]);
    say("How the doses were worked out", f.infusions.filter((i) => i.formula).map((i) => `${i.name}: ${i.amount} ${i.amountUnit} in ${i.volumeMl} ml. ${i.formula}`));
    say("Breathing support, lines and tubes", [...f.vent.map((v) => `${v.label}: day ${v.day}, since ${date(v.startedAt)} ${time(v.startedAt)}${v.endedAt ? `, until ${date(v.endedAt)} ${time(v.endedAt)} (${v.endNote})` : ""}`), ...f.lines.map((l) => `${l.label}, ${l.site}${l.detail ? `, ${l.detail}` : ""}: day ${l.day}, in since ${date(l.insertedAt)}${l.elsewhere ? " (before this hospital)" : ""}${l.removedAt ? `, out ${date(l.removedAt)} ${time(l.removedAt)} (${l.removedWhy})` : ""}`)]);
    const said = (c: Cell) => { const x = FIELDS.find((k) => k.key === c.field)!; return `${x.key === "sedation" && f.settings.sedation ? f.settings.sedation.name : x.short} ${c.choice ? CHOICE[c.choice] ?? c.choice : c.value}`; };
    const wrote = [...f.cells.map((c) => ({ ...c, what: said(c) })), ...f.fluids.map((x) => ({ ...x, what: `${FLUID[x.kind]} ${x.ml} ml` })), ...f.infusions.flatMap((i) => i.rates.map((r) => ({ ...r, what: `${i.name} ${r.rateMlH} ml/h` })))];
    say("* Written late", lateLines(wrote, name));
    say("* Corrected", wrote.flatMap((x) => (x.corrected ? [`${x.what} at ${time(x.at)}: was ${x.corrected.was}, corrected by ${name(x.by) ?? "?"}. ${x.corrected.reason}`] : [])));
    const people = new Map([...f.cells.map((c) => c.by), ...f.fluids.map((x) => x.by), ...f.infusions.flatMap((i) => i.rates.map((r) => r.by))].map((id) => name(id)).filter((n): n is string => !!n).map((n) => [initials(n), n]));
    if (people.size) say("Written by", [[...people].map(([i, n]) => `${i} ${n}`).join(", ")]);
    say("", [f.credit]);
    foot(pdf, L, W, 570, `Red: outside a limit set for the patient. The last value of each hour is shown. Printed ${date(f.now)} ${time(f.now)}`);
  });
}
