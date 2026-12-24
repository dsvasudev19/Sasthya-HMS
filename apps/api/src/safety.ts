import { checkPrescription, readAllergy, reasonProblem, REFERENCE_VERSION, saysNoAllergies, type AllergyStatus, type InteractionRule, type MedicineLine, type OtherLine, type SafetyAlert, type Severity } from "@hms/clinical-safety";
import { OVERRIDE_REASONS, type OverrideReason } from "@hms/contracts";
import type { TenantTx } from "@hms/db";
import { httpError } from "./util";

/**
 * Puts the checker (packages/clinical-safety) between a prescription and its signature, and between a medicine and the person at the counter.
 * It runs inside the transaction that signs or sells. If it cannot run, nothing is signed or sold.
 */

/** The function that decides. Held in an object so a test can make it fail and prove that a failure refuses. */
export const checker = { check: checkPrescription };

export interface AllergyView {
  status: AllergyStatus;
  allergies: { text: string; reaction: string | null; severity: string | null; recordedAt: Date | null; recognised: boolean }[];
  confirmedAt: Date | null;
  confirmedBy: string | null;
}

/** Only what is needed to hand over a medicine safely: the allergies and who confirmed them, nothing else from the record. */
export async function allergyView(tx: TenantTx, patientId: string): Promise<AllergyView> {
  const v = (await allergyViews(tx, [patientId])).get(patientId);
  if (!v) throw httpError(404, "Patient not found");
  return v;
}
/** The same for a whole list of patients, in three questions to the database however long the list is. */
export async function allergyViews(tx: TenantTx, patientIds: string[]): Promise<Map<string, AllergyView>> {
  const ids = [...new Set(patientIds)];
  const people = await tx.patient.findMany({ where: { id: { in: ids } }, select: { id: true, allergies: true, allergyStatus: true, allergyConfirmedAt: true, allergyConfirmedBy: true } });
  const details = await tx.patientAllergy.findMany({ where: { patientId: { in: ids }, endedAt: null } });
  const names = new Map((await tx.identity.findMany({ where: { id: { in: [...new Set(people.map((p) => p.allergyConfirmedBy).filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
  return new Map(people.map((p) => [p.id, viewOf(p, details.filter((d) => d.patientId === p.id), p.allergyConfirmedBy ? names.get(p.allergyConfirmedBy) ?? null : null)]));
}
function viewOf(p: { allergies: string[]; allergyStatus: string; allergyConfirmedAt: Date | null }, details: { text: string; reaction: string | null; severity: string | null; recordedAt: Date }[], confirmedBy: string | null): AllergyView {
  // The list on the patient decides what is checked, so an entry that reached it by any route counts even without a detail row.
  const texts = (p.allergies ?? []).filter((t) => t.trim());
  return {
    status: texts.length ? "RECORDED" : p.allergyStatus === "NONE_KNOWN" ? "NONE_KNOWN" : "NOT_RECORDED",
    allergies: texts.map((text) => {
      const d = details.find((x) => x.text.toLowerCase() === text.trim().toLowerCase());
      const r = readAllergy(text);
      return { text, reaction: d?.reaction ?? null, severity: d?.severity ?? null, recordedAt: d?.recordedAt ?? null, recognised: r.kind === "NON_DRUG" || (r.kind === "DRUG" && r.unread.length === 0) };
    }),
    confirmedAt: p.allergyConfirmedAt, confirmedBy,
  };
}

/**
 * Replaces a patient's allergy list. Entries that did not change keep their row and date; the rest are closed or added, so who recorded or
 * removed what can always be traced. `entries` without a reaction key (the older profile form) leave recorded reactions alone.
 */
export async function setAllergies(tx: TenantTx, o: { tenantId: string; patientId: string; by: string; status: AllergyStatus; entries: { text: string; reaction?: string | null; severity?: string | null }[]; basedOn?: string[] }) {
  const [locked] = await tx.$queryRaw<{ allergies: string[] | null }[]>`SELECT allergies FROM hms.patients WHERE id = ${o.patientId}::uuid FOR UPDATE`;
  if (!locked) throw httpError(404, "Patient not found");
  const norm = (t: string) => t.trim().toLowerCase();
  const current = (locked.allergies ?? []).filter((t) => t.trim());
  if (o.basedOn && [...new Set(o.basedOn.map(norm))].sort().join("\n") !== [...new Set(current.map(norm))].sort().join("\n")) {
    throw httpError(409, "Someone else changed this patient's allergies. Check the list again before saving.", { code: "ALLERGIES_CHANGED", current });
  }
  const none = o.entries.find((e) => saysNoAllergies(e.text));
  if (none) throw httpError(400, `"${none.text}" is not an allergy. Choose "No known allergies" instead.`);
  const entries = [...new Map(o.entries.map((e) => [norm(e.text), { ...e, text: e.text.trim() }])).values()];

  const open = await tx.patientAllergy.findMany({ where: { patientId: o.patientId, endedAt: null } });
  const same = (r: (typeof open)[number], e: (typeof entries)[number]) => norm(r.text) === norm(e.text) && (e.reaction === undefined || r.reaction === e.reaction) && (e.severity === undefined || r.severity === e.severity);
  const ended = open.filter((r) => !entries.some((e) => same(r, e)));
  const added = entries.filter((e) => !open.some((r) => same(r, e)));
  const now = new Date();
  if (ended.length) await tx.patientAllergy.updateMany({ where: { id: { in: ended.map((r) => r.id) } }, data: { endedAt: now, endedBy: o.by } });
  if (added.length) await tx.patientAllergy.createMany({ data: added.map((e) => ({ tenantId: o.tenantId, patientId: o.patientId, text: e.text, reaction: e.reaction ?? null, severity: e.severity ?? null, recordedBy: o.by, recordedAt: now })) });
  const status: AllergyStatus = entries.length ? "RECORDED" : o.status === "NONE_KNOWN" ? "NONE_KNOWN" : "NOT_RECORDED";
  await tx.patient.update({ where: { id: o.patientId }, data: { allergies: entries.map((e) => e.text), allergyStatus: status, allergyConfirmedBy: status === "NOT_RECORDED" ? null : o.by, allergyConfirmedAt: status === "NOT_RECORDED" ? null : now } });
  await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: o.by, action: "allergies.update", entity: "patient", entityId: o.patientId, meta: { status, added: added.length, ended: ended.length } } });
}

/** Prescription lines as the doctor wrote them. Lines from before their order was kept all have place 0 and fall back to their id, which grows with time. */
export const IN_ORDER = [{ position: "asc" as const }, { id: "asc" as const }];
const medicineSelect = { select: { name: true, genericName: true, strength: true } } as const;

/** What the patient is being given in a bed or in the emergency room now: regular and when-needed orders, and single doses of the last day. */
async function wardLines(tx: TenantTx, patientId: string, exceptOrderIds: string[]): Promise<OtherLine[]> {
  const now = new Date();
  const rows = await tx.medicineOrder.findMany({
    where: { id: { notIn: exceptOrderIds }, stoppedAt: null, OR: [{ admission: { patientId, status: "ADMITTED" } }, { erVisit: { patientId, status: { in: ["WAITING", "IN_TREATMENT", "OBSERVATION"] } } }], AND: [{ OR: [{ stopAt: null }, { stopAt: { gt: now } }] }, { OR: [{ kind: { not: "ONCE" } }, { startAt: { gt: new Date(now.getTime() - 86_400_000) } }] }] },
    select: { name: true, medicine: medicineSelect }, take: 100,
  });
  return rows.map((r) => ({ name: r.name, medicine: r.medicine, from: "the hospital medicine chart" }));
}

/** Lines of the patient's other signed prescriptions whose course has not run out. A line without a number of days cannot be placed in time and is left out. */
async function runningLines(tx: TenantTx, patientId: string, exceptConsultationId?: string): Promise<OtherLine[]> {
  return (await runningMedicines(tx, patientId, exceptConsultationId)).map((i) => ({ name: i.name, medicine: i.medicine, from: i.rxNo ?? "an earlier prescription" }));
}

/** What the patient should still be taking from earlier visits here, newest visit first. */
export async function runningMedicines(tx: TenantTx, patientId: string, exceptConsultationId?: string) {
  const now = Date.now();
  const rows = await tx.consultation.findMany({
    where: { patientId, completedAt: { not: null, gte: new Date(now - 366 * 86_400_000) }, ...(exceptConsultationId ? { NOT: { id: exceptConsultationId } } : {}) },
    select: { rxNo: true, completedAt: true, items: { select: { name: true, dose: true, frequency: true, durationDays: true, medicine: medicineSelect }, orderBy: IN_ORDER } }, orderBy: { completedAt: "desc" }, take: 60,
  });
  return rows.flatMap((c) => c.items.filter((i) => i.durationDays).map((i) => ({ ...i, rxNo: c.rxNo, until: new Date(c.completedAt!.getTime() + i.durationDays! * 86_400_000) })).filter((i) => i.until.getTime() >= now));
}

export interface CheckResult {
  allergy: AllergyView | null;
  alerts: SafetyAlert[];
  /** How many interaction rules the hospital has switched on: with none, interactions were not checked at all. */
  rules: number;
  reference: string;
  checkedAt: string;
}

export async function runCheck(tx: TenantTx, o: { stage: "PRESCRIBE" | "DISPENSE"; patientId: string | null; consultationId?: string; lines: MedicineLine[]; /** An order being changed is not compared with itself. */ exceptOrderIds?: string[]; /** Medicines to take home replace what was given in the bed. */ leavingWard?: boolean }): Promise<CheckResult> {
  // Holds the allergy list still until this transaction ends: an allergy added a moment later is caught by the next check, not lost between two.
  if (o.patientId) await tx.$queryRaw`SELECT id FROM hms.patients WHERE id = ${o.patientId}::uuid FOR SHARE`;
  const allergy = o.patientId ? await allergyView(tx, o.patientId) : null;
  const others = o.patientId ? [...(await runningLines(tx, o.patientId, o.consultationId)), ...(o.leavingWard ? [] : await wardLines(tx, o.patientId, o.exceptOrderIds ?? []))] : [];
  const rules: InteractionRule[] = (await tx.interactionRule.findMany({ where: { active: true } })).map((r) => ({ id: r.id, a: r.a, b: r.b, aLabel: r.aLabel, bLabel: r.bLabel, severity: r.severity as Severity, advice: r.advice, source: r.source }));
  let alerts: SafetyAlert[];
  try {
    alerts = checker.check({ stage: o.stage, allergy: allergy && { status: allergy.status, entries: allergy.allergies }, lines: o.lines, others, rules });
  } catch (e) {
    throw httpError(503, `Safety check failed: ${(e as Error).message}`, { code: "SAFETY_CHECK_FAILED", error: `The safety check could not run, so nothing was ${o.stage === "PRESCRIBE" ? "signed" : "sold"}. Try again, and tell support if it keeps happening.` });
  }
  // With nobody linked there is no record to compare with: say what is known, and only hold the sale for the hospital's own rules.
  if (!o.patientId) alerts = alerts.map((a) => (a.kind === "INTERACTION" ? a : { ...a, level: "INFO" as const }));
  return { allergy, alerts, rules: rules.length, reference: REFERENCE_VERSION, checkedAt: new Date().toISOString() };
}

export type Acknowledgements = { key: string; code?: OverrideReason; reason?: string }[];

/** The answer in words. A reason from the list stands by itself; "another reason", or none chosen, needs the person's own words. */
function answer(g: Acknowledgements[number]): { code: OverrideReason | null; reason: string | null; problem: string | null } {
  const words = g.reason?.trim() || null;
  if (g.code && g.code !== "OTHER") return { code: g.code, reason: words ? `${OVERRIDE_REASONS[g.code]}: ${words}` : OVERRIDE_REASONS[g.code], problem: null };
  return { code: words ? "OTHER" : null, reason: words, problem: reasonProblem(words) };
}

/** Refuses unless every alert that needs an answer has one: a written reason for a STOP, an acknowledgement for a CHECK. Returns the rows to keep. */
export function requireAnswers(r: CheckResult, given: Acknowledgements, who: "sign" | "sell") {
  const answers = new Map(given.map((g) => [g.key, answer(g)]));
  const asked = r.alerts.filter((a) => a.level !== "INFO");
  const open = asked.filter((a) => !answers.has(a.key) || (a.level === "STOP" && answers.get(a.key)!.problem));
  if (open.length) {
    const short = open.find((a) => answers.has(a.key));
    throw httpError(409, short ? `${short.title}. ${answers.get(short.key)!.problem}.` : `${open.length === 1 ? "A safety alert needs" : `${open.length} safety alerts need`} your answer before you can ${who === "sign" ? "sign" : "hand over"}`, { code: "SAFETY_ALERTS", ...view(r), unresolved: open.map((a) => a.key) });
  }
  return asked.map((a) => ({ alertKey: a.key, kind: a.kind, level: a.level, title: a.title, detail: a.detail, medicine: a.medicine, allergy: a.allergy, source: a.source, reason: answers.get(a.key)!.reason, reasonCode: answers.get(a.key)!.code }));
}

export const view = (r: CheckResult) => ({ allergy: r.allergy, alerts: r.alerts, rules: r.rules, reference: r.reference });

/** What stays on the prescription or the sale. */
export const snapshot = (r: CheckResult) => JSON.parse(JSON.stringify({ checkedAt: r.checkedAt, reference: r.reference, rules: r.rules, allergyStatus: r.allergy?.status ?? "NO_PATIENT", allergies: r.allergy?.allergies.map((a) => ({ text: a.text, reaction: a.reaction, severity: a.severity })) ?? [], alerts: r.alerts })) as object;

/** The prescriber's reasons, for the counter: those given for the medicines as they stand, not for a version that has been corrected. */
export const prescriberReasons = async (tx: TenantTx, consultationId: string) => (await prescriberReasonsOf(tx, [consultationId])).get(consultationId) ?? [];
export async function prescriberReasonsOf(tx: TenantTx, consultationIds: string[]) {
  const rows = await tx.safetyOverride.findMany({ where: { consultationId: { in: consultationIds }, stage: "PRESCRIBE" }, include: { consultation: { select: { rxVersion: true } } }, orderBy: { createdAt: "asc" } })
    .then((all) => all.filter((r) => r.rxVersion === r.consultation?.rxVersion));
  const names = new Map((await tx.identity.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdBy))] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
  const out = new Map<string, { key: string; level: string; title: string; reason: string | null; by: string | null; at: Date }[]>();
  for (const r of rows) out.set(r.consultationId!, [...(out.get(r.consultationId!) ?? []), { key: r.alertKey, level: r.level, title: r.title, reason: r.reason, by: names.get(r.createdBy) ?? null, at: r.createdAt }]);
  return out;
}

/** The whole counter step for one sale: check what is actually being sold, insist on answers, and hand back what to store once the sale exists. */
export async function checkSale(tx: TenantTx, o: { patientId?: string; consultationId?: string; medicines: { name: string; genericName: string | null; strength: string | null }[]; acknowledgements: Acknowledgements }) {
  const result = await runCheck(tx, { stage: "DISPENSE", patientId: o.patientId ?? null, consultationId: o.consultationId, lines: o.medicines.map((m) => ({ name: [m.name, m.strength].filter(Boolean).join(" "), medicine: m })) });
  const rows = requireAnswers(result, o.acknowledgements, "sell");
  return {
    safetyCheck: snapshot(result),
    keep: async (sale: { tenantId: string; dispenseId: string; by: string }) => {
      if (!rows.length) return;
      await tx.safetyOverride.createMany({ data: rows.map((r) => ({ ...r, tenantId: sale.tenantId, stage: "DISPENSE", patientId: o.patientId ?? null, consultationId: o.consultationId ?? null, dispenseId: sale.dispenseId, createdBy: sale.by })) });
      await tx.auditLog.create({ data: { tenantId: sale.tenantId, actorIdentityId: sale.by, action: "safety.dispense_override", entity: "dispense", entityId: sale.dispenseId, meta: { alerts: rows.length, stops: rows.filter((r) => r.level === "STOP").length } } });
    },
  };
}
