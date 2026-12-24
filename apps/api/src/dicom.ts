import dicomParser from "dicom-parser";
import type { Patient } from "@hms/db";
import { similarName } from "./patients";

/** What an image says about itself, read from its header and never from its file name. */
export interface DicomHeader {
  transferSyntax: string | null; sopClass: string | null; sopUid: string; studyUid: string; seriesUid: string; modality: string | null;
  seriesNo: number | null; instanceNo: number | null; seriesText: string | null; rows: number | null; columns: number | null; frames: number | null;
  /** Who and what the machine was told it was scanning. */
  who: { patientId: string | null; name: string | null; birthDate: string | null; sex: string | null; accession: string | null; studyDate: string | null };
}

/** Bytes needed from the start of a file: everything before the picture itself, which for real images is a few kilobytes. */
export const HEADER_BYTES = 8 * 1024 * 1024;

const uid = (s: string | null) => (s && /^[0-9.]{1,64}$/.test(s) ? s : null); // PS3.5, 9.1
/** Reads the header. Null when it cannot be read as DICOM or lacks the identifiers every stored image must have (PS3.3, C.12.1). */
export function readDicom(bytes: Buffer): DicomHeader | null {
  let ds: dicomParser.DataSet;
  try { ds = dicomParser.parseDicom(bytes, { untilTag: "x7fe00010" }); } catch { return null; }
  const el = (tag: string) => ds.elements[tag];
  const utf8 = /ISO_IR 192/.test(ds.string("x00080005") ?? "");
  const text = (tag: string): string | null => { const e = el(tag); if (!e || !e.length) return null; const raw = bytes.subarray(e.dataOffset, e.dataOffset + e.length); return raw.toString(utf8 ? "utf8" : "latin1").replace(/[\0\s]+$/, "").trim() || null; };
  const whole = (tag: string) => { const n = Number.parseInt(text(tag) ?? "", 10); return Number.isFinite(n) ? n : null; };
  const [sopUid, studyUid, seriesUid] = [uid(text("x00080018")), uid(text("x0020000d")), uid(text("x0020000e"))];
  if (!sopUid || !studyUid || !seriesUid) return null;
  // PN holds up to three groups (letters, ideographs, phonetic); parts are family^given^middle^prefix^suffix.
  const name = text("x00100010")?.split("=")[0]?.replace(/\^+/g, " ").replace(/\s+/g, " ").trim() || null;
  return {
    transferSyntax: uid(text("x00020010")), sopClass: uid(text("x00080016")), sopUid, studyUid, seriesUid, modality: text("x00080060"),
    seriesNo: whole("x00200011"), instanceNo: whole("x00200013"), seriesText: text("x0008103e")?.slice(0, 120) ?? null, rows: ds.uint16("x00280010") ?? null, columns: ds.uint16("x00280011") ?? null, frames: whole("x00280008"),
    who: { patientId: text("x00100020"), name, birthDate: text("x00100030"), sex: text("x00100040"), accession: text("x00080050"), studyDate: text("x00080020") },
  };
}

export interface Mismatch { what: "accession" | "patientId" | "name" | "birthDate" | "sex" | "modality" | "unidentified"; image: string; order: string }
const id = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const SAME_KIND: Record<string, string> = { CR: "XRAY", DX: "XRAY", DR: "XRAY" };

/** Everything in the image that does not agree with the order. An image that carries nothing to compare is reported too: silence is not agreement. */
export function compareWithOrder(h: DicomHeader, o: { accessionNo: string; modality: string; patient: Pick<Patient, "patientNo" | "fullName" | "dateOfBirth" | "dobEstimated" | "gender">; formerNos?: string[] }): Mismatch[] {
  const out: Mismatch[] = [], w = h.who;
  if (w.accession && id(w.accession) !== id(o.accessionNo)) out.push({ what: "accession", image: w.accession, order: o.accessionNo });
  if (w.patientId && ![o.patient.patientNo, ...(o.formerNos ?? [])].some((n) => id(n) === id(w.patientId!))) out.push({ what: "patientId", image: w.patientId, order: o.patient.patientNo });
  if (w.name && !similarName(w.name, o.patient.fullName)) out.push({ what: "name", image: w.name, order: o.patient.fullName });
  const born = o.patient.dateOfBirth?.toISOString().slice(0, 10);
  if (w.birthDate && born && !o.patient.dobEstimated && /^\d{8}$/.test(w.birthDate) && w.birthDate !== born.replace(/-/g, "")) out.push({ what: "birthDate", image: `${w.birthDate.slice(0, 4)}-${w.birthDate.slice(4, 6)}-${w.birthDate.slice(6)}`, order: born });
  if (w.sex && o.patient.gender && ["M", "F"].includes(w.sex) && ["MALE", "FEMALE"].includes(o.patient.gender) && w.sex !== o.patient.gender[0]) out.push({ what: "sex", image: w.sex === "M" ? "Male" : "Female", order: o.patient.gender === "MALE" ? "Male" : "Female" });
  if (h.modality && !["SR", "PR", "KO", "OT", "SC"].includes(h.modality) && (SAME_KIND[h.modality] ?? h.modality) !== (SAME_KIND[o.modality] ?? o.modality)) out.push({ what: "modality", image: h.modality, order: o.modality });
  if (!w.accession && !w.patientId) out.push({ what: "unidentified", image: w.name ?? "no patient number and no accession number", order: o.accessionNo });
  return out;
}
