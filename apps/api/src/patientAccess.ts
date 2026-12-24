import type { FastifyReply, FastifyRequest } from "fastify";
import type { Relation } from "@hms/contracts";
import { withTenant, type Patient, type PrismaClient, type Tenant, type TenantTx } from "@hms/db";
import { platformFlags } from "./flags";
import { patient } from "./guards";
import { inUse } from "./patients";
import { clearHits, limit, throttleKey } from "./throttle";
import { httpError } from "./util";

/** Someone whose records the person signed in to the patient app may open: themselves, or a member of their family. */
export interface Person { patientId: string; relation: "SELF" | Relation; name: string; patientNo: string; via: "SELF" | "PHONE" | "HOSPITAL" | "REGISTERED"; dateOfBirth: Date | null }
/** The same as it goes into an answer, beside each visit, bill and record. */
export const who = (p: Person) => ({ id: p.patientId, name: p.name, relation: p.relation });

/** The people at one hospital, the person signed in first. A record that was joined with another is followed to the one in use by the merge itself. */
export async function peopleAt(tx: TenantTx, identityId: string, selfId: string): Promise<Person[]> {
  const pick = { id: true, fullName: true, patientNo: true, dateOfBirth: true } as const;
  const [self, family] = await Promise.all([
    tx.patient.findUnique({ where: { id: selfId }, select: pick }),
    tx.familyLink.findMany({ where: { identityId, endedAt: null }, include: { patient: { select: pick } }, orderBy: { createdAt: "asc" } }),
  ]);
  const out: Person[] = self ? [{ patientId: self.id, relation: "SELF", name: self.fullName, patientNo: self.patientNo, via: "SELF", dateOfBirth: self.dateOfBirth }] : [];
  for (const f of family) if (!out.some((p) => p.patientId === f.patientId)) out.push({ patientId: f.patientId, relation: f.relation as Relation, name: f.patient.fullName, patientNo: f.patient.patientNo, via: f.via as Person["via"], dateOfBirth: f.patient.dateOfBirth });
  return out;
}

export interface Scope { tenantId?: string; patientId?: string }
/** Runs a read at every hospital the person is registered with, for the people they may see there, and only for those. */
export async function eachHospital<T>(db: PrismaClient, req: FastifyRequest, scope: Scope, fn: (tx: TenantTx, h: { tenant: Tenant; people: Person[]; ids: string[]; of: (patientId: string | null) => ReturnType<typeof who> | null }) => Promise<T>): Promise<T[]> {
  const identityId = patient(req).sub;
  const links = await db.patientLink.findMany({ where: { identityId, ...(scope.tenantId ? { tenantId: scope.tenantId } : {}) }, include: { tenant: true }, orderBy: { createdAt: "asc" } });
  return Promise.all(links.map((l) => withTenant(db, l.tenantId, async (tx) => {
    const people = (await peopleAt(tx, identityId, l.patientId)).filter((p) => !scope.patientId || p.patientId === scope.patientId);
    return fn(tx, { tenant: l.tenant, people, ids: people.map((p) => p.patientId), of: (id) => { const p = people.find((x) => x.patientId === id); return p ? who(p) : null; } });
  })));
}

/** The person's place at one hospital, or a refusal that does not say whether the hospital or the patient exists. */
export async function mySelf(db: PrismaClient, identityId: string, tenantId: string, message = "Not allowed") {
  const l = await db.patientLink.findUnique({ where: { identityId_tenantId: { identityId, tenantId } }, include: { tenant: true } });
  if (!l) throw httpError(403, message);
  return l;
}
/** Checks that a record belongs to someone this person may act for. Called with the patient on the record, after it was read. */
export async function mayOpen(tx: TenantTx, identityId: string, selfId: string, patientId: string | null | undefined): Promise<boolean> {
  return !!patientId && (patientId === selfId || (await tx.familyLink.count({ where: { identityId, patientId, endedAt: null } })) > 0);
}

