// Compiles the published FHIR definitions into the small file src/abdm/profiles.json, which src/abdm/validate.ts checks documents against.
//   node scripts/fhir-profiles.mjs <ndhm.in package folder> <folder with FHIR R4 profiles-types.json, profiles-resources.json and valuesets.json>
// Inputs: ndhm.in 6.5.0 (NRCeS, https://nrces.in/ndhm/fhir/r4/, registry.npmjs.org/ndhm.in) and the FHIR R4 (4.0.1) definitions, https://hl7.org/fhir/R4/downloads.html
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [, , ig, core] = process.argv;
const NDHM = "https://nrces.in/ndhm/fhir/r4/StructureDefinition/", R4 = "http://hl7.org/fhir/StructureDefinition/";
const PROFILES = ["DocumentBundle", "OPConsultRecord", "PrescriptionRecord", "DiagnosticReportRecord", "DischargeSummaryRecord", "HealthDocumentRecord", "WellnessRecord", "ImmunizationRecord", "Patient", "Practitioner", "PractitionerRole", "Organization", "Encounter", "Condition", "AllergyIntolerance",
  "MedicationRequest", "Observation", "ObservationVitalSigns", "ObservationBodyMeasurement", "DiagnosticReportLab", "DiagnosticReportImaging", "DocumentReference", "Appointment", "CarePlan", "ServiceRequest", "Procedure", "Immunization", "Binary"];
const json = (...p) => JSON.parse(readFileSync(path.join(...p), "utf8"));
const list = (f) => json(core, f).entry.map((e) => e.resource);
const types = new Map(list("profiles-types.json").filter((r) => r.resourceType === "StructureDefinition").map((r) => [r.type, r]).reverse());
const terms = new Map(list("valuesets.json").map((r) => [r.url, r]));

/** Every code of a value set, or null when the set is open-ended or not published with the definitions. */
function codes(url) {
  const vs = terms.get(url?.split("|")[0]);
  if (vs?.resourceType !== "ValueSet" || vs.compose?.exclude) return null;
  const out = [];
  const walk = (cs) => cs.forEach((c) => { out.push(c.code); if (c.concept) walk(c.concept); });
  for (const inc of vs.compose.include) {
    if (inc.filter || inc.valueSet) return null;
    const from = inc.concept ?? terms.get(inc.system)?.concept;
    if (!from) return null;
    walk(from);
  }
  return out.length && out.length <= 120 ? out : null;
}

const need = new Set();
/** [id, min, max, types, extra]: extra holds fixed value, pattern, allowed codes, slicing discriminators, profiles a reference may point to, or the element to reuse. */
function compile(sd) {
  return sd.snapshot.element.filter((e) => !/\.(id|extension|modifierExtension)$|:.*\.(id|extension|modifierExtension)$/.test(e.id)).map((e) => {
    const x = {};
    for (const k of Object.keys(e)) { if (k.startsWith("fixed")) x.fixed = e[k]; else if (k.startsWith("pattern")) x.pattern = e[k]; }
    if (e.binding?.strength === "required") { const c = codes(e.binding.valueSet); if (c) x.codes = c; }
    if (e.slicing) x.slicing = { rules: e.slicing.rules, by: (e.slicing.discriminator ?? []).map((d) => d.path) };
    const targets = (e.type ?? []).flatMap((t) => t.targetProfile ?? []).map((u) => u.replace(NDHM, "n:").replace(R4, "r:"));
    if (targets.length && !targets.includes("r:Resource")) x.targets = targets;
    if (e.contentReference) x.same = e.contentReference.split("#")[1];
    const t = e.id.includes(".") ? (e.type ?? []).map((y) => y.code).filter((c, i, a) => a.indexOf(c) === i) : [];
    t.forEach((c) => need.add(c));
    return [e.id, e.min ?? 0, e.max ?? "*", t, ...(Object.keys(x).length ? [x] : [])];
  });
}

const meta = json(ig, "package.json");
const out = { source: `${meta.name}#${meta.version} (FHIR ${meta["fhir-version-list"]?.[0] ?? "4.0.1"})`, profiles: {}, types: {} };
for (const p of PROFILES) { const sd = json(ig, `StructureDefinition-${p}.json`); out.profiles[p] = { url: sd.url, type: sd.type, elements: compile(sd) }; }
const skip = new Set(["Resource", "Extension", "BackboneElement", "Element", "xhtml"]);
for (let more = true; more; ) {
  more = false;
  for (const t of [...need]) if (!out.types[t] && !skip.has(t) && types.has(t) && types.get(t).kind === "complex-type") { out.types[t] = compile(types.get(t)); more = true; }
}
writeFileSync(new URL("../src/abdm/profiles.json", import.meta.url), JSON.stringify(out));
console.log(out.source, Object.keys(out.profiles).length, "profiles,", Object.keys(out.types).join(" "));
