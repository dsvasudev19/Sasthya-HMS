import type { TenantTx } from "@hms/db";
import { rupees } from "./credits";
import { httpError } from "./util";

/** A claim in these states covers nothing: it was refused, closed, or turned into a bill the patient pays and claims back. */
const NOT_COVERED = ["REJECTED", "PREAUTH_REJECTED", "CLOSED"];

export interface SchemeRoom { claimId: string; claimNo: string; payer: string; /** What the patient may still be asked for. */ leftPaise: number; takenPaise: number; allowedPaise: number }
type Of = { admissionId: string } | { invoiceId: string };

/** The government scheme that covers a stay or a bill with a package, and what the patient may be asked to pay beside it. Null when none does. */
export async function schemeRoom(tx: TenantTx, of: Of): Promise<SchemeRoom | null> {
  const c = await tx.claim.findFirst({
    where: { payer: { kind: "GOVERNMENT" }, payTo: "HOSPITAL", status: { notIn: NOT_COVERED }, packages: { some: { removedAt: null } }, ...("admissionId" in of ? { admissionId: of.admissionId } : { OR: [{ invoiceId: of.invoiceId }, { admission: { invoiceId: of.invoiceId } }] }) },
    select: { id: true, claimNo: true, admissionId: true, invoiceId: true, payer: { select: { name: true } }, admission: { select: { invoiceId: true } }, patientCharges: { select: { amountPaise: true } }, settlements: { select: { amountPaise: true, advancePaise: true } } }, orderBy: { createdAt: "asc" },
  });
  if (!c) return null;
  const invoiceId = c.invoiceId ?? c.admission?.invoiceId, inv = invoiceId ? await tx.invoice.findUnique({ where: { id: invoiceId }, select: { paidPaise: true, refundedPaise: true } }) : null;
  // What is on the bill from the patient, used deposits included, and what still lies on deposit for this stay.
  const fromPayer = c.settlements.reduce((a, s) => a + s.amountPaise - s.advancePaise, 0), onBill = inv ? Math.max(0, inv.paidPaise - inv.refundedPaise - fromPayer) : 0;
  const kept = "admissionId" in of && c.admissionId ? (await tx.patientAdvance.aggregate({ where: { admissionId: c.admissionId }, _sum: { balancePaise: true } }))._sum.balancePaise ?? 0 : 0;
  const allowedPaise = c.patientCharges.reduce((a, p) => a + p.amountPaise, 0), takenPaise = onBill + kept;
  return { claimId: c.id, claimNo: c.claimNo, payer: c.payer.name, allowedPaise, takenPaise, leftPaise: Math.max(0, allowedPaise - takenPaise) };
}

/** Before money is taken from a patient. Someone who manages insurance can allow an amount with a reason; the counter then takes up to that. */
export async function assertPatientMayPay(tx: TenantTx, of: Of, amountPaise: number): Promise<void> {
  const r = await schemeRoom(tx, of);
  if (!r || amountPaise <= r.leftPaise) return;
  throw httpError(409, `${r.payer} covers this treatment as a package (claim ${r.claimNo}), so the patient is not charged for it.${r.allowedPaise ? ` ${rupees(r.allowedPaise)} was allowed, and ${rupees(r.takenPaise)} is already taken.` : ""} If something outside the package has to be paid, the insurance desk allows the amount on the claim, with the reason.`, { code: "SCHEME_COVERED", claimId: r.claimId, leftPaise: r.leftPaise });
}

const HOUR = 3_600_000, DAY = 24 * HOUR;
export interface SchemeStep { key: "ADMITTED" | "PREAUTH_ASKED" | "PREAUTH_DECIDED" | "DISCHARGED" | "SENT" | "DECIDED" | "PAID"; at: Date | null; dueAt: Date | null; late: boolean }
interface Dated { preauthRequestedAt: Date | null; preauthDecidedAt: Date | null; submittedAt: Date | null; decidedAt: Date | null; closedAt: Date | null; status: string; kind: string; payer: { preauthHours: number | null; submitDays: number | null; creditDays: number }; admission: { admittedAt: Date; dischargedAt: Date | null } | null }
/** Where a claim stands against the limits the hospital entered for this payer. No limit entered: no date is shown, none is made up. */
export function schemeSteps(c: Dated, now = new Date()): SchemeStep[] {
  const over = NOT_COVERED.includes(c.status) || c.status === "SETTLED";
  const step = (key: SchemeStep["key"], at: Date | null, dueAt: Date | null = null): SchemeStep => ({ key, at, dueAt, late: !!dueAt && (at ?? (over ? dueAt : now)) > dueAt });
  const plus = (d: Date | null | undefined, ms: number | null) => (d && ms !== null ? new Date(d.getTime() + ms) : null), p = c.payer;
  return [
    ...(c.admission ? [step("ADMITTED", c.admission.admittedAt)] : []),
    ...(c.kind === "CASHLESS" ? [step("PREAUTH_ASKED", c.preauthRequestedAt, plus(c.admission?.admittedAt, p.preauthHours === null ? null : p.preauthHours * HOUR)), step("PREAUTH_DECIDED", c.preauthDecidedAt)] : []),
    ...(c.admission ? [step("DISCHARGED", c.admission.dischargedAt)] : []),
    step("SENT", c.submittedAt, plus(c.admission?.dischargedAt, p.submitDays === null ? null : p.submitDays * DAY)), step("DECIDED", c.decidedAt), step("PAID", c.status === "SETTLED" ? c.closedAt : null, plus(c.submittedAt, p.creditDays * DAY)),
  ];
}
