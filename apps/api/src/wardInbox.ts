import type { FastifyRequest } from "fastify";
import { RESPONSE, type Level } from "@hms/clinical-safety/news2";
import type { TenantTx } from "@hms/db";
import { getWardSettings, remindersDue } from "@hms/db/ward";
import { inScope } from "./authz";
import { staff } from "./guards";
import { sayCrossed, type Crossed } from "./icu/limits";

const ago = (d: Date) => { const m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60_000)); return m < 1 ? "just now" : m < 90 ? `${m} minutes ago` : `${Math.round(m / 60)} hours ago`; };
/**
 * The bell's lines for the wards. A doctor sees each of their own patients. Everyone else on the ward sees one line per patient as well once a score is
 * high or nobody has answered in time, and before that a single line, so that the list stays worth reading.
 */
export async function wardInbox(tx: TenantTx, req: FastifyRequest) {
  const { remindMinutes } = await getWardSettings(tx, staff(req).tid);
  const me = staff(req).sub, mineAnywhere = { branchId: { in: req.access!.allowed.map((b) => b.id) }, admission: { doctorId: me } };
  const rows = await tx.deteriorationAlert.findMany({ where: { status: "OPEN", OR: [inScope(req), mineAnywhere] }, include: { admission: { select: { id: true, doctorId: true, patient: { select: { fullName: true } }, bed: { select: { code: true, ward: { select: { name: true } } } } } } }, orderBy: [{ level: "desc" }, { since: "asc" }], take: 100 });
  const out: { key: string; severity: "critical" | "warning"; title: string; detail: string; href: string; count?: number }[] = [];
  let rest = 0;
  for (const a of rows) {
    const times = remindersDue(a.since, remindMinutes), late = times > 0;
    if (a.admission.doctorId !== me && a.level < 4 && !late) { rest++; continue; }
    if (out.length === 6) { rest++; continue; }
    const bed = a.admission.bed ? `${a.admission.bed.ward.name}, bed ${a.admission.bed.code}` : "No bed";
    if (a.kind === "LIMIT") {
      out.push({ key: `ward-alert:${a.id}:${times}`, severity: "critical", title: `${a.admission.patient.fullName}: ${sayCrossed((a.detail as unknown as Crossed[] | null) ?? [])}`, detail: `${bed}. Outside the limit set for this patient, raised ${ago(a.since)}.${late ? " Nobody has answered yet." : ""} See the patient, then say what you did.`, href: `/icu/${a.admission.id}` });
      continue;
    }
    // The reminder is part of the key, so a list that shows new lines first shows it again.
    out.push({ key: `ward-alert:${a.id}:${times}`, severity: "critical", title: `${a.admission.patient.fullName}: early-warning score ${a.complete ? "" : "at least "}${a.score}`, detail: `${bed}. ${RESPONSE[a.level as Level].name}, raised ${ago(a.since)}.${late ? " Nobody has answered yet." : ""} See the patient, then say what you did.`, href: `/ipd/${a.admission.id}` });
  }
  if (rest) out.push({ key: "ward-alerts", severity: "critical", title: `${rest} ${out.length ? "more " : ""}ward patient${rest > 1 ? "s" : ""} to be seen`, detail: "Somebody has to see them and say what was done.", href: "/ipd", count: rest });
  return out;
}
