import type { FastifyRequest } from "fastify";
import type { TenantTx } from "@hms/db";
import { addDaysTo, istDate } from "@hms/contracts";
import { hasPermission, inScope } from "./authz";
import { papersInForce, REMIND_DAYS } from "./routes/ambulance";

export interface ModuleAlert { key: string; severity: "critical" | "warning" | "info"; title: string; detail: string; href: string; count?: number }
const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the optional modules want somebody to look at. Hospitals without them have no rows, so this costs a few empty lookups. */
export async function moduleInbox(tx: TenantTx, req: FastifyRequest): Promise<ModuleAlert[]> {
  const out: ModuleAlert[] = [], now = new Date();
  if (hasPermission(req, "blood:read") && (await tx.bloodCentre.count())) {
    const wrong = (await tx.bloodIssue.findMany({ where: { ...inScope(req), status: { in: ["ISSUED", "RUNNING"] }, unit: { bloodCrossmatches: { some: { result: "INCOMPATIBLE" } } }, request: { bloodCrossmatches: { some: { result: "INCOMPATIBLE" } } } }, include: { unit: { include: { bloodCrossmatches: { where: { result: "INCOMPATIBLE" } } } }, patient: { select: { fullName: true } } } })).find((x) => x.unit.bloodCrossmatches.some((c) => c.requestId === x.requestId));
    if (wrong) out.push({ key: `blood-wrong:${wrong.id}`, severity: "critical", title: `Stop blood bag ${wrong.unit.unitNo}: ${wrong.patient.fullName}`, detail: "The cross-match done after it was issued does not match. Stop it and call the doctor.", href: "/blood?tab=bedside" });
    const urgent = await tx.bloodRequest.count({ where: { ...inScope(req), status: "OPEN", urgency: "EMERGENCY" } });
    if (urgent && hasPermission(req, "blood:bank")) out.push({ key: "blood-emergency", severity: "critical", title: `${s(urgent, "emergency request")} for blood`, detail: "Waiting in the blood bank.", href: "/blood?tab=requests", count: urgent });
    if (hasPermission(req, "blood:bank")) {
      const old = await tx.bloodUnit.count({ where: { ...inScope(req), status: { in: ["QUARANTINE", "AVAILABLE", "RESERVED"] }, expiresAt: { lte: now } } });
      if (old) out.push({ key: "blood-expired", severity: "warning", title: `${s(old, "blood bag")} past the expiry date`, detail: "Take them out of the refrigerator and discard them.", href: "/blood?tab=stock&view=EXPIRED", count: old });
    }
    const review = hasPermission(req, "blood:release") ? await tx.bloodReaction.count({ where: { ...inScope(req), reviewedAt: null } }) : 0;
    if (review) out.push({ key: "blood-reactions", severity: "warning", title: `${s(review, "transfusion reaction")} to review`, detail: "Reported by the ward.", href: "/blood?tab=reactions", count: review });
  }
  if (hasPermission(req, "ambulance:manage")) {
    const cars = await tx.ambulanceVehicle.findMany({ where: { ...inScope(req), active: true }, include: { ambulanceDocuments: true } }), limit = addDaysTo(istDate(), REMIND_DAYS), iso = (d: Date) => d.toISOString().slice(0, 10);
    const due = [...cars.flatMap((c) => papersInForce(c.ambulanceDocuments).map((d) => iso(d.expiresOn))), ...(cars.length ? (await tx.ambulanceDriver.findMany({ where: { ...inScope(req), active: true, licenceExpiresOn: { not: null } }, select: { licenceExpiresOn: true } })).map((d) => iso(d.licenceExpiresOn!)) : [])].filter((d) => d <= limit), over = due.filter((d) => d < istDate()).length;
    if (due.length) out.push({ key: "ambulance-papers", severity: over ? "critical" : "warning", title: over ? `${s(over, "ambulance paper")} expired` : `${s(due.length, "ambulance paper")} to renew`, detail: `Insurance, fitness, permits and licences that end within ${REMIND_DAYS} days.`, href: "/ambulance?tab=vehicles", count: due.length });
  }
  if (hasPermission(req, "er:read")) {
    const coming = await tx.ambulanceTrip.count({ where: { ...inScope(req), toUs: true, erVisitId: null, alertTriage: { lte: 2 }, status: { in: ["REQUESTED", "ASSIGNED", "STARTED", "REACHED", "LEFT", "ARRIVED"] } } });
    if (coming) out.push({ key: "ambulance-incoming", severity: "critical", title: `${s(coming, "serious patient")} on the way by ambulance`, detail: "Look at the emergency board.", href: "/emergency", count: coming });
  }
  if (hasPermission(req, "quality:write")) {
    const bad = await tx.incident.count({ where: { ...inScope(req), status: "REPORTED", harm: { in: ["SEVERE", "DEATH"] } } }), wait = await tx.incident.count({ where: { ...inScope(req), status: "REPORTED" } });
    if (wait) out.push({ key: "incidents", severity: bad ? "critical" : "warning", title: `${s(wait, "incident report")} nobody looks into yet`, detail: bad ? "At least one with severe harm or a death." : "Say who looks into it.", href: "/quality?tab=incidents&status=REPORTED", count: wait });
  }
  return out;
}
