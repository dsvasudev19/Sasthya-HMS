import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import { familyAddInput, familyRequestInput, languageSchema, patientRequestDecision, patientRequestInput, readBirth, type Relation } from "@hms/contracts";
import { nextSeq, withTenant, type Prisma, type PrismaClient } from "@hms/db";
import { consumeOtp, mask } from "../authCodes";
import { deleteAppAccount, emptySignIn, leaveHospital } from "../appAccounts";
import { onceFromPhone } from "../deviceEntries";
import { featuresOf, tenantInfo } from "../gates";
import { patient, patientGuard, staff, staffGuard } from "../guards";
import { eachHospital, knowsPerson, listed, mayOpen, mySelf, patientWrites, peopleAt, registeredUnder } from "../patientAccess";
import { inUse, patientBrief, possibleDuplicates } from "../patients";
import { endSessions } from "../session";
import { pageOf, pageParams } from "../paging";
import { httpError } from "../util";

const uuid = z.string().uuid();
const at = z.object({ tenantId: uuid });
const perMinute = (max: number) => ({ max, timeWindow: "1 minute" });
const MAX_FAMILY = 8, MAX_OPEN_REQUESTS = 5;
const REQUEST_NAME: Record<string, string> = { FAMILY_LINK: "Add a family member", DATA_COPY: "Copy of records", CORRECTION: "Correct the record", CLOSE_ACCOUNT: "Close the app account" };
/** One answer per visit, without a column for it: the token of the row says which visit it is about, and tokens are unique. */
const visitToken = (appointmentId: string) => `v-${createHash("sha256").update(`visit-feedback|${appointmentId}`).digest("base64url").slice(0, 36)}`;

/**
 * Families, devices and requests in the patient app, and the hospital's side of them. The rule for opening someone else's records: the hospital has
 * them under the phone number this person proved is theirs, or the hospital confirmed it, or this person registered them.
 */
