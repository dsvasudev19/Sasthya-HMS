import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { isFromGateway, type AbdmGateway, type DiscoveryResult } from "../abdm/gateway";
import { tenantInfo } from "../gates";
import { httpError } from "../util";

// Request, reply and matching rules: PatientDiscoveryRequest and /v0.5/care-contexts/discover in the published HIP contract,
// https://github.com/ProjectEKA/projecteka.github.io/blob/master/contracts/hip.yaml
const identifiers = z.array(z.object({ type: z.string().max(40), value: z.string().trim().min(1).max(60) })).max(20);
const discoveryRequest = z.object({
  requestId: z.string().uuid(),
  timestamp: z.string().datetime({ offset: true }),
  transactionId: z.string().uuid(),
  patient: z.object({
    verifiedIdentifiers: identifiers.min(1, "At least one verified identifier is needed"),
    unverifiedIdentifiers: identifiers.nullish().transform((v) => v ?? []),
    name: z.string().trim().min(1).max(120),
    gender: z.enum(["M", "F", "O", "U"]),
    yearOfBirth: z.number().int().min(1850).max(2200),
  }),
});
type Asked = z.infer<typeof discoveryRequest>["patient"];
type Candidate = { id: string; patientNo: string; fullName: string; phone: string | null; gender: "MALE" | "FEMALE" | "OTHER" | null; dateOfBirth: Date | null };

const FRESH_MS = 5 * 60_000; // our own limit; the contract sets none
const GENDER = { M: "MALE", F: "FEMALE", O: "OTHER", U: null } as const;

/** Indian mobiles are stored as ten digits; the gateway sends them with the country code. Anything else matches nobody. */
const mobile = (v: string) => /^(?:\+?91)?([6-9]\d{9})$/.exec(v.replace(/[\s-]/g, ""))?.[1] ?? null;
const holds = (p: Candidate, i: { type: string; value: string }) => (i.type === "MOBILE" ? p.phone !== null && p.phone === mobile(i.value) : i.type === "MR" ? p.patientNo === i.value : false);

const words = (s: string) => s.normalize("NFKD").toLowerCase().replace(/^(dr|mr|mrs|ms|smt|shri|master|baby)\.?\s+/, "").split(/[^\p{L}\p{M}]+/u).filter(Boolean);
/** Same person's name, allowing for order, a missing part or an initial ("R Sharma", "Sharma Rohan"), but at least one whole word must agree. */
export function sameName(a: string, b: string): boolean {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length) as [string[], string[]];
  const left = [...long];
  let whole = 0;
  const take = (i: number) => (i < 0 ? false : (left.splice(i, 1), true));
  const rest = short.filter((w) => { const hit = take(left.indexOf(w)); if (hit && w.length > 1) whole++; return !hit; });
  return whole > 0 && rest.every((w) => take(left.findIndex((l) => (w.length === 1 && l.startsWith(w)) || (l.length === 1 && w.startsWith(l)))));
}

/** A shared family phone is normal, so a verified identifier alone never picks a person: name, gender and year of birth must agree as well. */
const isSamePerson = (p: Candidate, asked: Asked) =>
  asked.verifiedIdentifiers.some((i) => holds(p, i)) &&
  sameName(p.fullName, asked.name) &&
  p.gender !== null && p.gender === GENDER[asked.gender] &&
  p.dateOfBirth !== null && Math.abs(p.dateOfBirth.getUTCFullYear() - asked.yearOfBirth) <= 2 &&
  (asked.unverifiedIdentifiers.length === 0 || asked.unverifiedIdentifiers.some((i) => holds(p, i)));

const masked = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => `${w[0]!.toUpperCase()}***`).join(" ");
const day = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** Only that a visit happened and when: never a reason, a diagnosis, a doctor or a department. */
async function careContexts(tx: TenantTx, patientId: string) {
  const visits = await tx.appointment.findMany({ where: { patientId, status: "COMPLETED" }, select: { id: true, scheduledAt: true }, orderBy: { scheduledAt: "desc" }, take: 200 });
  const stays = await tx.admission.findMany({ where: { patientId }, select: { id: true, admittedAt: true }, orderBy: { admittedAt: "desc" }, take: 200 });
  return [...visits.map((v) => ({ referenceNumber: `OP-${v.id}`, display: `Outpatient visit on ${day(v.scheduledAt)}` })), ...stays.map((s) => ({ referenceNumber: `IP-${s.id}`, display: `Hospital stay from ${day(s.admittedAt)}` }))];
}

