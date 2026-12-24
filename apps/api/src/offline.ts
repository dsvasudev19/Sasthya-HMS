import { createHash, randomBytes } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { can, hashToken } from "@hms/auth";
import { createPatientInput, posSaleInput, vitalsEntryInput } from "@hms/contracts";
import { withTenant, type OfflineComputer, type OfflineEntry, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { arrivalInput, arrive, takeFee } from "./arrivals";
import { buildAccess, hasPermission, inScope, need } from "./authz";
import { dueOn } from "./billing";
import { staff } from "./guards";
import { collided } from "./locks";
import { sell } from "./sales";
import { seal, unseal } from "./sealed";
import { limit, throttleKey } from "./throttle";
import { httpError, prefixOf } from "./util";
import { seeingPatients } from "./visits";
import { saveVitals } from "./vitals";

/**
 * Work entered at a computer during an internet cut (docs/OFFLINE.md). Every entry has an id of its own and goes through the same functions as the desk, the
 * nurse's screen and the counter: `arrive`, `saveVitals`, `sell`. The entry and what it makes are written in one transaction, so it takes effect once however
 * often it is sent. A rule that says no undoes only what the entry was making; the entry itself is kept for a person to decide about, never lost.
 */

// ───────────── what the hospital decides ─────────────
export interface OfflineSettings { on: boolean; /** How long a computer may go without contact before what it holds is wiped. */ hours: number }
const KEY = "offline";
export const offlineSettings = async (tx: TenantTx, tenantId: string): Promise<OfflineSettings> => ({ on: false, hours: 24, ...((await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: KEY } } }))?.value as Partial<OfflineSettings> | undefined) });
export async function saveOfflineSettings(tx: TenantTx, tenantId: string, s: OfflineSettings) {
  const value = { ...s };
  await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: KEY } }, update: { value }, create: { tenantId, key: KEY, value } });
}

// ───────────── the entries ─────────────
const id = z.string().uuid(), batchPick = z.object({ batchId: id, qty: z.number().int().min(1).max(10_000) });
/** `after` names the entry that registered or checked in the patient during the same cut. */
export const arrivalEntry = z.object({ kind: z.literal("ARRIVAL"), payload: z.object({ patient: createPatientInput.optional(), patientId: id.optional(), appointmentId: id.optional(), doctorId: id.nullable().optional(), reason: z.string().trim().max(300).optional(), payment: arrivalInput.shape.payment }) });
export const vitalsEntry = z.object({ kind: z.literal("VITALS"), payload: z.object({ appointmentId: id.optional(), after: id.optional(), vitals: vitalsEntryInput }) });
export const saleEntry = z.object({
  kind: z.literal("SALE"),
  payload: posSaleInput.omit({ items: true, consultationId: true, packageSaleId: true, discountApprovalId: true, customerGstin: true, customerState: true }).extend({
    after: id.optional(), shiftId: id, /** The person has the paper prescription in hand: asked for every scheduled medicine. */ prescriptionSeen: z.boolean().optional(),
    items: z.array(z.object({ medicineId: id, qty: z.number().int().min(1).max(10_000), pricePaise: z.number().int().min(0).max(100_000_000), gstPercent: z.number().min(0).max(100), taxCategory: z.string().max(20), batches: z.array(batchPick).min(1).max(20) }).refine((i) => i.batches.reduce((n, b) => n + b.qty, 0) === i.qty, "The batches do not add up to the quantity"))
      .min(1).max(60).refine((l) => new Set(l.map((i) => i.medicineId)).size === l.length, "The same medicine is there twice"),
  }),
});
const body = z.discriminatedUnion("kind", [arrivalEntry, vitalsEntry, saleEntry]);
export const envelope = z.object({ clientId: id.transform((v) => v.toLowerCase()), kind: z.enum(["ARRIVAL", "VITALS", "SALE"]), localNo: z.string().regex(/^OFF-[\w]{1,8}-\d{1,8}$/), capturedAt: z.coerce.date(), payload: z.record(z.string(), z.unknown()) });
export type Envelope = z.infer<typeof envelope>;

