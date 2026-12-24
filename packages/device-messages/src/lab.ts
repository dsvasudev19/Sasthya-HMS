import { AstmError, parseAstm, UNCONFIRMED } from "./astm";
import { hl7Time, Hl7Error, readMessage, type Oru } from "./hl7";

/** One value of an analyser, whichever way it was sent. `label` is what the machine read from the tube; the names and numbers of patients are never taken over. */
export interface LabReading { label: string; /** The machine says it was a control, not a patient's sample. */ control: boolean; code: string; name: string; value: string; unit: string; flags: string; status: string; at: Date | null; note: string }
export interface LabMessage { readings: LabReading[]; /** Labels the machine asks about: which tests are wanted? */ questions: string[] }

/** Where an HL7 analyser puts the number it read from the tube. The makers differ, so the hospital says which, from the manual. */
export const LABEL_FIELDS = ["OBR-3", "OBR-2", "SPM-2", "SAC-3"] as const;
export type LabelField = (typeof LABEL_FIELDS)[number];

/** Kinds of OBX-2 that are one readable value. Pictures, curves and files (ED, RP) are left alone. */
const READABLE = new Set(["NM", "SN", "ST", "TX", "FT", "CE", "CWE", "CNE", "IS", ""]);

/**
 * ORU^R01 and OUL^R22 (HL7 v2.5 chapter 7, https://www.hl7.eu/HL7v2x/v25/std25/ch07.html). In ORU a specimen (SPM) stands behind its results and belongs to the
 * order above it; in OUL^R22 the specimen comes first and its orders and results follow. SPM-11 "Q" is a control specimen (HL7 table 0369; IHE PaLM TF-2x, https://ihe.net/uploadedFiles/Documents/PaLM/IHE_PaLM_TF_Vol2x.pdf).
 */
export function labFromHl7(text: string, labelAt: LabelField): LabMessage & { oru: Pick<Oru, "controlId" | "version" | "sep">; event: string } {
  const m = readMessage(text, ["ORU^R01", "OUL^R22"]), oul = m.type === "OUL^R22", C = m.sep.enc[0] ?? "^", S = m.sep.enc[3] ?? "&";
  type Tube = { spm: string; sac: string; control: boolean }; type Order = { placer: string; filler: string; at: Date | null };
  const blankTube = (): Tube => ({ spm: "", sac: "", control: false }), blankOrder = (): Order => ({ placer: "", filler: "", at: null });
  let tube = blankTube(), order = blankOrder(), last: LabReading | null = null;
  const found: { r: LabReading; tube: Tube; order: Order }[] = [];
  for (const s of m.segments) {
    if (s.name === "SPM") { if (oul) { tube = blankTube(); order = blankOrder(); } /* SPM-2 is a pair: the number given before the laboratory, or else the laboratory's own */ tube.spm = s.part(2, 1) || s.part(2, 2); tube.control = s.part(11) === "Q"; last = null; }
    else if (s.name === "SAC") tube.sac = s.part(3);
    else if (s.name === "OBR") { if (!oul) tube = blankTube(); order = { placer: s.part(2), filler: s.part(3), at: hl7Time(s.part(7)) }; last = null; }
    else if (s.name === "NTE" && last) last.note = [last.note, s.part(3)].filter(Boolean).join(". ").slice(0, 200);
    else if (s.name === "OBX") {
      last = null;
      const type = s.at(2).trim(); if (!READABLE.has(type)) continue;
      const raw = s.at(5), bits = raw.split(C).map((x) => m.plain(x).trim());
      // SN is "comparator^number": "<^0.5". Anything after that is a range or a ratio, which is no single value.
      const value = type === "SN" ? (bits.slice(2).some(Boolean) ? bits.join(" ").trim() : `${bits[0] === "=" ? "" : bits[0] ?? ""}${bits[1] ?? ""}`) : ["CE", "CWE", "CNE"].includes(type) ? bits[1] || bits[0] || "" : m.plain(raw).trim();
      last = { label: "", control: false, code: s.part(3), name: s.part(3, 2), value, unit: m.plain(s.at(6).split(C)[0]!.split(S)[0]!).trim(), flags: s.part(8), status: s.at(11).trim(), at: s.at(14) ? hl7Time(s.part(14)) : null, note: "" };
      found.push({ r: last, tube, order });
    }
  }
  const pick = (f: (typeof found)[number]) => (labelAt === "OBR-2" ? f.order.placer : labelAt === "OBR-3" ? f.order.filler : labelAt === "SPM-2" ? f.tube.spm : f.tube.sac);
  return { oru: m, event: oul ? "R22" : "R01", questions: [], readings: found.map((f) => ({ ...f.r, label: pick(f).trim(), control: f.tube.control, at: f.r.at ?? f.order.at })) };
}

/** Results and questions of an ASTM message. O-3 is the number on the tube, O-12 "Q" a control; R-3 names the test as ^^^code. */
export function labFromAstm(text: string): LabMessage {
  const out: LabMessage = { readings: [], questions: [] };
  let label = "", control = false, last: LabReading | null = null, inOrder = false;
  for (const r of parseAstm(text)) {
    if (r.type === "P") { inOrder = false; last = null; }
    else if (r.type === "O") { label = r.part(3); control = r.repeats(12).some((x) => x.toUpperCase() === "Q"); inOrder = true; last = null; }
    else if (r.type === "R") {
      if (!inOrder) throw new AstmError("A result stands before the sample it belongs to");
      last = { label, control, code: r.part(3, 4) || r.part(3, 1), name: r.part(3, 5) && !/^\d*$/.test(r.part(3, 5)) ? r.part(3, 5) : "", value: r.repeats(4)[0]!, unit: r.part(5), flags: r.repeats(7).filter(Boolean).join(", "), status: r.part(9), at: hl7Time(r.part(UNCONFIRMED.completedAt)), note: "" };
      out.readings.push(last);
    } else if (r.type === "C" && last) last.note = [last.note, r.repeats(4)[0]!.replaceAll("^", " ").trim()].filter(Boolean).join(". ").slice(0, 200);
    else if (r.type === "Q") {
      // "^label" or "label": the first part may be the patient's number, which is not used here. Only one named sample at a time is answered, never "ALL".
      const asked = r.part(3, 2) || r.part(3, 1);
      if (asked && asked.toUpperCase() !== "ALL" && r.part(13).toUpperCase() !== "A") out.questions.push(asked);
    }
  }
  return out;
}
export { AstmError, Hl7Error };
