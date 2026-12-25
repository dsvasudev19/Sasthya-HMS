import type { ExtraValue, VisitFieldKind } from "@hms/contracts";
import type { TenantTx } from "@hms/db";
import { httpError } from "./util";

/** The hospital's own fields as they stand in a note. */
export const extraOf = (stored: unknown): ExtraValue[] => (Array.isArray(stored) ? (stored as ExtraValue[]) : []);

const realDay = (s: string) => /^\d{4}-\d\d-\d\d$/.test(s) && !isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/**
 * New answers laid over the ones a note has. Each is checked against the field as the hospital defines it now and keeps that name and unit; an answer
 * nobody touched stays as it was written, also when the field was renamed or switched off since.
 */
export async function mergeExtra(tx: TenantTx, stored: unknown, sent: Record<string, string | number | null>): Promise<ExtraValue[]> {
  const had = new Map(extraOf(stored).map((e) => [e.id, e])), ids = Object.keys(sent);
  const fields = new Map((await tx.visitField.findMany({ where: { id: { in: [...new Set([...ids, ...had.keys()])] } } })).map((f) => [f.id, f]));
  for (const id of ids) {
    const value = sent[id]!, f = fields.get(id);
    if (value === null) { had.delete(id); continue; }
    if (had.get(id)?.value === value) continue;
    if (!f || !f.active) throw httpError(400, "One of these fields is no longer in use. Open the visit again.", { code: "FIELD_GONE" });
    const wrong = (say: string) => httpError(400, `${f.label}: ${say}`, { code: "FIELD_VALUE", field: id });
    if (f.kind === "NUMBER") {
      if (typeof value !== "number") throw wrong("enter a number");
      if ((f.min !== null && value < Number(f.min)) || (f.max !== null && value > Number(f.max))) throw wrong(`enter a value ${f.min !== null ? `from ${Number(f.min)}` : ""}${f.max !== null ? ` up to ${Number(f.max)}` : ""}`.replace("  ", " "));
    } else if (typeof value !== "string") throw wrong("enter words");
    else if (f.kind === "CHOICE" && !f.options.includes(value)) throw wrong("choose from the list");
    else if (f.kind === "DATE" && !realDay(value)) throw wrong("enter a real date");
    had.set(id, { id, label: f.label, kind: f.kind as VisitFieldKind, unit: f.unit, value });
  }
  const at = (e: ExtraValue) => fields.get(e.id)?.position ?? 999;
  return [...had.values()].sort((a, b) => at(a) - at(b) || a.label.localeCompare(b.label));
}
