import { readFileSync } from "node:fs";

/**
 * Checks a document against the profiles NRCeS publishes for ABDM (package ndhm.in 6.5.0, compiled by scripts/fhir-profiles.mjs into profiles.json).
 * Covered: known fields only, how many of each, data types, fixed values, required code lists, slices, and what a reference may point to.
 * Not covered: FHIRPath invariants and looking codes up in SNOMED CT, LOINC or ICD-10. The official HL7 validator does those; it was not available
 * where this was written, so SPEC.md says what was run instead.
 */
interface Extra { fixed?: unknown; pattern?: unknown; codes?: string[]; slicing?: { rules: string; by: string[] }; targets?: string[]; same?: string }
type El = [id: string, min: number, max: string, types: string[], extra?: Extra];
type Res = Record<string, unknown> & { resourceType?: unknown };
interface Shape { byId: Map<string, El>; kids: Map<string, El[]>; root: string }

const raw = JSON.parse(readFileSync(new URL("./profiles.json", import.meta.url), "utf8")) as { source: string; profiles: Record<string, { url: string; type: string; elements: El[] }>; types: Record<string, El[]> };
export const PROFILE_SOURCE = raw.source;
const BASE = "https://nrces.in/ndhm/fhir/r4/StructureDefinition/";
export type ProfileName = "DocumentBundle" | "OPConsultRecord" | "PrescriptionRecord" | "DiagnosticReportRecord" | "DischargeSummaryRecord" | "HealthDocumentRecord" | "WellnessRecord" | "Patient" | "Practitioner" | "Organization" | "Encounter" | "Condition" | "AllergyIntolerance" | "MedicationRequest" | "Observation" | "ObservationVitalSigns" | "ObservationBodyMeasurement" | "DiagnosticReportLab" | "DocumentReference" | "Appointment" | "CarePlan" | "ServiceRequest" | "Procedure";
export const profileUrl = (p: ProfileName) => `${BASE}${p}`;

const shape = (els: El[]): Shape => {
  const s: Shape = { byId: new Map(els.map((e) => [e[0], e])), kids: new Map(), root: els[0]![0] };
  for (const e of els) { const at = e[0].lastIndexOf("."); if (at > 0) { const p = e[0].slice(0, at); s.kids.set(p, [...(s.kids.get(p) ?? []), e]); } }
  return s;
};
const lazy = <K, V>(make: (k: K) => V) => { const m = new Map<K, V>(); return (k: K) => { if (!m.has(k)) m.set(k, make(k)); return m.get(k)!; }; };
const profileShape = lazy((n: string) => (raw.profiles[n] ? shape(raw.profiles[n]!.elements) : null));
const typeShape = lazy((n: string) => (raw.types[n] ? shape(raw.types[n]!) : null));

const DATE = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/, TIME = "([01]\\d|2[0-3]):[0-5]\\d:([0-5]\\d|60)(\\.\\d+)?", ZONE = "(Z|[+-]((0\\d|1[0-3]):[0-5]\\d|14:00))";
const INSTANT = new RegExp(`^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])T${TIME}${ZONE}$`);
const str = (re: RegExp) => (v: unknown) => typeof v === "string" && re.test(v);
const num = (ok: (n: number) => boolean) => (v: unknown) => typeof v === "number" && Number.isFinite(v) && ok(v);
/** https://hl7.org/fhir/R4/datatypes.html#primitive */
const PRIMITIVE: Record<string, (v: unknown) => boolean> = {
  boolean: (v) => typeof v === "boolean", integer: num(Number.isInteger), decimal: num(() => true), positiveInt: num((n) => Number.isInteger(n) && n > 0), unsignedInt: num((n) => Number.isInteger(n) && n >= 0),
  string: str(/\S/), markdown: str(/\S/), code: str(/^[^\s]+(\s[^\s]+)*$/), id: str(/^[A-Za-z0-9\-.]{1,64}$/), uri: str(/^\S+$/), url: str(/^\S+$/), canonical: str(/^\S+$/), oid: str(/^urn:oid:[0-2](\.(0|[1-9]\d*))+$/), uuid: str(/^urn:uuid:[0-9a-f-]{36}$/),
  date: str(DATE), dateTime: (v) => typeof v === "string" && (DATE.test(v) || INSTANT.test(v)), instant: str(INSTANT), time: str(new RegExp(`^${TIME}$`)), base64Binary: str(/^[A-Za-z0-9+/\s]*={0,2}$/), xhtml: str(/^<div[\s>][\s\S]*<\/div>$/),
};
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
/** Every value at a dotted path, going through lists. */
const valuesAt = (v: unknown, path: string[]): unknown[] => (Array.isArray(v) ? v.flatMap((x) => valuesAt(x, path)) : path.length === 0 ? [v] : isObject(v) && v[path[0]!] !== undefined ? valuesAt(v[path[0]!], path.slice(1)) : []);