/** What a person may decide about an entry that could not go in as it was. They add up: one answer may bring up the next question. */
export const choicesInput = z.object({
  /** ARRIVAL: this is that patient already. SALE: it was for that patient. */ patientId: id.optional(), /** ARRIVAL: somebody else with a similar name. */ notDuplicate: z.literal(true).optional(),
  /** This is that visit already. */ appointmentId: id.optional(), another: z.literal(true).optional(), /** Null: whichever doctor is free. */ doctorId: id.nullable().optional(),
  /** What was charged and paid stands. */ asCharged: z.literal(true).optional(), drawer: z.enum(["NONE", "OPEN"]).optional(), safetyReason: z.string().trim().min(10, "Write a reason of at least ten letters").max(500).optional(),
  replaceNewer: z.literal(true).optional(), late: z.literal(true).optional(),
}).strict();
export type Choices = z.infer<typeof choicesInput>;
/** These settle money or stock, so they take the right to settle. The rest is about who the patient was, which the person who was there knows best. */
export const NEEDS_RIGHT: (keyof Choices)[] = ["asCharged", "drawer"];

const canonical = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object" ? `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}` : JSON.stringify(v ?? null);
const printOf = (e: Envelope) => createHash("sha256").update(canonical({ kind: e.kind, localNo: e.localNo, at: e.capturedAt.toISOString(), payload: e.payload })).digest("hex");

interface Outcome { status: "DONE" | "LOOK" | "HELD"; reason?: string; message?: string; detail?: Record<string, unknown>; patientId?: string | null; appointmentId?: string | null; invoiceId?: string | null; dispenseId?: string | null }
const held = (reason: string, message: string, detail?: Record<string, unknown>): Outcome => ({ status: "HELD", reason, message, detail });

/** The same request, looked at from the branch the entry belongs to: whoever settles it may have another branch open. Null when they do not work there. */
function inBranch(req: FastifyRequest, branchId: string): FastifyRequest | null {
  const a = req.access!, b = a.allowed.find((x) => x.id === branchId);
  return b ? (Object.create(req, { access: { value: { ...a, branchId: b.id, branchCode: b.code, branchIds: [b.id], viewingAll: false } } }) as FastifyRequest) : null;
}

