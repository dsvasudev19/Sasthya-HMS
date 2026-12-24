import type { FastifyRequest } from "fastify";
import { nextSeq, type Patient, type TenantTx } from "@hms/db";
import { hasPermission } from "./authz";
import { staff } from "./guards";
import type { Before } from "./older";
import { findByKey } from "./search";
import { httpError } from "./util";

/** Leaves out records that were joined with another one. */
export const inUse = { mergedIntoId: null } as const;

/** Who somebody is, and what is dangerous to give them: what every desk that handles the patient has to see. */
export const patientBrief = { id: true, patientNo: true, fullName: true, gender: true, dateOfBirth: true, dobEstimated: true, phone: true, allergies: true, allergyStatus: true } as const;

/**
 * A patient record cut down to what the caller's work needs. Everyone who can open it sees who it is and their allergies. The front desk also
 * sees what it keeps up to date (language, ABHA) and the blood group on the card; conditions and notes need the clinical record.
 */
export function patientFor(req: FastifyRequest, p: Patient) {
  const clinical = hasPermission(req, "clinical:read"), desk = clinical || hasPermission(req, "patients:write"), lab = desk || hasPermission(req, "lab:read");
  return {
    id: p.id, patientNo: p.patientNo, fullName: p.fullName, gender: p.gender, dateOfBirth: p.dateOfBirth, dobEstimated: p.dobEstimated, phone: p.phone, allergies: p.allergies, allergyStatus: p.allergyStatus, createdAt: p.createdAt,
    ...(lab ? { bloodGroup: p.bloodGroup } : {}),
    ...(desk ? { language: p.language, reminderOptOut: p.reminderOptOut, abhaNumber: p.abhaNumber, abhaAddress: p.abhaAddress, abhaStatus: p.abhaStatus, abhaCapturedAt: p.abhaCapturedAt } : {}),
    ...(clinical ? { chronicConditions: p.chronicConditions, clinicalNotes: p.clinicalNotes } : {}),
  };
}

/** Text search over patients, by name, number or phone. The number of a joined record finds the record that is in use. */
export const patientSearch = async (tx: TenantTx, tenantId: string, q: string, limit = 50, before?: Before) => ({ ...inUse, id: { in: await findByKey(tx, tenantId, "patient", q, limit, before) } });

/**
 * Notes that someone opened a record. Opening the same one again within a quarter of an hour is one visit to it, so that a screen which refreshes
 * itself does not bury the trail.
 */
export async function noteView(tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId: string, meta?: object): Promise<void> {
  const { tid: tenantId, sub } = staff(req);
  if (await tx.auditLog.findFirst({ where: { actorIdentityId: sub, action, entityId, createdAt: { gte: new Date(Date.now() - 15 * 60_000) } }, select: { id: true } })) return;
  await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action, entity, entityId, meta } });
}

// ───────────── is this someone we already know? ─────────────

const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "smt", "shri", "sri", "kum", "kumari", "master", "baby", "md", "mohd"]);
/** Spelling differences that Indian names carry from one form to the next: doubled letters, sh/s, th/t, ee/i, oo/u, w/v and the like. */
const sound = (w: string) => w.replace(/ph/g, "f").replace(/[sc]h/g, "s").replace(/([tdkgbj])h/g, "$1").replace(/ee|ie|y/g, "i").replace(/oo|ou/g, "u").replace(/w/g, "v").replace(/z/g, "j").replace(/x/g, "ks").replace(/ck|q|c/g, "k").replace(/(.)\1+/g, "$1").replace(/a$/, "");
const words = (name: string) => name.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{M}\s]/gu, " ").split(/\s+/).filter((w) => w && !TITLES.has(w));

