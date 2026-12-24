import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withTenant } from "@hms/db";
import { abhaCard, ADDRESS_RULE, choose, differences, endSession, linkToPatient, METHODS, pickAddress, sessionView, startSession, submitCode, type AbhaProfile } from "../abdm/abhaService";
import { hospitalOf, liveHospital, type Abdm } from "../abdm/client";
import { AADHAAR_CONSENT } from "../abdm/consentText";
import { linkPatient, syncContexts } from "../abdm/contexts";
import { confirmAbha } from "../abha";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { unseal } from "../sealed";
import { httpError } from "../util";
import { abhaView } from "./abdm";

const idParam = z.object({ id: z.string().uuid() });
const spaced = (v: string) => v.replace(/[\s-]/g, "");
const code = z.string().trim().regex(/^\d{4,8}$/, "Type the digits of the code");
const mobile = z.string().transform(spaced).pipe(z.string().regex(/^[6-9]\d{9}$/, "Enter a 10-digit mobile number"));
/** What is typed here is checked for its shape only, and an error never repeats it. */
const VALUE = {
  AADHAAR: z.string().transform(spaced).pipe(z.string().regex(/^[2-9]\d{11}$/, "An Aadhaar number has 12 digits")),
  MOBILE: mobile, NUMBER: z.string().transform(spaced).pipe(z.string().regex(/^\d{14}$/, "An ABHA number has 14 digits")), ADDRESS: z.string().trim().toLowerCase().regex(/^[a-z0-9._]{3,60}@[a-z]{2,20}$/, "An ABHA address looks like name@abdm"),
};
const start = z.object({ method: z.enum(METHODS), value: z.string().max(100), mobile: mobile.optional(), patientId: z.string().uuid().optional(), agreed: z.literal(true).optional(), consentVersion: z.string().max(20).optional() });
const reason = z.string().trim().min(5, "Say in a few words why this is the same person").max(300).optional();
const off = { error: "This system has no connection to ABDM", code: "ABDM_OFF" };