type Kept = Pick<OfflineEntry, "clientId" | "kind" | "localNo" | "capturedAt" | "actorId" | "branchId">;
/** Makes the visit, the readings or the sale. Throws what the ordinary functions throw. */
async function make(db: PrismaClient, tx: TenantTx, req: FastifyRequest, tenantId: string, e: Kept & { payload: unknown }, c: Choices): Promise<Outcome> {
  const parsed = body.safeParse({ kind: e.kind, payload: e.payload });
  if (!parsed.success) return held("UNREADABLE", "This entry could not be read. Enter it by hand from what is shown here.", { problems: parsed.error.issues.slice(0, 5).map((i) => i.message) });
  // A clock that runs a little ahead must not date a visit in the future.
  const now = new Date(), at = e.capturedAt > now ? now : e.capturedAt, provisional = { no: e.localNo, at }, by = e.actorId, prefix = await prefixOf(db, tenantId), p = parsed.data;
  /** Records that were joined since: the one that is in use. */
  const current = async (patientId: string) => (await tx.patient.findUnique({ where: { id: patientId }, select: { mergedIntoId: true } }))?.mergedIntoId ?? patientId;
  const before = async (clientId: string) => {
    const first = await tx.offlineEntry.findUnique({ where: { tenantId_clientId: { tenantId, clientId } } });
    if (first && (first.status === "DONE" || first.status === "LOOK")) return first;
    throw httpError(409, first?.status === "DISMISSED" ? "The arrival it belongs to was set aside. Say which visit or patient this is for." : `It belongs to a patient from the same cut who has to be sorted out first${first ? ` (${first.localNo})` : ""}.`, { code: first?.status === "DISMISSED" ? "FIRST_SET_ASIDE" : "WAITS", for: clientId, localNo: first?.localNo });
  };

  if (p.kind === "ARRIVAL") {
    const i = p.payload, branch = req.access!.allowed.find((b) => b.id === req.access!.branchId)!, doctorId = c.doctorId !== undefined ? c.doctorId : i.doctorId;
    await need(req, "appointments:write");
    if (i.patient && !c.patientId) await need(req, "patients:write");
    if (i.payment) await need(req, "billing:write", { amountPaise: i.payment.amountPaise });
    const visit = c.appointmentId ?? i.appointmentId, opened = visit ? await tx.appointment.findFirst({ where: { id: visit, ...inScope(req) }, include: { invoice: true } }) : null;
    if (doctorId && !(await seeingPatients(db, tenantId)).some((d) => d.id === doctorId)) throw httpError(409, "The doctor chosen in the cut does not see patients any more. Choose who should.", { code: "DOCTOR_GONE" });
    if (c.appointmentId && opened && opened.status !== "SCHEDULED") {
      // Somebody checked this patient in elsewhere. It is one visit: only the money taken here still has to go onto it.
      if (opened.status === "CANCELLED" || opened.status === "NO_SHOW") throw httpError(409, "That visit is closed. Choose another one.", { code: "ALREADY" });
      await tx.appointment.updateMany({ where: { id: opened.id, provisionalNo: null }, data: { provisionalNo: e.localNo } });
      if (i.payment) await takeFee(tx, { tenantId, by, provisional, payment: i.payment, invoiceId: opened.invoice?.id ?? null, due: opened.invoice ? dueOn(opened.invoice) : 0, patientId: opened.patientId, branchId: opened.branchId, paidStands: c.asCharged });
      return { status: "DONE", patientId: opened.patientId, appointmentId: opened.id, invoiceId: opened.invoice?.id };
    }
    const patientId = c.patientId ?? i.patientId;
    const r = await arrive(tx, req, { another: !!c.another, reason: i.reason, payment: i.payment, doctorId: doctorId ?? null, ...(visit ? { appointmentId: visit } : patientId ? { patientId: await current(patientId) } : { patient: { ...i.patient!, notDuplicate: !!c.notDuplicate } }) }, { tenantId, by, prefix, branch, provisional, paidStands: c.asCharged });
    const a = await tx.appointment.findUniqueOrThrow({ where: { id: r.appointment.id }, select: { patientId: true, invoice: { select: { id: true, payments: { select: { businessDate: true } } } } } });
    return { status: "DONE", patientId: a.patientId, appointmentId: r.appointment.id, invoiceId: a.invoice?.id, detail: countedOn(at, a.invoice?.payments) };
  }

  if (p.kind === "VITALS") {
    await need(req, "vitals:write");
    const { recordedAt: _, replaceNewer: __, ...vitals } = p.payload.vitals, visitId = c.appointmentId ?? p.payload.appointmentId ?? (await before(p.payload.after!)).appointmentId!;
    const note = await saveVitals(tx, { tenantId, visitId, branchIds: [e.branchId], vitals, at, replaceNewer: c.replaceNewer, late: c.late, by });
    return { status: "DONE", patientId: note.patientId, appointmentId: visitId };
  }

  await need(req, "pharmacy:pos");
  const { after, shiftId, prescriptionSeen: _, items, ...sale } = p.payload, given = c.patientId ?? sale.patientId ?? (after ? (await before(after)).patientId! : undefined);
  const r = await sell(tx, req, { ...sale, patientId: given && (await current(given)), items: items.map(({ medicineId, qty }) => ({ medicineId, qty })) }, { tenantId, prefix, by, sold: { provisional, items, shiftId, drawer: c.drawer, priceStands: c.asCharged, safetyReason: c.safetyReason } });
  const paid = await tx.payment.findMany({ where: { invoiceId: r.invoice.id }, select: { businessDate: true } });
  const made = { patientId: r.invoice.patientId, invoiceId: r.invoice.id, dispenseId: r.saleId, detail: { ...countedOn(at, paid), ...(r.shortages.length ? { shortages: r.shortages } : {}) } };
  return r.shortages.length ? { status: "LOOK", reason: "SHORTAGE", message: `The count was short: ${r.shortages.map((s) => `${s.medicine}, batch ${s.batchNo}, by ${s.short}`).join("; ")}. The sale stands. Count the shelf and correct the stock.`, ...made } : { status: "DONE", ...made };
}
/** Said when a day was closed in between and the money went to the next open one. */
const countedOn = (at: Date, payments: { businessDate: Date }[] | undefined) => {
  const day = new Date(at.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10), on = payments?.[0]?.businessDate.toISOString().slice(0, 10);
  return on && on !== day ? { countedOn: on } : {};
};