/** What the national gateway may ask this system. Registered only when a gateway is configured. */
export default async function abdmGatewayRoutes(app: FastifyInstance, { db, gateway }: { db: PrismaClient; gateway: AbdmGateway }) {
  /** The one hospital that switched this HIP id on itself. The row-level policy shows that single row and no other. */
  const hospitalFor = async (hipId: string): Promise<string | null> => {
    const row = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.abdm_hip_id', ${hipId}, true)`;
      return tx.abdmFacilityConfig.findFirst({ where: { hipId, active: true }, select: { tenantId: true } });
    });
    if (!row) return null;
    const { status } = await tenantInfo(db, row.tenantId);
    return status === "ACTIVE" || status === "TRIAL" ? row.tenantId : null;
  };

  app.post("/abdm/v0.5/care-contexts/discover", {
    config: { care: "open", rateLimit: { max: 300, timeWindow: "1 minute" } },
    // Who is asking comes first, before the body is looked at or anything is read.
    onRequest: async (req, reply) => { if (!(await isFromGateway(gateway, req.headers.authorization))) return reply.code(401).send({ error: "Unauthorized" }); },
  }, async (req, reply) => {
    const input = discoveryRequest.parse(req.body);
    if (Math.abs(Date.now() - Date.parse(input.timestamp)) > FRESH_MS) throw httpError(400, "The request is too old or its clock is wrong");
    const hipId = z.string().trim().min(1).max(50).parse(req.headers["x-hip-id"]);
    const tenantId = await hospitalFor(hipId);
    if (!tenantId) throw httpError(404, "This HIP is not served here");
    // On its own, so the request counts as used even if answering it fails.
    await withTenant(db, tenantId, (tx) => tx.abdmGatewayRequest.create({ data: { tenantId, requestId: input.requestId } })).catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "This request was already received") : e; });

    const answer = await withTenant(db, tenantId, async (tx): Promise<Pick<DiscoveryResult, "patient" | "error">> => {
      const phones = input.patient.verifiedIdentifiers.filter((i) => i.type === "MOBILE").map((i) => mobile(i.value)).filter((v) => v !== null);
      const numbers = input.patient.verifiedIdentifiers.filter((i) => i.type === "MR").map((i) => i.value);
      const found = (await tx.patient.findMany({ where: { OR: [{ phone: { in: phones } }, { patientNo: { in: numbers } }] }, select: { id: true, patientNo: true, fullName: true, phone: true, gender: true, dateOfBirth: true } })).filter((p) => isSamePerson(p, input.patient));
      const [p] = found;
      const one = found.length === 1 && p ? p : null; // two people who both fit is a refusal, not a guess
      const contexts = one ? await careContexts(tx, one.id) : [];
      const matchedBy = one ? [...new Set(input.patient.verifiedIdentifiers.filter((i) => holds(one, i)).map((i) => i.type))] : [];
      await tx.auditLog.create({ data: { tenantId, action: "abdm.discovery", entity: "patient", entityId: one?.id ?? null, meta: { gateway: gateway.name, requestId: input.requestId, transactionId: input.transactionId, matches: found.length, matchedBy, careContexts: contexts.length } } });
      if (!one) return { error: { code: 1000, message: found.length ? "More than one patient fits these details" : "No patient fits these details" } };
      return { patient: { referenceNumber: one.id, display: masked(one.fullName), careContexts: contexts, matchedBy } };
    });
    await gateway.sendDiscoveryResult(hipId, { requestId: randomUUID(), timestamp: new Date().toISOString(), transactionId: input.transactionId, resp: { requestId: input.requestId }, ...answer });
    return reply.code(202).send({ accepted: true }); // the caller learns nothing about whether anyone matched
  });
}
