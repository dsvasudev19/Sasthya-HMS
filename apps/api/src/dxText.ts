import { SHORT_LIST, SHORT_LIST_VERSION } from "@hms/contracts";
import type { TenantTx } from "@hms/db";
import { activeSets } from "./codes10";

/**
 * The coded side of a diagnosis a doctor writes. The doctor's own words stay where they are written and printed: in the visit note, on admission, in the discharge
 * summary. From them the entries for the problem list, medical records and statistics are kept, so that nobody types a diagnosis twice and the two cannot disagree.
 * One line may hold several, with a semicolon between them. The picker writes the code in brackets at the end, "Essential (primary) hypertension (I10)".
 */
export const partsOf = (text: string | null | undefined) => [...new Set((text ?? "").split(/;\s*|\n/).map((x) => x.trim()).filter((x) => x.length > 1))];
const CODE_AT_END = /^(.*\S)\s*\(([A-Z0-9][A-Z0-9.]{1,17})\)$/i;
/** Words with which a doctor says that it is not certain yet. */
const NOT_SURE = /^\?|\?$|^(r\/o|query|likely|probable|possible|suspected)\b|\b(rule out|suspected|to be ruled out)\b/i;

interface Entry { text: string; system: string | null; version: string | null; code: string | null; certainty: "SUSPECTED" | "CONFIRMED" }
/** A code counts only if somebody can look it up again: on a list this hospital has loaded, or on the short list that stands in for ICD-10-CM until then. */
async function entryOf(tx: TenantTx, part: string, sets: Awaited<ReturnType<typeof activeSets>>): Promise<Entry> {
  const certainty = NOT_SURE.test(part) ? "SUSPECTED" as const : "CONFIRMED" as const, m = CODE_AT_END.exec(part), plain: Entry = { text: part.slice(0, 300), system: null, version: null, code: null, certainty };
  if (!m) return plain;
  const code = m[2]!.toUpperCase();
  for (const s of sets) { const c = await tx.diagnosisCode.findUnique({ where: { tenantId_codeSetId_code: { tenantId: s.tenantId, codeSetId: s.id, code } } }); if (c?.billable) return { ...plain, text: m[1]!.slice(0, 300), system: s.system, version: s.version, code: c.code }; }
  if (!sets.some((s) => s.system === "ICD10CM") && SHORT_LIST.some((c) => c.code === code)) return { ...plain, text: m[1]!.slice(0, 300), system: "ICD10CM", version: SHORT_LIST_VERSION, code };
  return plain;
}

/**
 * Brings the entries in line with what is written now. Only what changed since `before` is touched: what was taken out is ended, with who and when, never deleted,
 * and what medical records coded by hand stays.
 */
export async function recordWritten(tx: TenantTx, o: { tenantId: string; branchId: string; patientId: string; link: { consultationId: string } | { admissionId: string }; stage: "PROVISIONAL" | "FINAL"; before?: string | null; text: string | null | undefined; /** A diagnosis on admission is a first idea, whatever its words. */ certain?: boolean; by: string }) {
  const was = partsOf(o.before), is = partsOf(o.text), gone = was.filter((x) => !is.includes(x)), fresh = is.filter((x) => !was.includes(x));
  if (!gone.length && !fresh.length) return;
  const sets = await activeSets(tx), live = await tx.diagnosis.findMany({ where: { ...o.link, stage: o.stage, endedAt: null } });
  const same = (d: { code: string | null; system: string | null; text: string }, e: Entry) => (e.code ? d.code === e.code && d.system === e.system : !d.code && d.text.toLowerCase() === e.text.toLowerCase());
  const ends: string[] = [];
  for (const part of gone) { const e = await entryOf(tx, part, sets), d = live.find((x) => x.fromNote && !ends.includes(x.id) && (same(x, e) || x.text === e.text)); if (d) ends.push(d.id); }
  if (ends.length) await tx.diagnosis.updateMany({ where: { id: { in: ends } }, data: { endedAt: new Date(), endedBy: o.by } });
  const left = live.filter((d) => !ends.includes(d.id));
  let principal = left.some((d) => d.role === "PRINCIPAL");
  for (const [position, part] of is.entries()) {
    if (!fresh.includes(part)) continue;
    const e = await entryOf(tx, part, sets); if (o.certain === false) e.certainty = "SUSPECTED";
    if (left.some((d) => same(d, e))) continue;
    await tx.diagnosis.create({ data: { tenantId: o.tenantId, branchId: o.branchId, patientId: o.patientId, ...o.link, stage: o.stage, role: principal ? "SECONDARY" : "PRINCIPAL", ...e, position, fromNote: true, recordedBy: o.by } });
    principal = true;
  }
}
