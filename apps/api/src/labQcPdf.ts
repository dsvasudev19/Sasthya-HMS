import { GREEN, L, Letter, MUTE, W, type Letterhead } from "./letter";
import type { spread } from "./labQc";

export interface QcSheet { test: string; unit: string | null; machine: string; control: string; lot: string; mean: number; sd: number; values: number[]; warnings: number; failed: number; points: { at: Date; value: number; outcome: string }[] }
type Found = ReturnType<typeof spread>;
const at = (d: Date) => d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const n = (v: number | null, d = 3) => (v === null ? "-" : String(Number(v.toFixed(d))));
const cell = (label: string, w: number, right = false) => ({ label, w, right });

/** A month of controls: how each stood against its target, a small Levey-Jennings chart of it, and what was done about each that failed. */
export function qcReportPdf(o: { head: Letterhead; month: string; sheets: (QcSheet & { found: Found })[]; failed: { at: Date; what: string; control: string; value: string; rules: string[]; action: string | null; by: string | null }[]; withdrawn: { at: Date; what: string; control: string; value: string; reason: string; by: string | null }[]; notes: { at: Date; machine: string | null; text: string; by: string | null }[] }): Promise<Buffer> {
  const title = new Date(`${o.month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }), d = new Letter(o.head, "Laboratory quality control", null, [title]);
  if (!o.sheets.length) d.para("No control was measured in this month.");
  else {
    d.table([cell("Test and analyser", 130), cell("Control, lot", 110), cell("Target mean, SD", 80), cell("Values", 40, true), cell("Mean", 45, true), cell("SD", 45, true), cell("CV %", 40, true), cell("Warnings", 45, true), cell("Failed", 40, true)],
      o.sheets.map((s) => [`${s.test}${s.unit ? ` (${s.unit})` : ""}, ${s.machine}`, `${s.control}, lot ${s.lot}`, `${n(s.mean, 4)}, ${n(s.sd, 4)}`, String(s.found.n), n(s.found.mean), n(s.found.sd), n(s.found.cv, 1), String(s.warnings), String(s.failed)]));
    d.para("Rules 1-3s, 2-2s, R-4s, 4-1s and 10x reject, 1-2s warns: Westgard and others, Clin Chem 1981;27:493-501. Mean, SD and CV are of the month's own values.", { muted: true, size: 8 }).gap(4);
    d.heading("Charts");
    for (const s of o.sheets.filter((x) => x.points.length)) {
      d.room(86); const { pdf } = d.p, top = d.y + 13, h = 60, x0 = L + 30, w = W - 34, first = new Date(`${o.month}-01T00:00:00+05:30`).getTime(), span = 31 * 86_400_000, y = (z: number) => top + h / 2 - (Math.max(-4, Math.min(4, z)) / 4) * (h / 2);
      d.p.text(`${s.test}, ${s.machine}: ${s.control}, lot ${s.lot}`, L, d.y, { size: 8, bold: true });
      for (const z of [-3, -2, -1, 0, 1, 2, 3]) { pdf.moveTo(x0, y(z)).lineTo(x0 + w, y(z)).lineWidth(z === 0 ? 0.8 : 0.4).strokeColor(Math.abs(z) === 3 ? "#b91c1c" : Math.abs(z) === 2 ? "#d97706" : "#cbd5e1").stroke(); if (z % 2 !== 0 || z === 0) d.p.text(z === 0 ? "mean" : `${z > 0 ? "+" : "-"}${Math.abs(z)} SD`, L, y(z) - 4, { size: 6.5, width: 28, color: MUTE }); }
      const at2 = s.points.map((p) => ({ x: x0 + ((p.at.getTime() - first) / span) * w, y: y((p.value - s.mean) / s.sd), p }));
      if (at2.length > 1) { pdf.moveTo(at2[0]!.x, at2[0]!.y); for (const q of at2.slice(1)) pdf.lineTo(q.x, q.y); pdf.lineWidth(0.6).strokeColor(GREEN).stroke(); }
      // A failed value is a square, so that it shows in black and white too.
      for (const q of at2) if (q.p.outcome === "REJECTED") pdf.rect(q.x - 2.2, q.y - 2.2, 4.4, 4.4).fill("#b91c1c"); else pdf.circle(q.x, q.y, 1.7).fill(q.p.outcome === "WARNING" ? "#d97706" : GREEN);
      d.y = top + h + 12;
    }
    d.para("Days 1 to 31 from left to right. Squares are failed controls. Values beyond 4 SD are drawn at the edge.", { muted: true, size: 8 }).gap(4);
  }
  d.heading("Failed controls and what was done");
  if (o.failed.length) d.table([cell("Measured", 75), cell("Test and analyser", 110), cell("Control", 80), cell("Value", 60, true), cell("Rules", 55), cell("What was done", 160)], o.failed.map((f) => [at(f.at), f.what, f.control, f.value, f.rules.join(", "), f.action ? `${f.action} (${f.by ?? "unknown"})` : "NOTHING WRITTEN DOWN YET"]));
  else d.para("None.");
  if (o.withdrawn.length) { d.heading("Values taken out"); d.table([cell("Measured", 75), cell("Test and analyser", 120), cell("Control", 90), cell("Value", 65, true), cell("Why, and by whom", 170)], o.withdrawn.map((f) => [at(f.at), f.what, f.control, f.value, `${f.reason} (${f.by ?? "unknown"})`])); }
  if (o.notes.length) { d.heading("Notes on the analysers"); d.table([cell("Written", 75), cell("Analyser", 100), cell("Note", 270), cell("By", 90)], o.notes.map((x) => [at(x.at), x.machine ?? "Laboratory", x.text, x.by ?? ""])); }
  d.sign(["Reviewed by, name and date"]);
  return d.finish(`Laboratory quality control, ${title}`);
}