const within = (a: string, b: string, max: number): boolean => {
  if (Math.abs(a.length - b.length) > max) return false;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; }
  return row[b.length]! <= max;
};
const sameWord = (a: string, b: string) => {
  if (a[0] === b[0] && (a.length === 1 || b.length === 1)) return true; // an initial
  const [x, y] = [sound(a), sound(b)];
  return x === y || within(x, y, Math.min(x.length, y.length) >= 6 ? 1 : 0);
};
/** Whether two names could be one person written twice: every word of the shorter one, initials included, is found in the longer one. */
export function similarName(a: string, b: string): boolean {
  const [x, y] = [words(a), words(b)].sort((p, q) => p.length - q.length) as [string[], string[]];
  if (x.length === 0 || !x.some((w) => w.length > 1)) return false;
  const left = [...y];
  let whole = 0;
  for (const w of x) { const i = left.findIndex((v) => sameWord(w, v)); if (i < 0) return false; if (w.length > 1 && left[i]!.length > 1) whole++; left.splice(i, 1); }
  return whole > 0;
}

const YEAR = 365.25 * 86_400_000;
/** Dates of birth that cannot belong to one person, allowing for ages given from memory. */
const birthsDiffer = (a: { dateOfBirth: Date | null; dobEstimated: boolean }, b: { dateOfBirth: Date | null; dobEstimated: boolean }) =>
  !!a.dateOfBirth && !!b.dateOfBirth && (a.dobEstimated || b.dobEstimated ? Math.abs(a.dateOfBirth.getTime() - b.dateOfBirth.getTime()) > 5 * YEAR : a.dateOfBirth.getTime() !== b.dateOfBirth.getTime());

export interface Newcomer { fullName: string; phone?: string | null; dateOfBirth?: Date | null; dobEstimated?: boolean; gender?: string | null }
/**
 * Records already here that may be the same person: a similar name on the same phone, or a similar name born on the same day. A family sharing a
 * phone has different names, and namesakes have different phones and birthdays, so neither is reported.
 */
export async function possibleDuplicates(tx: TenantTx, n: Newcomer, except?: string) {
  const born = n.dateOfBirth ?? null;
  const where = [...(n.phone ? [{ phone: n.phone }] : []), ...(born ? [{ dateOfBirth: born }] : [])];
  if (where.length === 0) return [];
  const rows = await tx.patient.findMany({ where: { ...inUse, OR: where, ...(except ? { NOT: { id: except } } : {}) }, select: { ...patientBrief, createdAt: true }, take: 200 });
  return rows.filter((r) => similarName(r.fullName, n.fullName) && !(n.gender && r.gender && n.gender !== r.gender)
    && (r.phone === n.phone && n.phone ? !birthsDiffer(r, { dateOfBirth: born, dobEstimated: !!n.dobEstimated }) : born !== null && r.dateOfBirth?.getTime() === born.getTime() && !r.dobEstimated && !n.dobEstimated)).slice(0, 5);
}

/**
 * Makes a patient record, unless someone who may be the same person is already registered: then the desk is shown who, and decides. Two desks registering the
 * same person at once take turns on the phone number, so the second one sees the first one's record.
 */
export async function registerPatient(tx: TenantTx, o: { tenantId: string; prefix: string; by: string; person: { fullName: string; phone?: string; gender?: "FEMALE" | "MALE" | "OTHER" }; birth: { dateOfBirth?: Date | null; dobEstimated?: boolean }; notDuplicate: boolean }): Promise<Patient> {
  if (o.person.phone) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`patient:${o.tenantId}:${o.person.phone}`}, 0))`;
  const similar = o.notDuplicate ? [] : await possibleDuplicates(tx, { ...o.person, ...o.birth });
  if (similar.length) throw httpError(409, `${similar.length === 1 ? "A patient with a similar name is" : "Patients with a similar name are"} already registered. Check before you make another record.`, { code: "POSSIBLE_DUPLICATE", patients: similar });
  const n = await nextSeq(tx, o.tenantId, "patient");
  const p = await tx.patient.create({ data: { tenantId: o.tenantId, patientNo: `${o.prefix}-${String(n).padStart(6, "0")}`, ...o.person, ...o.birth } });
  await tx.auditLog.create({ data: { tenantId: o.tenantId, actorIdentityId: o.by, action: "patient.create", entity: "patient", entityId: p.id, meta: o.notDuplicate ? { saidNotDuplicate: true } : {} } });
  return p;
}