interface Ctx { issues: string[]; resolve: (ref: string) => Res | undefined; needRefs: boolean }
const LIMIT = 60;
const note = (c: Ctx, at: string, what: string) => { if (c.issues.length < LIMIT) c.issues.push(`${at}: ${what}`); };

function checkReference(c: Ctx, v: Record<string, unknown>, at: string, targets?: string[]) {
  const url = v["reference"];
  if (typeof url !== "string" || url.startsWith("#")) return;
  const to = c.resolve(url);
  if (!to) { if (c.needRefs) note(c, at, "points to something that is not in the document"); return; }
  if (!targets) return;
  const claimed = ((to["meta"] as { profile?: string[] } | undefined)?.profile ?? []).filter((p) => p.startsWith(BASE)).map((p) => p.slice(BASE.length));
  const ok = targets.some((t) => { const [kind, name] = t.split(":") as [string, string]; return kind === "r" ? name === to.resourceType : claimed.length ? claimed.includes(name) : (raw.profiles[name]?.type ?? name) === to.resourceType; });
  if (!ok) note(c, at, `may not point to ${claimed[0] ?? String(to.resourceType)}`);
}

function checkValue(c: Ctx, s: Shape, el: El, id: string, type: string, v: unknown, at: string) {
  const x = el[4];
  if (x?.fixed !== undefined && !same(v, x.fixed)) return note(c, at, `must be ${JSON.stringify(x.fixed)}`);
  if (x?.codes) {
    const got = typeof v === "string" ? [v] : isObject(v) ? (Array.isArray(v["coding"]) ? valuesAt(v["coding"], ["code"]) : typeof v["code"] === "string" ? [v["code"]] : []) : [];
    if (got.length && !got.some((g) => x.codes!.includes(String(g)))) note(c, at, `${String(got[0])} is not an allowed code`);
  }
  const from = x?.same ?? id;
  if (s.kids.has(from)) { if (!isObject(v)) return note(c, at, "must be an object"); checkObject(c, s, from, v, at); }
  else if (PRIMITIVE[type]) { if (!PRIMITIVE[type]!(v)) return note(c, at, `is not a valid ${type}`); }
  else if (type === "Resource") { if (isObject(v)) checkResource(c, v, at); }
  else { const t = typeShape(type); if (!isObject(v)) return note(c, at, "must be an object"); if (t) checkObject(c, t, t.root, v, at); }
  if (type === "Reference" && isObject(v)) checkReference(c, v, at, x?.targets);
}

function checkObject(c: Ctx, s: Shape, parent: string, v: Record<string, unknown>, at: string) {
  const known = new Set(["resourceType", "id", "extension", "modifierExtension", "fhir_comments"]);
  const kids = s.kids.get(parent) ?? [];
  for (const el of kids) {
    const name = el[0].slice(parent.length + 1);
    if (name.includes(":")) continue; // a slice: handled with the element it belongs to
    const choice = name.endsWith("[x]");
    const keys = choice ? el[3].map((t) => [`${name.slice(0, -3)}${cap(t)}`, t] as const) : [[name, el[3][0] ?? "BackboneElement"] as const];
    for (const [k] of keys) { known.add(k); known.add(`_${k}`); }
    const present = keys.filter(([k]) => v[k] !== undefined);
    if (present.length > 1) note(c, `${at}.${name}`, "is given twice");
    const [hit] = present;
    const values = hit ? (Array.isArray(v[hit[0]]) ? (v[hit[0]] as unknown[]) : [v[hit[0]]]) : [];
    if (hit && !choice && el[2] !== "1" && el[2] !== "0" && !Array.isArray(v[hit[0]]) && baseIsList(s, el)) note(c, `${at}.${name}`, "must be a list");
    if (hit && el[2] === "1" && Array.isArray(v[hit[0]]) && values.length > 1) note(c, `${at}.${name}`, "must be one value");
    if (values.length < el[1]) note(c, `${at}.${name}`, values.length ? `needs at least ${el[1]}` : "is missing");
    if (el[2] !== "*" && values.length > Number(el[2])) note(c, `${at}.${name}`, `may appear at most ${el[2]} time(s)`);
    if (!hit) continue;
    const slicing = el[4]?.slicing;
    const slices = slicing ? kids.filter((k) => k[0].startsWith(`${el[0]}:`)) : [];
    const count = new Map<string, number>();
    let unmatched = false;
    values.forEach((item, i) => {
      const where = `${at}.${hit[0]}${values.length > 1 || Array.isArray(v[hit[0]]) ? `[${i}]` : ""}`;
      if (!slices.length) return checkValue(c, s, el, el[0], hit[1], item, where);
      const slice = slices.find((sl) => slicing!.by.every((p) => { const want = s.byId.get(`${sl[0]}.${p}`)?.[4]?.fixed; return want !== undefined && valuesAt(item, p.split(".")).some((g) => same(g, want)); }));
      if (slice) {
        if (unmatched && slicing!.rules === "openAtEnd") note(c, where, "must come before the added parts");
        count.set(slice[0], (count.get(slice[0]) ?? 0) + 1);
        return checkValue(c, s, slice, slice[0], hit[1], item, where);
      }
      unmatched = true;
      if (slicing!.rules === "closed") note(c, where, "is not one of the kinds allowed here");
      checkValue(c, s, el, el[0], hit[1], item, where);
    });
    for (const sl of slices) {
      const n = count.get(sl[0]) ?? 0;
      if (n < sl[1]) note(c, `${at}.${name}`, `${sl[0].split(":").at(-1)} is missing`);
      if (sl[2] !== "*" && n > Number(sl[2])) note(c, `${at}.${name}`, `${sl[0].split(":").at(-1)} may appear at most ${sl[2]} time(s)`);
    }
  }
  for (const k of Object.keys(v)) if (!known.has(k)) note(c, `${at}.${k}`, "is not a field of this record");
}
/** A profile may narrow a list to one value; it is still written as a list. Only elements that stay lists are held to it. */
const baseIsList = (_s: Shape, el: El) => el[2] === "*" || Number(el[2]) > 1;