/** The desk: creating or checking an ABHA, linking it to a patient, and people who shared their profile by scanning the hospital's code. */
export default async function abdmAbhaRoutes(app: FastifyInstance, { db, x }: { db: Abdm["db"]; x: Abdm | null }) {
  app.addHook("preHandler", featureGate(db, "abdm"));
  const desk = { preHandler: [staffGuard("abdm:abha"), async (_r: FastifyRequest, reply: { code(n: number): { send(b: unknown): unknown } }) => { if (!x) return reply.code(409).send(off); }] };
  const act = { config: { care: "normal" as const }, ...desk };
  const who = (req: FastifyRequest) => ({ tenantId: staff(req).tid, staffId: staff(req).sub });

  app.get("/abdm/abha/consent", desk, async () => ({ code: AADHAAR_CONSENT.code, version: AADHAAR_CONSENT.version, title: AADHAAR_CONSENT.title, text: AADHAAR_CONSENT.text }));
  app.post("/abdm/abha/sessions", act, async (req) => {
    const i = start.parse(req.body);
    const value = VALUE[i.method === "AADHAAR" ? "AADHAAR" : i.method === "MOBILE" ? "MOBILE" : i.method.startsWith("ABHA_NUMBER") ? "NUMBER" : "ADDRESS"].parse(i.value);
    if (i.method === "AADHAAR") {
      if (!i.agreed || i.consentVersion !== AADHAAR_CONSENT.version) throw httpError(400, "Read the consent text with the patient and tick that they agree before their Aadhaar number is used");
      if (!i.mobile) throw httpError(400, "Enter the mobile number the patient wants on their ABHA");
    }
    return startSession(x!, who(req), { method: i.method, value, mobile: i.method === "AADHAAR" ? i.mobile : undefined, patientId: i.patientId });
  });
  app.get("/abdm/abha/sessions/:id", desk, async (req) => sessionView(x!, who(req), idParam.parse(req.params).id));
  app.post("/abdm/abha/sessions/:id/code", act, async (req) => submitCode(x!, who(req), idParam.parse(req.params).id, z.object({ code }).parse(req.body).code));
  app.post("/abdm/abha/sessions/:id/choose", act, async (req) => choose(x!, who(req), idParam.parse(req.params).id, z.object({ abhaNumber: VALUE.NUMBER }).parse(req.body).abhaNumber));
  app.post("/abdm/abha/sessions/:id/address", act, async (req) => pickAddress(x!, who(req), idParam.parse(req.params).id, z.object({ address: z.string().trim().toLowerCase().regex(ADDRESS_RULE, "Use letters, digits and dots, at least 4, starting with a letter and not ending with a dot") }).parse(req.body).address));
  app.post("/abdm/abha/sessions/:id/link", act, async (req) => {
    const input = z.object({ patientId: z.string().uuid(), agreedToShare: z.boolean().default(false), reason }).parse(req.body);
    const { patient, live } = await linkToPatient(x!, who(req), idParam.parse(req.params).id, input);
    if (live && patient.abhaSharingAgreedAt) x!.work.run("link", () => linkPatient(x!, staff(req).tid, patient.id));
    return abhaView(patient);
  });
  app.get("/abdm/abha/sessions/:id/card", desk, async (req, reply) => {
    const card = await abhaCard(x!, who(req), idParam.parse(req.params).id);
    return reply.header("content-type", card.type).header("cache-control", "private, no-store").header("content-disposition", `attachment; filename="abha-card.${card.type.split("/")[1]}"`).send(card.bytes);
  });
  app.delete("/abdm/abha/sessions/:id", { config: { care: "always" }, preHandler: desk.preHandler }, async (req, reply) => { await endSession(x!, who(req), idParam.parse(req.params).id); return reply.code(204).send(); });

  // ── the patient's visits and their ABHA ──
  const linkState = (tenantId: string, id: string) => withTenant(db, tenantId, async (tx) => {
    const p = await tx.patient.findUnique({ where: { id } });
    if (!p) throw httpError(404, "Patient not found");
    const h = x ? await hospitalOf(x, tenantId) : null, contexts = await syncContexts(tx, tenantId, id);
    const token = p.abhaAddress ? await tx.abdmLinkToken.findUnique({ where: { tenantId_patientId_abhaAddress: { tenantId, patientId: id, abhaAddress: p.abhaAddress } } }) : null;
    const count = (s: string) => contexts.filter((c) => c.status === s).length;
    return {
      connected: !!h, confirms: h?.confirmed ?? null, live: !!h?.active, ready: !!h?.active && !!p.abhaAddress && p.abhaStatus === h.confirmed, agreedAt: p.abhaSharingAgreedAt, address: p.abhaAddress, problem: token?.error ?? null, retryAfter: token?.blockedUntil && token.blockedUntil > new Date() ? token.blockedUntil : null,
      counts: { linked: count("LINKED"), waiting: count("WAITING") + count("SENT"), failed: count("FAILED") },
      records: contexts.map((c) => ({ id: c.id, display: c.display, hiType: c.hiType, status: c.status, error: c.linkError, linkedAt: c.linkedAt, linkedVia: c.linkedVia })),
    };
  });
  app.get("/patients/:id/abdm", { preHandler: staffGuard("patients:read") }, async (req) => linkState(staff(req).tid, idParam.parse(req.params).id));
  /** The patient agrees to have their visits linked, or asks for those that failed to be tried again. */
  app.post("/patients/:id/abdm/link", act, async (req) => {
    const { id } = idParam.parse(req.params), { agreed } = z.object({ agreed: z.literal(true).optional() }).parse(req.body ?? {}), { tenantId, staffId } = who(req), h = await liveHospital(x!, tenantId);
    await withTenant(db, tenantId, async (tx) => {
      const p = await tx.patient.findUnique({ where: { id } });
      if (!p || p.mergedIntoId) throw httpError(404, "Patient not found");
      if (!p.abhaAddress || p.abhaStatus !== h.confirmed) throw httpError(409, "Confirm the patient's ABHA address first");
      if (p.abhaSharingAgreedAt) return;
      if (!agreed) throw httpError(409, "Ask the patient whether their visits may be linked to their ABHA", { code: "NOT_AGREED" });
      await tx.patient.update({ where: { id }, data: { abhaSharingAgreedAt: new Date(), abhaSharingAgreedBy: staffId } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staffId, action: "abha.share_agree", entity: "patient", entityId: id } });
    });
    await linkPatient(x!, tenantId, id, { now: true });
    return linkState(tenantId, id);
  });
  /** The patient changed their mind: nothing new is linked. What was linked before is theirs to unlink in their own app, and still needs their consent to be seen. */
  app.post("/patients/:id/abdm/stop", { config: { care: "always" }, preHandler: staffGuard("abdm:abha") }, async (req) => {
    const { id } = idParam.parse(req.params), { tenantId, staffId } = who(req);
    await withTenant(db, tenantId, async (tx) => {
      if (!(await tx.patient.count({ where: { id } }))) throw httpError(404, "Patient not found");
      const { count } = await tx.patient.updateMany({ where: { id, abhaSharingAgreedAt: { not: null } }, data: { abhaSharingAgreedAt: null, abhaSharingAgreedBy: null } });
      if (count) await tx.auditLog.create({ data: { tenantId, actorIdentityId: staffId, action: "abha.share_stop", entity: "patient", entityId: id } });
    });
    return linkState(tenantId, id);
  });

  // ── scan and share ──
  type Shared = { abhaNumber?: string | null; abhaAddress: string; name: string; gender?: string | null; dayOfBirth?: string | null; monthOfBirth?: string | null; yearOfBirth?: string | null; phoneNumber?: string | null; address?: { line?: string | null; district?: string | null; state?: string | null; pincode?: string | null } | null };
  const profileOf = (enc: string): AbhaProfile & { phone: string | null; addressLine: string | null } => {
    const p = JSON.parse(unseal(x!.secret, "abdm-profile", enc)) as Shared, n = (v?: string | null) => { const k = Number(v); return Number.isInteger(k) && k > 0 ? k : null; }, g = p.gender?.toUpperCase()[0];
    return { number: p.abhaNumber?.replace(/\D/g, "") || null, address: p.abhaAddress, name: p.name, gender: g === "M" ? "MALE" : g === "F" ? "FEMALE" : g ? "OTHER" : null, birth: { year: n(p.yearOfBirth), month: n(p.monthOfBirth), day: n(p.dayOfBirth) }, mobile: p.phoneNumber ?? null, phone: /([6-9]\d{9})$/.exec((p.phoneNumber ?? "").replace(/\D/g, ""))?.[1] ?? null, state: p.address?.state ?? null, district: p.address?.district ?? null, pincode: p.address?.pincode ?? null, addressLine: p.address?.line ?? null };
  };
  app.get("/abdm/shares", desk, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const rows = await tx.abdmProfileShare.findMany({ where: { status: "WAITING", createdAt: { gt: new Date(Date.now() - 86_400_000) } }, orderBy: { createdAt: "asc" }, take: 100 });
    return Promise.all(rows.map(async (r) => {
      const p = profileOf(r.profileEnc!);
      const known = await tx.patient.findMany({ where: { mergedIntoId: null, OR: [{ abhaAddress: p.address! }, ...(p.number ? [{ abhaNumber: p.number }] : []), ...(p.phone ? [{ phone: p.phone }] : [])] }, select: { id: true, fullName: true, patientNo: true, gender: true, dateOfBirth: true, dobEstimated: true, phone: true }, take: 10 });
      return { id: r.id, tokenNo: r.tokenNo, counter: r.counter, at: r.createdAt, profile: p, matches: known.map((k) => ({ ...k, differences: differences(p, k) })).sort((a, b) => a.differences.length - b.differences.length) };
    }));
  }));
  app.post("/abdm/shares/:id/link", act, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ patientId: z.string().uuid(), agreedToShare: z.boolean().default(false), reason }).parse(req.body), { tenantId, staffId } = who(req), h = await liveHospital(x!, tenantId);
    const saved = await withTenant(db, tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM hms.abdm_profile_shares WHERE id = ${id}::uuid FOR UPDATE`;
      const s = await tx.abdmProfileShare.findUnique({ where: { id } });
      if (!s) throw httpError(404, "Not found");
      if (s.status !== "WAITING") throw httpError(409, "Someone has already taken care of this one");
      const p = profileOf(s.profileEnc!), r = await tx.patient.findUnique({ where: { id: i.patientId } });
      if (!r) throw httpError(404, "Patient not found");
      const diff = differences(p, r);
      if (diff.length && !i.reason) throw httpError(409, "These details do not match the patient's record", { code: "ABHA_DIFFERS", differences: diff });
      const out = await confirmAbha(tx, { tenantId, actorId: staffId, patientId: i.patientId, abhaNumber: p.number, abhaAddress: p.address, status: h.confirmed, via: "Shared by the patient from their health app", ref: s.requestId, agreedToShare: i.agreedToShare, ...(diff.length ? { note: `Differs in ${diff.map((d) => d.split(":")[0]!.toLowerCase()).join(", ")}: ${i.reason}` } : {}) });
      await tx.abdmProfileShare.update({ where: { id }, data: { status: "DONE", patientId: i.patientId, handledBy: staffId, handledAt: new Date(), profileEnc: null } });
      return out;
    });
    if (saved.abhaSharingAgreedAt) x!.work.run("link", () => linkPatient(x!, tenantId, saved.id));
    return abhaView(saved);
  });
  app.post("/abdm/shares/:id/dismiss", act, async (req) => {
    const { id } = idParam.parse(req.params), { tenantId, staffId } = who(req);
    await withTenant(db, tenantId, async (tx) => {
      const { count } = await tx.abdmProfileShare.updateMany({ where: { id, status: "WAITING" }, data: { status: "DISMISSED", handledBy: staffId, handledAt: new Date(), profileEnc: null } });
      if (!count) throw (await tx.abdmProfileShare.count({ where: { id } })) ? httpError(409, "Someone has already taken care of this one") : httpError(404, "Not found");
    });
    return { ok: true };
  });
}
