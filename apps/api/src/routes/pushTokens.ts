import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { PrismaClient } from "@hms/db";
import { patientGuard, staffGuard } from "../guards";
import { httpError } from "../util";

const token = z.string().trim().regex(/^Expo(nent)?PushToken\[[\w-]{8,100}\]$/, "This is not an Expo push token");
const mine = (req: FastifyRequest) => req.user as { sub: string; sid?: string };

/**
 * The address of the app on this phone, sent after each sign-in. It belongs to the person signed in now and to this sign-in: signing out, being
 * removed or an ended session stops notifications to the phone at once, and the next person to sign in on a shared phone takes it over.
 */
export default async function pushTokenRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const everyone = staffGuard();
  /** Staff and patients use the same address; each app may only register for its own kind of sign-in. */
  const either = async (req: FastifyRequest, reply: FastifyReply) => ((req.body as { app?: unknown } | null)?.app === "patient" ? patientGuard(req, reply) : everyone(req, reply));

  app.post("/push-tokens", { config: { care: "account" }, preHandler: either }, async (req, reply) => {
    const i = z.object({ token, app: z.enum(["staff", "patient"]), deviceId: z.string().trim().min(4).max(100) }).parse(req.body);
    const { sub: identityId, sid } = mine(req);
    if (!sid) throw httpError(409, "Sign in again to get notifications");
    const now = new Date();
    await db.$transaction([
      db.pushToken.deleteMany({ where: { identityId, app: i.app, deviceId: i.deviceId, NOT: { token: i.token } } }), // the same phone with a new address
      db.pushToken.upsert({ where: { token: i.token }, create: { token: i.token, app: i.app, deviceId: i.deviceId, identityId, sessionId: sid }, update: { app: i.app, deviceId: i.deviceId, identityId, sessionId: sid, lastSeenAt: now } }),
    ]);
    // A person has a few phones, not dozens: the ones unused longest are let go.
    const extra = await db.pushToken.findMany({ where: { identityId, app: i.app }, orderBy: { lastSeenAt: "desc" }, skip: 10, select: { id: true } });
    if (extra.length) await db.pushToken.deleteMany({ where: { id: { in: extra.map((x) => x.id) } } });
    return reply.code(201).send({ registered: true });
  });

  // Stops notifications on this phone while staying signed in. With neither field, on the phone this sign-in belongs to.
  app.delete("/push-tokens", { config: { care: "account" }, preHandler: either }, async (req) => {
    const i = z.object({ token: token.optional(), deviceId: z.string().trim().min(4).max(100).optional(), app: z.enum(["staff", "patient"]).optional() }).parse(req.body ?? {});
    const { sub: identityId, sid } = mine(req);
    const r = await db.pushToken.deleteMany({ where: { identityId, ...(i.app ? { app: i.app } : {}), ...(i.token ? { token: i.token } : i.deviceId ? { deviceId: i.deviceId } : { sessionId: sid }) } });
    return { removed: r.count };
  });
}