/** Records are being moved or restored: a booking accepted now could be lost without anyone knowing. */
export const patientWrites = (db: PrismaClient) => async (_req: FastifyRequest, reply: FastifyReply) => {
  const maint = (await platformFlags(db)).get("maintenance_mode");
  if (maint?.enabled) return reply.code(503).send({ error: String(maint.value?.["message"] ?? "Scheduled maintenance. Please try again in a little while."), code: "MAINTENANCE" });
};

// ───────────── people registered under a phone number ─────────────

/** Enough for someone who knows them to recognise the name, and little for a stranger who was given an old number: "Sita D." */
export const shortName = (full: string) => { const w = full.trim().split(/\s+/); return w.length > 1 ? `${w[0]} ${w[w.length - 1]![0]}.` : w[0]!; };
export const registeredUnder = (tx: TenantTx, phone: string | null): Promise<Patient[]> => (phone ? tx.patient.findMany({ where: { phone, ...inUse }, orderBy: { createdAt: "asc" }, take: 20 }) : Promise.resolve([]));
export const askYear = (p: { dateOfBirth: Date | null }) => p.dateOfBirth !== null;
export const listed = (p: Patient) => ({ patientId: p.id, name: shortName(p.fullName), askYear: askYear(p) });

/**
 * Phone numbers are given to new owners after a while. Before a record opens because of the number alone, the person says the year of birth on it; an
 * age given from memory may be two years out. Five wrong years in an hour and the hospital has to help.
 */
export async function knowsPerson(db: PrismaClient, identityId: string, p: Patient, year: number | undefined): Promise<void> {
  if (!askYear(p)) return;
  if (year === undefined) throw httpError(409, "To protect this person's records, give the year they were born.", { code: "CONFIRM_YEAR", people: [listed(p)] });
  const key = throttleKey("birth-year", identityId, p.tenantId);
  await limit(db, key, { max: 5, windowS: 3600, blockS: 3600 }, "Too many tries. Please ask the hospital's front desk to help you");
  if (Math.abs(p.dateOfBirth!.getUTCFullYear() - year) > (p.dobEstimated ? 2 : 0)) throw httpError(403, "That is not the year of birth the hospital has. Check it, or ask the front desk.", { code: "WRONG_YEAR" });
  await clearHits(db, key);
}

/**
 * The record has another phone number now, because the old one was wrong or has a new owner. Whoever opens it in the app only because the old number was
 * theirs stops seeing it at once; with the new number the right person signs in again. Family members the hospital confirmed itself stay.
 */
export async function endAccessByOldPhone(tx: TenantTx, o: { tenantId: string; patientId: string; phone: string | null; by: string }): Promise<void> {
  const own = await tx.patientLink.findMany({ where: { tenantId: o.tenantId, patientId: o.patientId }, select: { id: true, identityId: true, identity: { select: { phone: true } } } });
  const family = await tx.familyLink.findMany({ where: { patientId: o.patientId, endedAt: null, via: "PHONE" }, select: { id: true, identityId: true } });
  const known = new Map((await tx.identity.findMany({ where: { id: { in: family.map((f) => f.identityId) } }, select: { id: true, phone: true } })).map((i) => [i.id, i.phone]));
  const goneOwn = own.filter((l) => !o.phone || l.identity.phone !== o.phone), goneFamily = family.filter((f) => !o.phone || known.get(f.identityId) !== o.phone);
  if (goneOwn.length) {
    await tx.patientLink.deleteMany({ where: { id: { in: goneOwn.map((l) => l.id) } } });
    await tx.patient.updateMany({ where: { id: o.patientId, identityId: { in: goneOwn.map((l) => l.identityId) } }, data: { identityId: null } });
  }
  if (goneFamily.length) await tx.familyLink.updateMany({ where: { id: { in: goneFamily.map((f) => f.id) } }, data: { endedAt: new Date(), endedBy: o.by, endedReason: "The phone number on the record was changed" } });
  if (goneOwn.length + goneFamily.length) await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: o.by, action: "app_access.end", entity: "patient", entityId: o.patientId, meta: { reason: "phone changed", own: goneOwn.length, family: goneFamily.length } } });
}
