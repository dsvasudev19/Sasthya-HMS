import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { labAckInput, labPhoneInput } from "@hms/contracts";
import { withTenant, type PrismaClient, type Prisma, type TenantTx } from "@hms/db";
import { getLabSettings } from "@hms/db/lab";
import { staff, staffGuard } from "../guards";
import { ALL_OPEN, alertScope, canAcknowledge, canRecordCall, findAlerts, isEscalated, presentAlerts } from "../labAlerts";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const DAY = 86_400_000;

/**
 * Critical results and corrected results, until someone has dealt with them. Kept apart from the rest of the laboratory so that an
 * alert already raised can still be seen and closed if the laboratory module is later switched off.
 */
export default async function labAlertRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.get("/lab/alerts", { preHandler: staffGuard("clinical:read", "lab:write", "lab:verify") }, async (req) => {
    const q = z.object({ view: z.enum(["open", "recent"]).default("open"), mine: z.enum(["true", "false"]).optional(), patientId: z.string().uuid().optional() }).parse(req.query);
    const me = staff(req).sub;
    // "recent" keeps closed alerts in sight for a week, so a doctor also sees one that was corrected before they opened it.
    const and: Prisma.LabResultAlertWhereInput[] = [
      alertScope(req),
      q.view === "open" ? { status: "OPEN" } : { OR: [{ status: "OPEN" }, { raisedAt: { gte: new Date(Date.now() - 7 * DAY) } }] },
      ...(q.mine === "true" ? [{ OR: [{ doctorId: me }, { admissionDoctorId: me }] }] : []),
      ...(q.patientId ? [{ patientId: q.patientId }] : []),
    ];
    return withTenant(db, staff(req).tid, async (tx) => presentAlerts(db, tx, req, await findAlerts(tx, { AND: and }, q.view === "open" ? ALL_OPEN : 100)));
  });

  /** Closes an open alert exactly once. The second of two people is told who got there first. */
  const close = async (tx: TenantTx, req: FastifyRequest, id: string, data: Prisma.LabResultAlertUncheckedUpdateManyInput, action: string) => {
    const tenantId = staff(req).tid;
    const minutes = (await getLabSettings(tx, tenantId)).criticalEscalateMinutes;
    const now = new Date();
    const before = await tx.labResultAlert.findUniqueOrThrow({ where: { id } });
    const late = isEscalated(before, minutes, now) && !before.escalatedAt;
    const done = await tx.labResultAlert.updateMany({ where: { id, status: "OPEN" }, data: { status: "ACKNOWLEDGED", acknowledgedBy: staff(req).sub, acknowledgedAt: now, ...(late ? { escalatedAt: now } : {}), ...data } });
    const [row] = await findAlerts(tx, { id });
    if (done.count === 0) {
      const [shown] = await presentAlerts(db, tx, req, [row!]);
      throw httpError(409, row!.status === "SUPERSEDED" ? "This result has been corrected since. Open the list again to see the new value." : `${shown!.acknowledged?.byName ?? "Someone"} has already acknowledged this.`, { code: "ALERT_CLOSED" });
    }
    await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action, entity: "lab_alert", entityId: id, meta: { orderId: row!.orderId, via: String(data.ackVia) } } });
    return (await presentAlerts(db, tx, req, [row!]))[0]!;
  };
  const load = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const [a] = await findAlerts(tx, { AND: [{ id }, alertScope(req)] });
    if (!a) throw httpError(404, "Alert not found");
    return a;
  };

  app.post("/lab/alerts/:id/acknowledge", { config: { care: "always" }, preHandler: staffGuard("clinical:read", "lab:write", "lab:verify") }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const a = await load(tx, req, id);
      if (!canAcknowledge(req, a)) throw httpError(403, "Only a doctor or a laboratory supervisor can acknowledge this. The laboratory can record a phone call instead.");
      const { action } = labAckInput.parse(req.body);
      return close(tx, req, id, { ackVia: "SCREEN", actionTaken: action }, "lab.alert_acknowledged");
    });
  });

  // The laboratory rang someone, who read the value back. The name is whoever was told: a ward sister or the doctor on call may have no account here.
  app.post("/lab/alerts/:id/phone", { config: { care: "always" }, preHandler: staffGuard("clinical:read", "lab:write", "lab:verify") }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const a = await load(tx, req, id);
      if (!canRecordCall(req)) throw httpError(403, "Only the laboratory can record a call");
      const i = labPhoneInput.parse(req.body);
      if (!i.readBack) throw httpError(400, "Ask them to read the value back before you record the call");
      if (i.informedAt.getTime() > Date.now() + 60_000) throw httpError(400, "The call cannot be in the future");
      // The call may come before the value is typed in, but not before there was a sample to test.
      if (a.order.collectedAt && i.informedAt.getTime() < a.order.collectedAt.getTime() - 60_000) throw httpError(400, "The call cannot be earlier than the sample");
      return close(tx, req, id, { ackVia: "PHONE", informedName: i.informedName, informedAt: i.informedAt, actionTaken: i.note || "Told by phone; value read back" }, "lab.alert_phoned");
    });
  });
}
