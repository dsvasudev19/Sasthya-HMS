/**
 * Turns a received FHIR document into plain lines for the screen. Markup from outside is never passed on: only the text is taken from it. Whatever has no
 * words of its own is described from its fields.
 */
type Res = Record<string, any>;
const list = (v: unknown): any[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const str = (v: unknown): string => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim() : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#160": " " };
/** The words of an XHTML narrative, one line for each block or table row. */
export function plainText(div: unknown): string[] {
  return str(div).slice(0, 200_000).replace(/<(script|style)[\s\S]*?<\/\1\s*>/gi, " ").replace(/<\/(td|th)\s*>/gi, "  ").replace(/<(br|\/p|\/li|\/tr|\/h\d|\/div)\b[^>]*>/gi, "\n").replace(/<[^>]*>/g, " ")
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => ENTITY[e.toLowerCase()] ?? (/^#\d+$/.test(e) && Number(e.slice(1)) < 0x10ffff ? String.fromCodePoint(Number(e.slice(1))) : m)).split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 300);
}
// LOINC's own name for a blood pressure reading is "Blood pressure panel with all children optional", which helps nobody who reads it.
const words = (c: unknown): string => { for (const x of list(c)) { const t = str(x?.text) || list(x?.coding).map((y) => (y?.system === "http://loinc.org" && y?.code === "85354-9" ? "Blood pressure" : str(y?.display) || str(y?.code))).find(Boolean); if (t) return t; } return ""; };
const amount = (q: any) => [str(q?.value), str(q?.unit) || str(q?.code)].filter(Boolean).join(" ");
const value = (r: Res): string => amount(r["valueQuantity"]) || str(r["valueString"]) || words(r["valueCodeableConcept"]) || str(r["valueInteger"]) || str(r["valueBoolean"]) || str(r["valueDateTime"]);
const time = (v: unknown): Date | null => { const d = new Date(str(v)); return str(v) && !Number.isNaN(d.getTime()) ? d : null; };
function describe(r: Res): string {
  switch (r["resourceType"]) {
    case "Observation": { const v = value(r) || list(r["component"]).map((c) => [words(c?.code), value(c ?? {})].filter(Boolean).join(" ")).filter(Boolean).join(", "), range = list(r["referenceRange"]).map((x) => str(x?.text) || [amount(x?.low), amount(x?.high)].filter(Boolean).join(" to ")).find(Boolean), flag = words(r["interpretation"]); return `${words(r["code"])}${v ? `: ${v}` : ""}${range ? ` (reference ${range})` : ""}${flag && !/^normal$/i.test(flag) ? `, ${flag.toLowerCase()}` : ""}`; }
    case "MedicationRequest": case "MedicationStatement": { const how = list(r["dosageInstruction"] ?? r["dosage"]).map((d) => str(d?.text)).filter(Boolean).join("; "); return [words(r["medicationCodeableConcept"]) || "Medicine", how].filter(Boolean).join(": "); }
    case "DiagnosticReport": return [words(r["code"]), str(r["conclusion"])].filter(Boolean).join(": ");
    case "AllergyIntolerance": case "Condition": case "Procedure": case "ServiceRequest": return words(r["code"]);
    case "Immunization": return [words(r["vaccineCode"]), str(r["occurrenceDateTime"])].filter(Boolean).join(", ");
    case "Appointment": return [str(r["description"]), str(r["start"])].filter(Boolean).join(", ");
    case "CarePlan": return [str(r["title"]), str(r["description"])].filter(Boolean).join(": ");
    case "DocumentReference": return list(r["content"]).map((c) => str(c?.attachment?.title)).find(Boolean) || words(r["type"]) || "Attached file";
    default: return "";
  }
}

const TYPE: Record<string, string> = { "371530004": "OPConsultation", "440545006": "Prescription", "721981007": "DiagnosticReport", "373942005": "DischargeSummary", "419891008": "HealthDocumentRecord", "41000179103": "ImmunizationRecord" };
/** Files a browser can show without running anything, known by how they start and not by what they are called. */
const SAFE: [string, (b: Buffer) => boolean][] = [["application/pdf", (b) => b.subarray(0, 5).toString("latin1") === "%PDF-"], ["image/png", (b) => b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"], ["image/jpeg", (b) => b.subarray(0, 3).toString("hex") === "ffd8ff"]];
export interface Attached { title: string; type: string | null; data: string }
export function readable(bundle: unknown) {
  const b = bundle as Res, all = list(b?.["entry"]).filter((e) => e?.resource && typeof e.resource === "object"), byRef = new Map<string, Res>();
  for (const e of all) { if (typeof e.fullUrl === "string") byRef.set(e.fullUrl, e.resource); if (e.resource.id) byRef.set(`${e.resource.resourceType}/${e.resource.id}`, e.resource); }
  const at = (r: any): Res | undefined => byRef.get(str(r?.reference)), first = (t: string): Res | undefined => all.find((e) => e.resource.resourceType === t)?.resource;
  const doc: Res = all[0]?.resource ?? {}, files: Attached[] = [];
  const attach = (a: any, title: string) => { if (typeof a?.data === "string" && a.data) files.push({ title: str(a.title) || title || "Attached file", type: SAFE.find(([, ok]) => ok(Buffer.from(a.data.slice(0, 64), "base64")))?.[0] ?? null, data: a.data }); };
  for (const e of all) { if (e.resource.resourceType === "DocumentReference") for (const c of list(e.resource.content)) attach(c?.attachment, words(e.resource.type)); if (e.resource.resourceType === "DiagnosticReport") for (const f of list(e.resource.presentedForm)) attach(f, words(e.resource.code)); if (e.resource.resourceType === "Binary") attach({ data: e.resource.data }, "Attached file"); }
  const section = (s: any, depth = 0): { title: string; lines: string[] }[] => {
    const entries = list(s?.entry).map(at).filter((r): r is Res => !!r);
    const lines = entries.flatMap((r) => { const own = describe(r), under = r["resourceType"] === "DiagnosticReport" ? list(r["result"]).map((x) => describe(at(x) ?? {})) : []; return [own, ...under]; }).filter(Boolean);
    return [{ title: str(s?.title) || words(s?.code) || "Details", lines: lines.length ? lines.slice(0, 300) : plainText(s?.text?.div) }, ...(depth < 3 ? list(s?.section).flatMap((x) => section(x, depth + 1)) : [])];
  };
  const patient = at(doc["subject"]) ?? first("Patient"), org = at(doc["custodian"]) ?? first("Organization");
  return {
    title: str(doc["title"]) || words(doc["type"]) || null, date: time(doc["date"]), hiType: list(doc["type"]?.coding).map((c) => TYPE[str(c?.code)]).find(Boolean) ?? (/wellness/i.test(words(doc["type"])) ? "WellnessRecord" : null),
    hospital: str(org?.["name"]) || null, authors: list(doc["author"]).map((a) => str(at(a)?.["name"]?.[0]?.text) || str(at(a)?.["name"]) || str(a?.display)).filter(Boolean),
    patient: { name: str(list(patient?.["name"])[0]?.text) || [...list(list(patient?.["name"])[0]?.given), list(patient?.["name"])[0]?.family].map(str).filter(Boolean).join(" ") || null, gender: str(patient?.["gender"]) || null, birthDate: str(patient?.["birthDate"]) || null },
    abhaNumbers: list(patient?.["identifier"]).map((i) => str(i?.value).replace(/[\s-]/g, "")).filter((v) => /^\d{14}$/.test(v)),
    sections: list(doc["section"]).flatMap((s) => section(s)).filter((s) => s.lines.length), files,
  };
}