/** Tries it, and takes back only what it was making when a rule says no. Anything that is not a rule (the database, a crash) goes up, and nothing is kept: the computer sends it again. */
async function attempt(db: PrismaClient, tx: TenantTx, req: FastifyRequest, tenantId: string, e: Kept & { payload: unknown }, c: Choices): Promise<Outcome> {
  const there = inBranch(req, e.branchId);
  if (!there) return held("PERMISSION", "This person does not work in that branch any more.");
  await tx.$executeRaw`SAVEPOINT entry`;
  try {
    const r = await make(db, tx, there, tenantId, e, c);
    await tx.$executeRaw`RELEASE SAVEPOINT entry`;
    return r;
  } catch (x) {
    const { statusCode, extra, message } = x as { statusCode?: number; extra?: Record<string, unknown>; message: string };
    if (!statusCode || statusCode >= 500 || collided(x)) throw x;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT entry`;
    const { code, ...detail } = extra ?? {};
    return held(typeof code === "string" ? code : "REFUSED", message, detail);
  }
}
const json = (v: unknown) => (v === undefined || v === null ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue));
const rowOf = (o: Outcome) => ({ status: o.status, reason: o.reason ?? null, message: o.message ?? null, detail: json(o.detail) ?? {}, ...(o.status === "HELD" ? {} : { patientId: o.patientId ?? null, appointmentId: o.appointmentId ?? null, invoiceId: o.invoiceId ?? null, dispenseId: o.dispenseId ?? null }) });
const holdEntry = (tx: TenantTx, tenantId: string, clientId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`offline:${tenantId}:${clientId}`}, 0))`;
async function again<T>(fn: () => Promise<T>): Promise<T> { for (let left = 3; ; left--) { try { return await fn(); } catch (e) { if (left === 0 || !collided(e)) throw e; } } }

/** One entry from the person who made it, signed in. Sent again, it answers with what became of it. */
export const takeEntry = (db: PrismaClient, req: FastifyRequest, computer: OfflineComputer, e: Envelope) => again(() => withTenant(db, computer.tenantId, async (tx) => {
  const { sub: actorId } = staff(req), tenantId = computer.tenantId, fingerprint = printOf(e);
  await holdEntry(tx, tenantId, e.clientId);
  const first = await tx.offlineEntry.findUnique({ where: { tenantId_clientId: { tenantId, clientId: e.clientId } }, include: shown });
  if (first) {
    if (first.fingerprint !== fingerprint || first.actorId !== actorId) throw httpError(422, "This entry was already used for something else.", { code: "KEY_REUSED" });
    return first;
  }
  const kept = { ...e, actorId, branchId: computer.branchId };
  const out = computer.endedAt ? held("COMPUTER_ENDED", "This computer was taken off the list before these records arrived.") : await attempt(db, tx, req, tenantId, kept, {});
  return tx.offlineEntry.create({ data: { tenantId, clientId: e.clientId, computerId: computer.id, branchId: computer.branchId, actorId, kind: e.kind, localNo: e.localNo, capturedAt: e.capturedAt, payload: json(e.payload)!, fingerprint, ...rowOf(out) }, include: shown });
}, { timeout: 30_000, maxWait: 10_000 }));

/** What goes with an entry on the screens. */
export const shown = {
  computer: { select: { code: true, label: true } }, patient: { select: { id: true, fullName: true, patientNo: true } }, appointment: { select: { id: true, tokenNo: true } }, invoice: { select: { id: true, invoiceNo: true, totalPaise: true, paidPaise: true } },
} satisfies Prisma.OfflineEntryInclude;

/** The request as if the person who made the entry sent it, with the rights they have today. Null when they have left: then somebody decides. */
async function asActor(db: PrismaClient, req: FastifyRequest, tenantId: string, actorId: string): Promise<FastifyRequest | null> {
  const roles = (await db.tenantMembership.findMany({ where: { tenantId, identityId: actorId, pausedAt: null }, select: { role: true } })).map((r) => r.role);
  if (!roles.length) return null;
  const user = { kind: "staff" as const, sub: actorId, tid: tenantId, role: roles[0]!, roles };
  return Object.create(req, { user: { value: user }, access: { value: await buildAccess(user, undefined) } }) as FastifyRequest;
}

/** Somebody decided about an entry that is held. What it was waiting for may now be there for others of the same cut, so those are tried
 * again too, as the people who entered them: the nurse's readings do not need the right to take readings from whoever sorted out the arrival. */
export async function settleEntry(db: PrismaClient, req: FastifyRequest, entryId: string, what: { do: "APPLY"; choices: Choices } | { do: "DISMISS"; note: string } | { do: "SEEN"; note?: string }) {
  const { tid: tenantId, sub: me } = staff(req), settler = hasPermission(req, "offline:settle");
  const run = (one: string, w: typeof what, follow: FastifyRequest | null) => again(() => withTenant(db, tenantId, async (tx) => {
    const seen = await tx.offlineEntry.findFirst({ where: { id: one, branchId: { in: req.access!.allowed.map((b) => b.id) }, ...(settler || follow ? {} : { actorId: me }) }, select: { clientId: true } });
    if (!seen) throw httpError(404, "Record not found");
    await holdEntry(tx, tenantId, seen.clientId);
    const e = await tx.offlineEntry.findUniqueOrThrow({ where: { id: one } }), done = { settledBy: me, settledAt: new Date() };
    if (e.status !== (w.do === "SEEN" ? "LOOK" : "HELD")) throw httpError(409, "Somebody has already settled this record.", { code: "ALREADY" });
    if (w.do !== "APPLY" && !settler) throw httpError(403, "Ask somebody who settles these records.", { code: "PERMISSION" });
    let data: Prisma.OfflineEntryUncheckedUpdateInput;
    if (w.do === "SEEN") data = { status: "DONE", settledNote: w.note ?? null, ...done };
    else if (w.do === "DISMISS") data = { status: "DISMISSED", settledNote: w.note, ...done };
    else {
      if (!settler && NEEDS_RIGHT.some((k) => w.choices[k] !== undefined)) throw httpError(403, "This is about money that was taken. Ask somebody who settles these records.", { code: "PERMISSION" });
      const choices = { ...((e.choices as Choices | null) ?? {}), ...w.choices }, out = await attempt(db, tx, follow ?? req, tenantId, e, choices);
      data = { ...rowOf(out), choices, ...(out.status === "HELD" || follow ? {} : done) };
    }
    const row = await tx.offlineEntry.update({ where: { id: one }, data, include: shown });
    if (!follow) await tx.auditLog.create({ data: { tenantId, actorIdentityId: me, action: `offline.${w.do.toLowerCase()}`, entity: "offline_entry", entityId: one, meta: json({ localNo: e.localNo, status: row.status, ...(w.do === "APPLY" ? { choices: w.choices } : { note: w.note }) }) } });
    return row;
  }, { timeout: 30_000, maxWait: 10_000 }));
  const row = await run(entryId, what, null);
  if (row.status !== "HELD") for (const w of await withTenant(db, tenantId, (tx) => tx.offlineEntry.findMany({ where: { status: "HELD", reason: "WAITS", detail: { path: ["for"], equals: row.clientId } }, orderBy: [{ capturedAt: "asc" }, { id: "asc" }], select: { id: true, actorId: true } }))) { const them = await asActor(db, req, tenantId, w.actorId); if (them) await run(w.id, { do: "APPLY", choices: {} }, them); }
  return row;
}

// ───────────── the computer itself ─────────────
export const newComputerKey = () => randomBytes(32).toString("base64url");
export const findComputer = async (tx: TenantTx, tenantId: string, key: string) => tx.offlineComputer.findUnique({ where: { tenantId_keyHash: { tenantId, keyHash: hashToken(key) } } });

/** `Authorization: Device <hospital>.<key>`. Opens nothing of the hospital: it says whether the computer may keep what it holds, and takes sealed records in. */
export async function computerAtDoor(db: PrismaClient, req: FastifyRequest): Promise<OfflineComputer> {
  const m = /^Device ([0-9a-f-]{36})\.([\w-]{20,100})$/i.exec(req.headers.authorization ?? ""), tenantId = id.safeParse(m?.[1]).data?.toLowerCase();
  const c = tenantId && (await db.tenant.count({ where: { id: tenantId } })) ? await withTenant(db, tenantId, (tx) => findComputer(tx, tenantId, m![2]!)) : null;
  if (!c) { await limit(db, throttleKey("offline-key", req.ip), { max: 30, windowS: 600, blockS: 600 }); throw httpError(401, "This computer is not known"); }
  await limit(db, throttleKey("offline-computer", c.id), { max: 120, windowS: 60, blockS: 60 }, "Too many messages");
  return c;
}

/** Sign-ins that somebody ended on purpose. A screen that was locked, left idle or signed out is not one of them: that computer looks after its own store. */
const TAKEN_AWAY = ["removed", "paused", "password_changed", "second_step_reset", "operator", "replayed", "contact_changed", "ended_by_person"];
/** Whether this person may still keep a store on that computer. */
export async function mayKeep(db: PrismaClient, tenantId: string, p: { identityId: string; sessionId: string | null }): Promise<boolean> {
  const roles = await db.tenantMembership.findMany({ where: { tenantId, identityId: p.identityId, pausedAt: null }, select: { role: true } });
  if (!roles.length) return false;
  const s = p.sessionId ? await db.session.findUnique({ where: { id: p.sessionId }, select: { endedReason: true } }) : null;
  if (s?.endedReason && TAKEN_AWAY.includes(s.endedReason)) return false;
  const all = roles.map((r) => r.role);
  try { return can((await buildAccess({ kind: "staff", sub: p.identityId, tid: tenantId, role: all[0]!, roles: all }, undefined)).permissions, "offline:use"); } catch { return false; }
}

/** The key that seals one person's store on one computer. Made once, and kept, so that nothing they left there is ever unreadable. */
export async function personKey(tx: TenantTx, secret: string, o: { tenantId: string; computerId: string; identityId: string; sessionId?: string }): Promise<{ key: string; lastFilledAt: Date | null }> {
  await tx.$executeRaw`INSERT INTO hms.offline_people (id, tenant_id, computer_id, identity_id, sealed_key) VALUES (gen_random_uuid(), ${o.tenantId}::uuid, ${o.computerId}::uuid, ${o.identityId}::uuid, ${seal(secret, "offline-store", randomBytes(32).toString("base64"))}) ON CONFLICT (tenant_id, computer_id, identity_id) DO NOTHING`;
  const where = { tenantId_computerId_identityId: { tenantId: o.tenantId, computerId: o.computerId, identityId: o.identityId } }, p = await tx.offlinePerson.findUniqueOrThrow({ where });
  await tx.offlinePerson.update({ where, data: { sessionId: o.sessionId ?? null, lastFilledAt: new Date() } });
  return { key: unseal(secret, "offline-store", p.sealedKey), lastFilledAt: p.lastFilledAt };
}

/** Sealed records from the computer when the person who made them cannot send them: they left, the computer was taken off the list, or somebody else works there now. */
export async function deposit(db: PrismaClient, secret: string, computer: OfflineComputer, sealed: { clientId: string; personId: string; iv: string; data: string }[]) {
  const { webcrypto } = await import("node:crypto"), tenantId = computer.tenantId, taken: string[] = [], refused: string[] = [];
  const people = new Map((await withTenant(db, tenantId, (tx) => tx.offlinePerson.findMany({ where: { computerId: computer.id } }))).map((p) => [p.identityId, p]));
  for (const s of sealed) {
    const p = people.get(s.personId);
    let e: Envelope;
    try {
      const key = await webcrypto.subtle.importKey("raw", Buffer.from(unseal(secret, "offline-store", p!.sealedKey), "base64"), "AES-GCM", false, ["decrypt"]);
      e = envelope.parse(JSON.parse(Buffer.from(await webcrypto.subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(s.iv, "base64"), additionalData: Buffer.from(s.clientId) }, key, Buffer.from(s.data, "base64"))).toString("utf8")));
      if (e.clientId !== s.clientId.toLowerCase()) throw new Error("another entry");
    } catch { refused.push(s.clientId); continue; }
    const why = computer.endedAt ? held("COMPUTER_ENDED", "The computer was taken off the list before these records arrived.") : (await mayKeep(db, tenantId, p!)) ? held("PERSON_AWAY", "The person who entered this has not signed in there again. Check it and let it go in.") : held("PERSON_GONE", "The person who entered this does not work here any more. Check it and let it go in.");
    await withTenant(db, tenantId, async (tx) => {
      await holdEntry(tx, tenantId, e.clientId);
      if (await tx.offlineEntry.count({ where: { clientId: e.clientId } })) return;
      await tx.offlineEntry.create({ data: { tenantId, clientId: e.clientId, computerId: computer.id, branchId: computer.branchId, actorId: p!.identityId, kind: e.kind, localNo: e.localNo, capturedAt: e.capturedAt, payload: json(e.payload)!, fingerprint: printOf(e), ...rowOf(why) } });
    });
    taken.push(s.clientId);
  }
  return { taken, refused };
}