function checkResource(c: Ctx, r: Res, at: string) {
  const claimed = ((r["meta"] as { profile?: unknown } | undefined)?.profile as unknown[] | undefined) ?? [];
  const names = claimed.filter((p): p is string => typeof p === "string" && p.startsWith(BASE)).map((p) => p.slice(BASE.length).split("|")[0]!).filter((n) => raw.profiles[n]);
  // Without a claim, the general profile of that kind is used, so a received record is still checked.
  const against = names.length ? names : typeof r.resourceType === "string" && raw.profiles[r.resourceType] ? [r.resourceType] : [];
  for (const n of against) {
    if (raw.profiles[n]!.type !== r.resourceType) { note(c, at, `is a ${String(r.resourceType)}, not a ${n}`); continue; }
    const s = profileShape(n)!;
    checkObject(c, s, s.root, r, at);
  }
}

export interface Checked { issues: string[]; composition: Res | null }
/** Checks a whole document. An empty list of issues is what lets a document claim the profiles. */
export function checkDocument(bundle: unknown): Checked {
  if (!isObject(bundle) || bundle["resourceType"] !== "Bundle") return { issues: ["This is not a FHIR bundle"], composition: null };
  const entries = Array.isArray(bundle["entry"]) ? (bundle["entry"] as { fullUrl?: string; resource?: Res }[]) : [];
  const byUrl = new Map<string, Res>();
  const c: Ctx = { issues: [], needRefs: true, resolve: (u) => byUrl.get(u) };
  for (const e of entries) if (isObject(e) && isObject(e.resource)) {
    if (typeof e.fullUrl === "string") { if (byUrl.has(e.fullUrl)) note(c, "Bundle.entry", `${e.fullUrl} appears twice`); byUrl.set(e.fullUrl, e.resource); }
    // Documents in use also refer to their parts as Type/id.
    if (typeof e.resource["id"] === "string") byUrl.set(`${String(e.resource.resourceType)}/${e.resource["id"]}`, e.resource);
  }
  const s = profileShape("DocumentBundle")!;
  // The entries themselves are checked below, each against its own profile.
  checkObject(c, s, s.root, { ...bundle, entry: entries.map((e) => (isObject(e) ? { ...e, resource: undefined } : e)).map((e) => JSON.parse(JSON.stringify(e))) }, "Bundle");
  const first = isObject(entries[0]) ? entries[0].resource : undefined;
  const composition = isObject(first) && first.resourceType === "Composition" ? first : null;
  if (!composition) note(c, "Bundle.entry[0]", "must be the Composition");
  entries.forEach((e, i) => { if (!isObject(e) || !isObject(e.resource)) return note(c, `Bundle.entry[${i}]`, "has no resource"); checkResource(c, e.resource, `${String(e.resource.resourceType)}[${i}]`); });
  return { issues: c.issues, composition };
}
