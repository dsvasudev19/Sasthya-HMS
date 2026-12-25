import { SHORT_LIST, SHORT_LIST_VERSION, type CodeRef, type CodeSystem } from "@hms/contracts";
import type { TenantTx } from "@hms/db";
import { httpError } from "./util";

/** One spelling for searching: "anaemia" finds "anemia", "oesophagus" finds "esophagus", "tumour" finds "tumor". Applied to the list and to what is typed. */
export const plain = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ae|oe/g, "e").replace(/our\b/g, "or").replace(/[^\p{L}\p{N}.]+/gu, " ").replace(/\s+/g, " ").trim();
/** Everyday words people type for a diagnosis, and a word the official title holds. They help to find a code; the title is always the official one. */
const EVERYDAY: Record<string, string> = { sugar: "diabetes", bp: "hypertension", "high bp": "hypertension", "loose motion": "gastroenteritis", "loose motions": "gastroenteritis", diarrhoea: "gastroenteritis", piles: "hemorrhoid", "heart attack": "myocardial infarction", stroke: "cerebral infarction", "kidney stone": "calculus of kidney", fits: "epilepsy", "sore throat": "pharyngitis", cold: "nasopharyngitis", uti: "urinary tract infection", copd: "chronic obstructive pulmonary", gerd: "gastro-esophageal reflux", acidity: "gastro-esophageal reflux", tb: "tuberculosis", ringworm: "dermatophytosis", tinea: "dermatophytosis", eczema: "dermatitis", hives: "urticaria", "neck pain": "cervicalgia", "back pain": "low back pain", weakness: "fatigue", vertigo: "dizziness", giddiness: "dizziness", "fatty liver": "fatty change of liver", pimples: "acne", cholesterol: "hyperlipidemia", thyroid: "hypothyroidism", ckd: "chronic kidney disease", "joint pain": "pain in unspecified joint", "red eye": "conjunctivitis", "muscle pain": "myalgia" };

export interface Hit extends CodeRef { system: CodeSystem; billable: boolean }
const isCode = (q: string) => /^[a-z]\d[0-9a-z]?(\.?[0-9a-z]{0,4})?$/i.test(q) || /^\d{6,18}$/.test(q);

export const activeSets = (tx: TenantTx) => tx.codeSet.findMany({ where: { active: true }, orderBy: { system: "asc" } });
/** The short list stands in for ICD-10-CM until the hospital loads the whole of it. */
const shortList = (): Hit[] => SHORT_LIST.map((c) => ({ system: "ICD10CM", version: SHORT_LIST_VERSION, code: c.code, title: c.title, billable: true }));

/** Every word must be found, in any order; a code can be typed with or without its dot. Exact and shorter matches come first. */
export async function searchCodes(tx: TenantTx, raw: string, system?: CodeSystem, take = 30): Promise<Hit[]> {
  const typed = plain(raw);
  if (typed.length < 2) return [];
  const words = [...new Set([typed, plain(EVERYDAY[raw.trim().toLowerCase()] ?? "")])].filter(Boolean).map((q) => q.split(" "));
  const bare = raw.trim().replace(/[.\s]/g, "").toUpperCase(), byCode = isCode(raw.trim());
  const rows = await tx.$queryRaw<Hit[]>`
    SELECT s.system, s.version, c.code, c.title, c.billable FROM hms.diagnosis_codes c JOIN hms.code_sets s ON s.tenant_id = c.tenant_id AND s.id = c.code_set_id
     WHERE s.active AND (${system ?? null}::text IS NULL OR s.system = ${system ?? null})
       AND ((${byCode} AND replace(c.code, '.', '') LIKE ${`${bare}%`}) OR c.search LIKE ALL (${words[0]!.map((w) => `%${w}%`)}::text[]) OR c.search LIKE ALL (${(words[1] ?? words[0]!).map((w) => `%${w}%`)}::text[]))
     ORDER BY (replace(c.code, '.', '') = ${bare}) DESC, c.billable DESC, (replace(c.code, '.', '') LIKE ${`${bare}%`}) DESC, length(c.title), c.code LIMIT ${take}`;
  if ((!system || system === "ICD10CM") && !(await tx.codeSet.count({ where: { active: true, system: "ICD10CM" } }))) {
    const hit = shortList().filter((c) => (byCode && c.code.replace(".", "").startsWith(bare)) || words.some((ws) => { const t = plain(`${c.code} ${c.title}`); return ws.every((w) => t.includes(w)); }));
    return [...hit.sort((a, b) => Number(b.code.replace(".", "") === bare) - Number(a.code.replace(".", "") === bare) || a.title.length - b.title.length), ...rows].slice(0, take);
  }
  return rows;
}