export default async function patientFamilyRoutes(app: FastifyInstance, { db, secret }: { db: PrismaClient; secret: string }) {
  const writes = [patientGuard, patientWrites(db)];

  // ── family ──
  /** People at the hospital under this phone number who are not in the family yet: a short name each, never more before they are added. */
  app.get("/patient/hospitals/:tenantId/people", { preHandler: patientGuard }, async (req) => {
    const { tenantId } = at.parse(req.params);
    const me = await db.identity.findUniqueOrThrow({ where: { id: patient(req).sub }, include: { patientLinks: { where: { tenantId } } } });
    if (!(await db.tenant.count({ where: { id: tenantId, status: { in: ["ACTIVE", "TRIAL"] } } }))) throw httpError(404, "Hospital not found");
    return withTenant(db, tenantId, async (tx) => {
      const have = me.patientLinks[0] ? await peopleAt(tx, me.id, me.patientLinks[0].patientId) : [];
      return (await registeredUnder(tx, me.phone)).filter((p) => !have.some((h) => h.patientId === p.id)).map(listed);
    });
  });

  app.post("/patient/family/:tenantId", { config: { care: "open", rateLimit: perMinute(20) }, preHandler: writes }, async (req, reply) => {
    const { tenantId } = at.parse(req.params);
    const input = familyAddInput.parse(req.body);
    const me = patient(req).sub, self = await mySelf(db, me, tenantId, "Register with this hospital first");
    if (!["ACTIVE", "TRIAL"].includes(self.tenant.status)) throw httpError(409, "This hospital is not taking changes from the app right now. Please call them.");
    const identity = await db.identity.findUniqueOrThrow({ where: { id: me } });
    if (input.patientId) {
      const p = (await withTenant(db, tenantId, (tx) => registeredUnder(tx, identity.phone))).find((x) => x.id === input.patientId);
      // Someone under another number: the hospital has to confirm, and the answer does not say whether the record exists.
      if (!p) throw httpError(404, "This person is not registered under your number. Ask the hospital to add them.", { code: "ASK_HOSPITAL" });
      await knowsPerson(db, me, p, input.confirmYear);
    }
    const made = await withTenant(db, tenantId, (tx) => onceFromPhone(tx, req, "FAMILY_ADD", {}, async () => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`family:${me}:${tenantId}`}, 0))`;
      const people = await peopleAt(tx, me, self.patientId);
      if (people.length > MAX_FAMILY) throw httpError(409, `You can add up to ${MAX_FAMILY} family members at one hospital`);
      let id = input.patientId;
      if (id && people.some((p) => p.patientId === id)) throw httpError(409, "This person is already in your family");
      if (!id) {
        if (identity.phone) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`patient:${tenantId}:${identity.phone}`}, 0))`;
        const birth = readBirth(input);
        const plain = (n: string) => n.toLowerCase().replace(/\s+/g, " ").trim();
        if (people.some((p) => plain(p.name) === plain(input.fullName!))) throw httpError(409, "Someone with this name is already in your family here", { code: "ALREADY" });
        // The people already in the family are known to be somebody else: a newborn is often registered as "Baby" and the family name.
        const same = (await possibleDuplicates(tx, { fullName: input.fullName!, phone: identity.phone, gender: input.gender, ...birth })).filter((d) => !people.some((p) => p.patientId === d.id));
        if (same.length) throw httpError(409, "Someone with this name is already registered under your number. Choose them from the list.", { code: "CHOOSE_PERSON", people: (await registeredUnder(tx, identity.phone)).map(listed) });
        const n = await nextSeq(tx, tenantId, "patient");
        const p = await tx.patient.create({ data: { tenantId, patientNo: `${self.tenant.slug.slice(0, 3).toUpperCase()}-${String(n).padStart(6, "0")}`, phone: identity.phone, fullName: input.fullName!, gender: input.gender, ...birth } });
        await tx.auditLog.create({ data: { tenantId, actorIdentityId: me, action: "patient.create", entity: "patient", entityId: p.id, meta: { via: "patient_app" } } });
        id = p.id;
      }
      const link = await tx.familyLink.create({ data: { tenantId, identityId: me, patientId: id, relation: input.relation, via: input.patientId ? "PHONE" : "REGISTERED" } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: me, action: "family.add", entity: "patient", entityId: id, meta: { relation: input.relation, via: link.via } } });
      return link;
    }, (id) => tx.familyLink.findUniqueOrThrow({ where: { id } })));
    const p = (await withTenant(db, tenantId, (tx) => peopleAt(tx, me, self.patientId))).find((x) => x.patientId === made.patientId)!;
    return reply.code(201).send({ patientId: p.patientId, name: p.name, patientNo: p.patientNo, relation: p.relation, via: p.via });
  });

  app.delete("/patient/family/:tenantId/:patientId", { config: { care: "open" }, preHandler: writes }, async (req) => {
    const { tenantId, patientId } = at.extend({ patientId: uuid }).parse(req.params);
    const me = patient(req).sub;
    await mySelf(db, me, tenantId);
    return withTenant(db, tenantId, async (tx) => {
      const r = await tx.familyLink.updateMany({ where: { identityId: me, patientId, endedAt: null }, data: { endedAt: new Date(), endedBy: me, endedReason: "Removed in the app" } });
      if (r.count === 0) throw httpError(404, "This person is not in your family list");
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: me, action: "family.remove", entity: "patient", entityId: patientId } });
      return { removed: true };
    });
  });

  // ── requests: a person at the hospital answers ──
  const ask = async (tenantId: string, me: string, selfId: string, data: { kind: string; note?: string; relation?: Relation; memberName?: string; memberPatientNo?: string }) => withTenant(db, tenantId, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`request:${me}:${tenantId}`}, 0))`;
    const open = await tx.patientRequest.findMany({ where: { identityId: me, status: "OPEN" } });
    if (open.some((o) => o.kind === data.kind && (data.kind !== "FAMILY_LINK" || o.memberName?.toLowerCase() === data.memberName?.toLowerCase()) && data.kind !== "CORRECTION")) throw httpError(409, "You have already asked for this. The hospital will answer here.", { code: "ALREADY_ASKED" });
    if (open.length >= MAX_OPEN_REQUESTS) throw httpError(409, "You have several requests waiting. Please wait for an answer, or call the hospital.");
    const r = await tx.patientRequest.create({ data: { tenantId, identityId: me, patientId: selfId, ...data } });
    await tx.auditLog.create({ data: { tenantId, actorIdentityId: me, action: "patient_request.create", entity: "patient_request", entityId: r.id, meta: { kind: r.kind } } });
    return { id: r.id, kind: r.kind, status: r.status, createdAt: r.createdAt };
  });
  app.post("/patient/family/:tenantId/request", { config: { care: "open", rateLimit: perMinute(10) }, preHandler: writes }, async (req, reply) => {
    const { tenantId } = at.parse(req.params);
    const i = familyRequestInput.parse(req.body);
    const me = patient(req).sub, self = await mySelf(db, me, tenantId, "Register with this hospital first");
    return reply.code(201).send(await ask(tenantId, me, self.patientId, { kind: "FAMILY_LINK", relation: i.relation, memberName: i.fullName, memberPatientNo: i.patientNo || undefined, note: i.note }));
  });
  app.post("/patient/requests/:tenantId", { config: { care: "open", rateLimit: perMinute(10) }, preHandler: writes }, async (req, reply) => {
    const { tenantId } = at.parse(req.params);
    const i = patientRequestInput.parse(req.body);
    const me = patient(req).sub, self = await mySelf(db, me, tenantId);
    return reply.code(201).send(await ask(tenantId, me, self.patientId, i));
  });
  app.get("/patient/requests", { preHandler: patientGuard }, async (req) => {
    const rows = await eachHospital(db, req, {}, async (tx, h) => (await tx.patientRequest.findMany({ where: { identityId: patient(req).sub }, orderBy: { createdAt: "desc" }, take: 30 }))
      .map((r) => ({ id: r.id, kind: r.kind, note: r.note, relation: r.relation, memberName: r.memberName, status: r.status, answer: r.answer, createdAt: r.createdAt, decidedAt: r.decidedAt, hospital: { id: h.tenant.id, name: h.tenant.name } })));
    return rows.flat().sort((a, b) => +b.createdAt - +a.createdAt);
  });
  app.post("/patient/requests/:tenantId/:id/withdraw", { config: { care: "open" }, preHandler: writes }, async (req) => {
    const { tenantId, id } = at.extend({ id: uuid }).parse(req.params);
    await mySelf(db, patient(req).sub, tenantId);
    const r = await withTenant(db, tenantId, (tx) => tx.patientRequest.updateMany({ where: { id, identityId: patient(req).sub, status: "OPEN" }, data: { status: "WITHDRAWN" } }));
    if (r.count === 0) throw httpError(409, "The hospital has already answered this request");
    return { withdrawn: true };
  });

  // ── messages, for the person and the family members who use the same phone ──
  app.patch("/patient/preferences", { config: { care: "open" }, preHandler: writes }, async (req) => {
    const i = z.object({ language: languageSchema.optional(), reminderOptOut: z.boolean().optional() }).refine((v) => v.language !== undefined || v.reminderOptOut !== undefined, "Nothing to change").parse(req.body);
    await eachHospital(db, req, {}, async (tx, h) => {
      const ids = h.people.filter((p) => p.via !== "HOSPITAL").map((p) => p.patientId);
      await tx.patient.updateMany({ where: { id: { in: ids } }, data: i });
      if (i.reminderOptOut !== undefined) for (const id of ids) await tx.auditLog.create({ data: { tenantId: h.tenant.id, actorIdentityId: patient(req).sub, action: "patient.update", entity: "patient", entityId: id, meta: { changed: ["reminderOptOut"], reminderOptOut: i.reminderOptOut, via: "patient_app" } } });
    });
    return i;
  });
  // Kept for phones with an older version of the app.
  app.patch("/patient/language", { config: { care: "open" }, preHandler: writes }, async (req) => {
    const { language } = z.object({ language: languageSchema }).parse(req.body);
    await eachHospital(db, req, {}, (tx, h) => tx.patient.updateMany({ where: { id: { in: h.people.filter((p) => p.via !== "HOSPITAL").map((p) => p.patientId) } }, data: { language } }));
    return { language };
  });

  // ── the phones someone is signed in on ──
  const DAY = 86_400_000;
  /** Someone who opens the app stays signed in: each renewal gives another 30 days, up to half a year after the code was entered. */
  app.post("/patient/session/renew", { config: { care: "open", rateLimit: perMinute(20) }, preHandler: patientGuard }, async (req) => {
    const s = await db.session.findUniqueOrThrow({ where: { id: req.user.sid } });
    const until = new Date(Math.min(Date.now() + 30 * DAY, s.createdAt.getTime() + 180 * DAY));
    const expiresAt = until > s.expiresAt ? until : s.expiresAt;
    await db.session.updateMany({ where: { id: s.id, endedAt: null }, data: { expiresAt } });
    return { token: app.jwt.sign({ kind: "patient", sub: s.identityId, sid: s.id }, { expiresIn: Math.max(60, Math.floor((expiresAt.getTime() - Date.now()) / 1000)) }), expiresAt };
  });
  app.get("/patient/sessions", { preHandler: patientGuard }, async (req) => {
    const rows = await db.session.findMany({ where: { identityId: patient(req).sub, kind: "patient", endedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastActiveAt: "desc" }, take: 30 });
    return rows.map((r) => ({ id: r.id, current: r.id === req.user.sid, device: r.userAgent?.startsWith("Swasthya app on ") ? r.userAgent.slice(16) : null, signedInAt: r.createdAt, lastUsedAt: r.lastActiveAt }));
  });
  app.delete("/patient/sessions/:id", { config: { care: "open" }, preHandler: patientGuard }, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    if (!(await db.session.count({ where: { id, identityId: patient(req).sub, kind: "patient", endedAt: null } }))) throw httpError(404, "That phone is already signed out");
    await endSessions(db, { id, identityId: patient(req).sub }, "signed_out");
    return { ended: 1 };
  });

  /**
   * Deletes the app account at once, without asking the hospital: the App Store and Google Play require it for every app in which an account can be made
   * (App Store Review Guidelines 5.1.1(v); Google Play, "Account deletion"). A fresh code to the person's number shows that it is them and that they mean it.
   */
  app.post("/patient/account/delete", { config: { care: "open", rateLimit: perMinute(10) }, preHandler: patientGuard }, async (req) => {
    const { code } = z.object({ code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code") }).parse(req.body);
    const me = await db.identity.findUniqueOrThrow({ where: { id: patient(req).sub } });
    if (!me.phone || !(await consumeOtp(db, secret, me.phone, code))) throw httpError(403, "Wrong or expired code", { code: "WRONG_CODE" });
    return { deleted: true, ...(await deleteAppAccount(db, me.id)) };
  });

  // ── feedback ──
  // Questions the hospital sent that are still open. The answer goes to the same address as the link in the message.
  app.get("/patient/feedback", { preHandler: patientGuard }, async (req) => (await eachHospital(db, req, {}, async (tx, h) => {
    const rows = await tx.feedback.findMany({ where: { patientId: { in: h.ids }, answeredAt: null, createdAt: { gt: new Date(Date.now() - 60 * DAY) } }, orderBy: { createdAt: "desc" }, take: 5 });
    return rows.map((f) => ({ token: f.token, context: f.context, createdAt: f.createdAt, hospital: { id: h.tenant.id, name: h.tenant.name }, patient: h.of(f.patientId) }));
  })).flat());
  app.post("/patient/appointments/:tenantId/:id/feedback", { config: { care: "open", rateLimit: perMinute(20) }, preHandler: writes }, async (req, reply) => {
    const { tenantId, id } = at.extend({ id: uuid }).parse(req.params);
    const i = z.object({ score: z.number().int().min(0).max(10), comment: z.string().trim().max(1000).optional() }).parse(req.body);
    const me = patient(req).sub, self = await mySelf(db, me, tenantId);
    if (!featuresOf(await tenantInfo(db, tenantId)).includes("feedback")) throw httpError(409, "This hospital does not collect feedback here");
    return withTenant(db, tenantId, async (tx) => {
      const a = await tx.appointment.findFirst({ where: { id, status: "COMPLETED" } });
      if (!a || !(await mayOpen(tx, me, self.patientId, a.patientId))) throw httpError(404, "Visit not found");
      const token = visitToken(id);
      if (await tx.feedback.findUnique({ where: { token } })) throw httpError(409, "Thank you. You have already told the hospital about this visit.", { code: "ALREADY" });
      await tx.feedback.create({ data: { tenantId, branchId: a.branchId, patientId: a.patientId, token, context: "VISIT", doctorId: a.doctorId, score: i.score, comment: i.comment || null, answeredAt: new Date() } });
      return reply.code(201).send({ thanks: true });
    });
  });

  // ───────────── the hospital's side ─────────────

  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter((x): x is string => !!x))] } }, select: { id: true, fullName: true, phone: true } })).map((i) => [i.id, i]));
  app.get("/patient-requests", { preHandler: staffGuard("patients:write") }, async (req) => {
    const query = z.object({ view: z.enum(["open", "answered"]).default("open"), ...pageParams }).parse(req.query), { view, page } = query;
    const where: Prisma.PatientRequestWhereInput = { status: view === "open" ? "OPEN" : { in: ["DONE", "REFUSED"] } };
    let total = 0;
    const rows = await withTenant(db, staff(req).tid, async (tx) => {
      if (page) total = await tx.patientRequest.count({ where });
      const rows = await tx.patientRequest.findMany({ where, include: { patient: { select: patientBrief }, linked: { select: { id: true, fullName: true, patientNo: true } } }, orderBy: view === "open" ? [{ createdAt: "asc" }, { id: "asc" }] : [{ decidedAt: "desc" }, { id: "desc" }], ...(page ? pageOf(query) : { skip: 0, take: 100 }) });
      return Promise.all(rows.map(async (r) => ({
        r, // Records that could be the person meant, for whoever checks it. They still have to make sure with the patient.
        candidates: r.kind !== "FAMILY_LINK" || r.status !== "OPEN" ? [] : await tx.patient.findMany({ where: { ...inUse, NOT: { id: r.patientId }, OR: [...(r.memberPatientNo ? [{ patientNo: { equals: r.memberPatientNo, mode: "insensitive" as const } }] : []), { fullName: { equals: r.memberName!, mode: "insensitive" as const } }] }, select: patientBrief, take: 5 }),
      })));
    });
    const who = await names(rows.flatMap(({ r }) => [r.identityId, r.decidedBy]));
    const out = rows.map(({ r, candidates }) => ({
      id: r.id, kind: r.kind, title: REQUEST_NAME[r.kind], note: r.note, relation: r.relation, memberName: r.memberName, memberPatientNo: r.memberPatientNo, status: r.status, answer: r.answer, createdAt: r.createdAt, decidedAt: r.decidedAt,
      decidedByName: who.get(r.decidedBy ?? "")?.fullName ?? null, patient: r.patient, linked: r.linked, signedInWith: who.get(r.identityId)?.phone ? mask("PHONE", who.get(r.identityId)!.phone!) : null, candidates,
    }));
    return page ? { rows: out, total } : out;
  });

  app.post("/patient-requests/:id/decide", { config: { care: "continue" }, preHandler: staffGuard("patients:write") }, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const i = patientRequestDecision.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    const r = await withTenant(db, tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM hms.patient_requests WHERE id = ${id}::uuid FOR UPDATE`;
      const r = await tx.patientRequest.findUnique({ where: { id } });
      if (!r) throw httpError(404, "Request not found");
      if (r.status !== "OPEN") throw httpError(409, r.status === "WITHDRAWN" ? "The patient took this request back" : "Someone has already answered this request");
      if (r.identityId === sub) throw httpError(403, "You cannot answer your own request");
      let linked: string | null = null;
      if (i.approve && r.kind === "FAMILY_LINK") {
        if (!i.patientId) throw httpError(400, "Choose the record of the family member");
        if (i.patientId === r.patientId) throw httpError(400, "That is the record of the person asking");
        if (!(await tx.patient.findFirst({ where: { id: i.patientId, ...inUse } }))) throw httpError(404, "Patient not found");
        if (!(await tx.familyLink.count({ where: { identityId: r.identityId, patientId: i.patientId, endedAt: null } }))) await tx.familyLink.create({ data: { tenantId, identityId: r.identityId, patientId: i.patientId, relation: r.relation!, via: "HOSPITAL", confirmedBy: sub } });
        linked = i.patientId;
      }
      if (i.approve && r.kind === "CLOSE_ACCOUNT") await leaveHospital(tx, { identityId: r.identityId, by: sub, reason: "App account closed" });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: i.approve ? "patient_request.done" : "patient_request.refuse", entity: "patient_request", entityId: id, meta: { kind: r.kind, patientId: r.patientId, ...(linked ? { linkedPatientId: linked } : {}) } } });
      return tx.patientRequest.update({ where: { id }, data: { status: i.approve ? "DONE" : "REFUSED", answer: i.answer || null, linkedPatientId: linked, decidedBy: sub, decidedAt: new Date() } });
    });
    if (i.approve && r.kind === "CLOSE_ACCOUNT") await closeAccount(r.identityId, tenantId);
    return { id: r.id, status: r.status };
  });

  /** Cuts the app off from this hospital. The medical record itself stays with the hospital. When no hospital is left, the sign-in is emptied too. */
  const closeAccount = async (identityId: string, tenantId: string) => {
    await db.patientLink.deleteMany({ where: { identityId, tenantId } });
    if (!(await db.patientLink.count({ where: { identityId } }))) await emptySignIn(db, identityId);
  };

  // Who can open this patient's records from the app, for the front desk to check and to end.
  app.get("/patients/:id/app-access", { preHandler: staffGuard("patients:write") }, async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const tenantId = staff(req).tid;
    const { p, family } = await withTenant(db, tenantId, async (tx) => ({ p: await tx.patient.findUnique({ where: { id }, select: { id: true } }), family: await tx.familyLink.findMany({ where: { patientId: id, endedAt: null }, orderBy: { createdAt: "asc" } }) }));
    if (!p) throw httpError(404, "Patient not found");
    const own = await db.patientLink.findMany({ where: { tenantId, patientId: id } });
    const who = await names([...own.map((o) => o.identityId), ...family.flatMap((f) => [f.identityId, f.confirmedBy])]);
    const line = (identityId: string) => ({ name: who.get(identityId)?.fullName ?? null, phone: who.get(identityId)?.phone ? mask("PHONE", who.get(identityId)!.phone!) : null });
    return { own: own.map((o) => ({ id: o.id, ...line(o.identityId), since: o.createdAt })), family: family.map((f) => ({ id: f.id, ...line(f.identityId), relation: f.relation, via: f.via, confirmedByName: who.get(f.confirmedBy ?? "")?.fullName ?? null, since: f.createdAt })) };
  });
  // The patient's own sign-in, for a lost phone or a number that has a new owner. With the number that is on the record they can sign in and connect again.
  app.delete("/patients/:id/app-access/own/:linkId", { config: { care: "always" }, preHandler: staffGuard("patients:write") }, async (req) => {
    const { id, linkId } = z.object({ id: uuid, linkId: uuid }).parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().min(3, "Say why").max(200) }).parse(req.body ?? {});
    const { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      if (!(await tx.patient.count({ where: { id } }))) throw httpError(404, "Patient not found");
      const link = await tx.patientLink.findFirst({ where: { id: linkId, tenantId, patientId: id } });
      if (!link || (await tx.patientLink.deleteMany({ where: { id: link.id } })).count === 0) throw httpError(404, "This access has already ended");
      // Family members are opened through the person's own place at the hospital, so that access ends with it.
      await leaveHospital(tx, { identityId: link.identityId, by: sub, reason });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "app_access.end", entity: "patient", entityId: id, meta: { reason, own: 1 } } });
      return { ended: true };
    });
  });
  app.delete("/patients/:id/app-access/:linkId", { config: { care: "always" }, preHandler: staffGuard("patients:write") }, async (req) => {
    const { id, linkId } = z.object({ id: uuid, linkId: uuid }).parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().min(3, "Say why").max(200) }).parse(req.body ?? {});
    const { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const r = await tx.familyLink.updateMany({ where: { id: linkId, patientId: id, endedAt: null }, data: { endedAt: new Date(), endedBy: sub, endedReason: reason } });
      if (r.count === 0) throw httpError(404, "This access has already ended");
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "family.end", entity: "patient", entityId: id, meta: { linkId, reason } } });
      return { ended: true };
    });
  });
}
