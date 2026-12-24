import { BLOOD_COMPONENTS, DEFERRAL_REASONS, groupText, INFECTION_TESTS, REACTION_IMPUTABILITY, REACTION_NATURE, REACTION_OUTCOME, REACTION_SYMPTOMS, type BloodComponent, type DeferralReason } from "@hms/clinical-safety";
import { withTenant, type PrismaClient } from "@hms/db";
import type { Cell } from "./exports";
import { staffNames } from "./names";

/**
 * The registers a blood centre has to keep: Drugs Rules 1945, Schedule F, Part XII-B, "Records" (donor, master, issue, components supplied, adverse reactions),
 * kept for five years. They are read from the work itself, so nobody writes them up and nothing in them can differ from what was done.
 */
export const REGISTERS = { donors: "Blood donor record", master: "Master record, with test results", issues: "Issue register", components: "Components prepared and received", discards: "Discard register", reactions: "Transfusion reactions" } as const;
export type RegisterName = keyof typeof REGISTERS;
interface Table { header: string[]; rows: Cell[][] }

const IST = { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" } as const;
const day = (d: Date | null | undefined) => (d ? d.toLocaleDateString("en-IN", IST) : "");
const at = (d: Date | null | undefined) => (d ? `${day(d)}, ${d.toLocaleTimeString("en-IN", { timeZone: IST.timeZone, hour: "numeric", minute: "2-digit" })}` : "");
const UNIT: Record<string, string> = { QUARANTINE: "in quarantine", AVAILABLE: "ready", RESERVED: "kept for a patient", ISSUED: "with the patient", TRANSFUSED: "given", DISCARDED: "discarded" };
const SIGNS = Object.assign({}, ...Object.values(REACTION_SYMPTOMS)) as Record<string, string>;
const word = (o: Record<string, string>, k: string | null) => (k ? o[k] ?? k : "");
const name = (c: string) => BLOOD_COMPONENTS[c as BloodComponent] ?? c;

export async function bloodRegister(db: PrismaClient, tenantId: string, which: RegisterName, o: { from: Date; to: Date; branchIds: string[] }): Promise<Table> {
  const between = { gte: o.from, lte: o.to }, branchId = { in: o.branchIds };
  return withTenant(db, tenantId, async (tx): Promise<Table> => {
    switch (which) {
      case "donors": {
        const d = await tx.bloodDonation.findMany({ where: { branchId, collectedAt: between }, include: { donor: { include: { bloodDeferrals: true } } }, orderBy: { collectedAt: "asc" } }), who = await staffNames(db, d.flatMap((x) => [x.examinedBy, x.collectedBy]));
        return { header: ["Serial", "Date of bleeding", "Donor no.", "Name", "Address", "Phone", "Sex", "Date of birth", "Weight (kg)", "Haemoglobin (g/dL)", "Group", "Blood pressure", "Bag number", "Volume (ml)", "Bag lot", "Donor type", "Replacement for", "Consent", "Medical officer", "Collected by", "Deferrals"],
          rows: d.map((x, i) => [i + 1, at(x.collectedAt), x.donor.donorNo, x.donor.fullName, x.donor.address ?? "", x.donor.phone ?? "", word({ MALE: "Male", FEMALE: "Female", OTHER: "Other" }, x.donor.gender), day(x.donor.dateOfBirth), x.weightKg, (x.hbTenths / 10).toFixed(1), groupText(x.donor.abo, x.donor.rh), `${x.systolic}/${x.diastolic}`, x.donationNo, x.volumeMl, x.bagLot, x.donorKind === "VOLUNTARY" ? "Voluntary" : "Replacement", x.replacementFor ?? "", at(x.consentAt), who(x.examinedBy), who(x.collectedBy), x.donor.bloodDeferrals.map((f) => `${f.restricted ? "Held back by the medical officer" : DEFERRAL_REASONS[f.reasonCode as DeferralReason]?.label ?? f.reasonCode}${f.endsOn ? ` until ${day(f.endsOn)}` : " for good"}`).join("; ")]) };
      }
      case "master": {
        const d = await tx.bloodDonation.findMany({ where: { branchId, collectedAt: between }, include: { donor: true, bloodTests: { orderBy: { enteredAt: "asc" } }, bloodUnits: { include: { bloodIssues: { where: { status: { not: "RETURNED" } }, include: { request: { select: { requestNo: true } } } } } } }, orderBy: { collectedAt: "asc" } }), who = await staffNames(db, d.map((x) => x.examinedBy));
        const T = Object.keys(INFECTION_TESTS);
        return { header: ["Bag number", "Collected", "Volume (ml)", "Group", "Donor no.", ...Object.values(INFECTION_TESTS), "Outcome", "Components, expiry and what became of them", "Issued on request", "Medical officer"],
          rows: d.map((x) => [x.donationNo, at(x.collectedAt), x.volumeMl, groupText(x.donor.abo, x.donor.rh), x.donor.donorNo, ...T.map((t) => { const r = x.bloodTests.filter((b) => b.test === t).map((b) => b.result); return (r.includes("REACTIVE") ? "REACTIVE" : r.at(-1) ?? "not done").toLowerCase().replace("_", "-"); }), x.status === "CLEARED" ? "Clear" : x.status === "REACTIVE" ? "Not to be used" : "Tests not complete", x.bloodUnits.map((u) => `${name(u.component)} ${day(u.expiresAt)}: ${word(UNIT, u.status)}`).join("; "), x.bloodUnits.flatMap((u) => u.bloodIssues.map((i) => i.request.requestNo)).join("; "), who(x.examinedBy)]) };
      }
      case "issues": {
        const x = await tx.bloodIssue.findMany({ where: { branchId, issuedAt: between }, include: { unit: true, patient: { select: { fullName: true, patientNo: true } }, crossmatch: true, override: true, request: { select: { requestNo: true, indication: true } } }, orderBy: { issuedAt: "asc" } }), who = await staffNames(db, x.flatMap((r) => [r.issuedBy, r.firstCheckBy, r.secondCheckBy, r.override?.doctorId]));
        return { header: ["Serial", "Issued", "Bag number", "Component", "Bag group", "Volume (ml)", "Expiry", "Patient", "Patient no.", "Patient group", "Request", "Reason", "Cross-match", "Allowed by", "Issued by", "Taken by", "Checked at the bedside by", "Started", "Ended", "Given (ml)", "Outcome"],
          rows: x.map((r, i) => [i + 1, at(r.issuedAt), r.unit.unitNo, name(r.component), groupText(r.unitAbo, r.unitRh), r.unit.volumeMl, day(r.unit.expiresAt), r.patient.fullName, r.patient.patientNo, groupText(r.recipientAbo, r.recipientRh), r.request.requestNo, r.request.indication, r.crossmatch ? `Compatible, ${r.crossmatch.method === "AHG" ? "AHG" : "immediate spin"}` : r.override?.kind === "UNCROSSMATCHED" ? "Not cross-matched" : "Not needed", r.override ? `${who(r.override.doctorId)}: ${r.override.reason}` : "", who(r.issuedBy), r.takenBy, [who(r.firstCheckBy), who(r.secondCheckBy)].filter(Boolean).join(" and "), at(r.startedAt), at(r.endedAt), r.volumeMl, { ISSUED: "With the patient", RUNNING: "Being given", DONE: "Given", STOPPED: "Stopped", RETURNED: "Returned unused" }[r.status] ?? r.status]) };
      }
      case "components": case "discards": {
        const u = await tx.bloodUnit.findMany({ where: { branchId, ...(which === "discards" ? { discardedAt: between } : { receivedAt: between }) }, orderBy: which === "discards" ? { discardedAt: "asc" } : { receivedAt: "asc" } }), who = await staffNames(db, u.flatMap((x) => [x.receivedBy, x.releasedBy, x.discardedBy]));
        if (which === "discards") return { header: ["Discarded", "Bag number", "Component", "Group", "Volume (ml)", "Expiry", "Reason", "By"], rows: u.map((x) => [at(x.discardedAt), x.unitNo, name(x.component), groupText(x.abo, x.rh), x.volumeMl, day(x.expiresAt), x.discardReason, who(x.discardedBy)]) };
        return { header: ["Entered", "Bag number", "Component", "Group", "Volume (ml)", "Collected", "Expiry", "From", "Supplier's test certificate", "Entered by", "Released", "Released by", "Now"], rows: u.map((x) => [at(x.receivedAt), x.unitNo, name(x.component), groupText(x.abo, x.rh), x.volumeMl, day(x.collectedOn), day(x.expiresAt), x.sourceCentre ?? "Collected here", x.sourceCertificate ?? "", who(x.receivedBy), at(x.releasedAt), who(x.releasedBy), word(UNIT, x.status)]) };
      }
      case "reactions": {
        const r = await tx.bloodReaction.findMany({ where: { branchId, onsetAt: between }, include: { patient: { select: { fullName: true, patientNo: true } }, issue: { include: { unit: true } } }, orderBy: { onsetAt: "asc" } }), who = await staffNames(db, r.flatMap((x) => [x.notedBy, x.reviewedBy]));
        return { header: ["Onset", "Patient", "Patient no.", "Bag number", "Component", "Given (ml)", "Signs", "What was done", "Kind", "Outcome", "Link to the transfusion", "Clerical check", "Noted by", "Reviewed by", "Sent to the programme", "Reference"], rows: r.map((x) => [at(x.onsetAt), x.patient.fullName, x.patient.patientNo, x.issue.unit.unitNo, name(x.issue.component), x.issue.volumeMl, [...x.symptoms.map((k) => word(SIGNS, k)), x.otherSymptom].filter(Boolean).join("; "), x.actionTaken, word(REACTION_NATURE, x.nature), word(REACTION_OUTCOME, x.outcome), word(REACTION_IMPUTABILITY, x.imputability), x.clericalCheck ?? "", who(x.notedBy), who(x.reviewedBy), day(x.reportedOn), x.programmeRef ?? ""]) };
      }
    }
  });
}