/** Refuses a code that cannot be recorded: one nobody can look up again is worse than none. Each code gets the version it was looked up in, whatever the screen sent. */
export async function checkCodes(tx: TenantTx, refs: { system?: string; version?: string; code?: string }[]): Promise<void> {
  const used = refs.filter((r): r is { system: string; version: string; code: string } => !!r.code);
  if (!used.length) return;
  const sets = await activeSets(tx);
  for (const r of used) {
    const set = sets.find((s) => s.system === r.system);
    if (!set) {
      if (r.system === "ICD10CM" && SHORT_LIST.some((c) => c.code === r.code)) { r.version = SHORT_LIST_VERSION; continue; }
      throw httpError(409, r.system === "ICD10CM" ? `${r.code} is not on the short list. Load the full list first, or write the diagnosis in words.` : "That code list has not been loaded here", { code: "UNKNOWN_CODE" });
    }
    const c = await tx.diagnosisCode.findUnique({ where: { tenantId_codeSetId_code: { tenantId: set.tenantId, codeSetId: set.id, code: r.code } } });
    if (!c) throw httpError(409, `${r.code} is not in ${set.version}`, { code: "UNKNOWN_CODE" });
    if (!c.billable) throw httpError(409, `${r.code} (${c.title}) is a heading. Choose one of the codes under it.`, { code: "CODE_TOO_GENERAL" });
    r.version = set.version;
  }
}

export interface CodeRow { code: string; title: string; billable: boolean; synonyms: string }
const dotted = (c: string) => (c.length > 3 ? `${c.slice(0, 3)}.${c.slice(3)}` : c);

/** Splits one line of a CSV file, with quotes as in RFC 4180. */
function fields(line: string): string[] {
  const out: string[] = []; let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) { const ch = line[i]!; if (quoted) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false; } else cur += ch; } else if (ch === '"' && !cur) quoted = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch; }
  out.push(cur);
  return out.map((f) => f.trim());
}

/**
 * Reads a code list. Three layouts are known:
 *  - the ICD-10-CM order file (icd10cm_order_YYYY.txt): order number in 1-5, code without its dot in 7-13, 0 for a heading or 1 for a code in 15, short title in 17-76, full title from 78
 *    (https://ftp.cdc.gov/pub/Health_Statistics/NCHS/publications/ICD10CM/2021/icd10OrderFiles-p-2021.pdf);
 *  - the ICD-10-CM codes file (icd10cm_codes_YYYY.txt): code in 1-7, full title from 9 (https://ftp.cdc.gov/Pub/Health_Statistics/NCHS/Publications/ICD10CM/2021/icd10cmCodesFile-p%202021.pdf);
 *  - a CSV file with a first line naming the columns: code, title and, if wanted, synonyms and heading (yes for a code too general to record).
 * A line that does not fit is an error with its number. Nothing is loaded in part.
 */
