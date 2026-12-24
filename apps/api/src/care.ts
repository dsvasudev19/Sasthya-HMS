import type { FastifyRequest } from "fastify";
import type { Feature } from "@hms/billing-core";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { featuresOf, tenantInfo } from "./gates";

/**
 * What a route means for the patients, declared next to the route as `config: { care: ... }`. The gates read it to decide what a plan,
 * an overdue invoice or a switched-off module may block. Reading a patient's record is never one of those things.
 *
 * On a route that changes something (every one must declare a class; tests/care-classes.test.ts lists any that does not):
 *  always    protects a patient who is already here, or finishes their care and their bill. Works with a locked module and on a suspended account.
 *  continue  finishes a record that already exists. Works with a locked module, but not on a suspended account.
 *  normal    starts something new or changes the set-up. Blocked in both cases.
 *  account   lets the hospital pay, choose a plan, or get its own people signed in. Works on a suspended account; only maintenance stops it.
 *  open      not hospital staff work (sign-in, the patient app, the operator console, gateways). These gates do not apply.
 * On a route that only reads:
 *  commercial  a business report that belongs to a paid module. Every other read stays open whatever the plan says.
 *
 * A route whose answer depends on the patient gives a function instead. It runs only when something is locked, and answers "always" or a stricter class.
 */
export type Care = "always" | "continue" | "normal" | "account" | "open" | "commercial";
export type CareRule = Care | ((req: FastifyRequest, db: PrismaClient, tenantId: string) => Promise<Care>);

declare module "fastify" {
  interface FastifyContextConfig { care?: CareRule }
  /** Every route with what its guards ask for: one list per guard, any entry of a list being enough. No list at all means no staff guard. */
  interface FastifyInstance { routeCare: { method: string; url: string; care: CareRule | undefined; needs: string[][] }[] }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** An id from the request, before the route has validated it. Anything that is not an id counts as absent. */
const idIn = (from: unknown, key: string): string | undefined => { const v = (from as Record<string, unknown> | null | undefined)?.[key]; return typeof v === "string" && UUID.test(v) ? v : undefined; };
type PatientOf = (req: FastifyRequest, tx: TenantTx) => string | undefined | Promise<string | undefined>;
const bodyPatient: PatientOf = (req) => idIn(req.body, "patientId");
const urlPatient: PatientOf = (req) => idIn(req.params, "id");
const visitPatient: PatientOf = async (req, tx) => { const id = idIn(req.params, "id"); return id && (await tx.appointment.findUnique({ where: { id }, select: { patientId: true } }))?.patientId; };

export const OPEN_ER = ["WAITING", "IN_TREATMENT", "OBSERVATION"];
const inEmergency = async (tx: TenantTx, patientId: string) => (await tx.erVisit.count({ where: { patientId, status: { in: OPEN_ER } } })) > 0;
/** In a bed or in the emergency department right now. */
const inHouse = async (tx: TenantTx, patientId: string) => (await inEmergency(tx, patientId)) || (await tx.admission.count({ where: { patientId, status: "ADMITTED" } })) > 0;
/** In the house, or checked in for a visit that is not finished. */
const isHere = async (tx: TenantTx, patientId: string) => (await inHouse(tx, patientId)) || (await tx.appointment.count({ where: { patientId, status: { in: ["CHECKED_IN", "IN_PROGRESS"] } } })) > 0;

const when = (patientOf: PatientOf, test: (tx: TenantTx, patientId: string) => Promise<boolean>): CareRule => async (req, db, tenantId) =>
  withTenant(db, tenantId, async (tx) => { const p = await patientOf(req, tx); return p && (await test(tx, p)) ? "always" : "normal"; });

/** A bed: a patient in the emergency department can always be moved into one; planned admissions wait until the account is in order. */
export const admissionCare = when(bodyPatient, inEmergency);
/** A theatre or a test for someone already in the house is part of their care, not new business. */
export const inHouseCare = when(bodyPatient, inHouse);
export const visitOrderCare = when(visitPatient, inHouse);
export const depositCare = when(urlPatient, inHouse);
/** Papers for someone who is here now. */
export const uploadCare = when(urlPatient, isHere);

/** Medicines against a prescription a doctor has already written, or for someone already in the house. Counter sales are ordinary business. */
export const dispensingCare: CareRule = async (req, db, tenantId) => {
  const consultationId = idIn(req.body, "consultationId"), patientId = idIn(req.body, "patientId");
  if (!patientId) return "normal";
  return withTenant(db, tenantId, async (tx) => ((consultationId && (await tx.consultation.count({ where: { id: consultationId, patientId } }))) || (await inHouse(tx, patientId)) ? "always" : "normal"));
};

/** Giving an unidentified emergency patient a proper record. One record per visit: once the visit has a patient, it no longer counts. */
export const registrationCare: CareRule = async (req, db, tenantId) => {
  const id = idIn(req.body, "erVisitId");
  return id && (await withTenant(db, tenantId, (tx) => tx.erVisit.count({ where: { id, patientId: null, status: { in: OPEN_ER } } }))) ? "always" : "normal";
};

/**
 * Work that must go on while an invoice is overdue (a broken ventilator, an implant's lot number, the waste register the law asks for), in a module that
 * is in no plan. Where Swasthya has not switched the module on, it is something new and is refused.
 */
export const whileOn = (feature: Feature): CareRule => async (_req, db, tenantId) => (featuresOf(await tenantInfo(db, tenantId)).includes(feature) ? "always" : "normal");

/** Moving on or closing a visit is always possible; checking someone in starts one. */
export const visitStatusCare: CareRule = async (req) => ((req.body as { status?: unknown } | null)?.status === "CHECKED_IN" ? "normal" : "always");