export function readCodeFile(text: string): { layout: "CMS_ORDER" | "CMS_CODES" | "CSV"; rows: CodeRow[] } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) throw httpError(400, "That file is empty");
  const bad = (n: number) => httpError(400, `Line ${n + 1} is not in the layout of the lines before it. Nothing was loaded.`);
  const order = /^\d{5} [A-Z0-9]{3,7} *[01] /, codes = /^[A-Z][0-9][0-9A-Z]{1,5} {1,5}\S/;
  let layout: "CMS_ORDER" | "CMS_CODES" | "CSV", rows: CodeRow[];
  if (order.test(lines[0]!)) {
    layout = "CMS_ORDER";
    rows = lines.map((l, n) => { const code = l.slice(6, 13).trim(), flag = l[14], title = (l.slice(77).trim() || l.slice(16, 76).trim()); if (!/^\d{5} $/.test(l.slice(0, 6)) || !/^[A-Z0-9]{3,7}$/.test(code) || (flag !== "0" && flag !== "1") || !title) throw bad(n); return { code: dotted(code), title, billable: flag === "1", synonyms: "" }; });
  } else if (codes.test(lines[0]!) && !lines[0]!.slice(0, 9).includes(",")) {
    layout = "CMS_CODES";
    rows = lines.map((l, n) => { const code = l.slice(0, 7).trim(), title = l.slice(8).trim(); if (!/^[A-Z0-9]{3,7}$/.test(code) || !title) throw bad(n); return { code: dotted(code), title, billable: true, synonyms: "" }; });
  } else {
    layout = "CSV";
    const head = fields(lines[0]!).map((h) => h.toLowerCase()), at = (h: string) => head.indexOf(h);
    if (at("code") < 0 || at("title") < 0) throw httpError(400, "This is neither an ICD-10-CM file nor a CSV file whose first line names the columns code and title");
    rows = lines.slice(1).map((l, i) => { const f = fields(l), code = (f[at("code")] ?? "").toUpperCase(), title = f[at("title")] ?? ""; if (!/^[A-Z0-9][A-Z0-9./&-]{0,19}$/.test(code) || title.length < 2 || f.length !== head.length) throw bad(i + 1); return { code, title, billable: !/^(yes|y|true|1)$/i.test(f[at("heading")] ?? ""), synonyms: f[at("synonyms")] ?? "" }; });
  }
  if (!rows.length) throw httpError(400, "The file holds no codes");
  const seen = new Set<string>();
  for (const r of rows) { if (seen.has(r.code)) throw httpError(400, `${r.code} is in the file twice. Nothing was loaded.`); seen.add(r.code); }
  return { layout, rows };
}

/** Puts a list in force and retires the one before it. Diagnoses already recorded keep the version they were coded with. */
export async function loadCodeSet(tx: TenantTx, o: { tenantId: string; by: string; system: CodeSystem; version: string; source: string; fileName: string; sha256: string; rows: CodeRow[] }) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`codes:${o.tenantId}:${o.system}`}, 0))`;
  await tx.codeSet.updateMany({ where: { system: o.system, active: true }, data: { active: false, retiredAt: new Date() } });
  const set = await tx.codeSet.create({ data: { tenantId: o.tenantId, system: o.system, version: o.version, source: o.source, fileName: o.fileName, sha256: o.sha256, codeCount: o.rows.length, importedBy: o.by } });
  for (let i = 0; i < o.rows.length; i += 10_000) {
    const part = o.rows.slice(i, i + 10_000);
    await tx.$executeRaw`INSERT INTO hms.diagnosis_codes (id, tenant_id, code_set_id, code, title, billable, search)
      SELECT gen_random_uuid(), ${o.tenantId}::uuid, ${set.id}::uuid, c, t, b, s FROM unnest(${part.map((r) => r.code)}::text[], ${part.map((r) => r.title)}::text[], ${part.map((r) => r.billable)}::boolean[], ${part.map((r) => plain(`${r.code} ${r.title} ${r.synonyms}`))}::text[]) AS x(c, t, b, s)`;
  }
  await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: o.by, action: "codes.import", entity: "code_set", entityId: set.id, meta: { system: o.system, version: o.version, codes: o.rows.length, fileName: o.fileName } } });
  return set;
}
