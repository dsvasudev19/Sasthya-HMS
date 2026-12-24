import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { istDate, strikeOut, surgeryItemInput, surgerySetInput } from "@hms/contracts";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { inScope } from "../authz";
import { addCharges, moveToAdmission, openStay, priceLines } from "../charges";
import { whileOn } from "../care";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { once } from "../idempotency";
import { noteView } from "../patients";
import { audit, codeOf, dayOf, idParam, namesOf, sendCsv, stamp, toDate } from "../plant";
import { lockSet, useOn } from "../sterile";
import { httpError } from "../util";

/** What an operation used: the sterile sets opened for it, its consumables, and its implants, which can be traced from a lot number back to the patients. */
export default async function surgerySupplyRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "cssd");
  const see = { preHandler: [gate, staffGuard("cssd:read", "cssd:use", "ot:read")] }, use = { preHandler: [gate, staffGuard("cssd:use")] };
  const operation = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const s = await tx.surgery.findFirst({ where: { id, ...inScope(req) }, include: { theatre: { select: { name: true } } } });
    if (!s) throw httpError(404, "Surgery not found");
    return s;
  };
  const supplies = async (tx: TenantTx, surgeryId: string) => {
    const [sets, items] = await Promise.all([
      tx.sterileIssue.findMany({ where: { surgeryId }, include: { set: { select: { setNo: true, name: true } }, pack: { select: { contents: true, sterileUntil: true, status: true, cycle: { select: { id: true, cycleNo: true, status: true, biological: true } } } } }, orderBy: { linkedAt: "asc" } }),
      tx.surgeryItem.findMany({ where: { surgeryId }, orderBy: { createdAt: "asc" } }),
    ]);
    const who = await namesOf(db, items.flatMap((i) => [i.recordedBy, i.voidedBy]));
    return { sets: sets.map((i) => ({ id: i.id, setNo: i.set.setNo, name: i.set.name, contents: i.pack.contents, sterileUntil: dayOf(i.pack.sterileUntil), cycle: i.pack.cycle, recalled: i.pack.status === "RECALLED" || i.pack.cycle.status === "FAILED", warning: i.warning, linkedAt: i.linkedAt })), items: items.map((i) => ({ ...i, expiresOn: dayOf(i.expiresOn), recordedByName: who.get(i.recordedBy) ?? null })) };
  };

  app.get("/cssd/surgeries/:id", see, async (req) => { const { id } = idParam.parse(req.params); return withTenant(db, staff(req).tid, async (tx) => { await operation(tx, req, id); return supplies(tx, id); }); });
  app.post("/cssd/surgeries/:id/sets", { ...use, config: { care: whileOn("cssd") } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = surgerySetInput.parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const s = await operation(tx, req, id);
      if (!["SCHEDULED", "IN_PROGRESS", "COMPLETED"].includes(s.status)) throw httpError(409, "This operation did not take place");
      await useOn(tx, req, await lockSet(tx, { setNo: codeOf(i.code) }, [s.branchId]), { id, theatre: s.theatre.name }, i.warning);
      return supplies(tx, id);
    }));
  });
  /** Written as it is used. With an item from the price list it also goes on the operation's charges, at the list price, exactly as if it had been added there. */
  app.post("/cssd/surgeries/:id/items", { ...use, config: { care: whileOn("cssd") } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = surgeryItemInput.parse(req.body);
    return once(db, req, reply, 201, async (tx) => {
      const s = await operation(tx, req, id);
      if (!["IN_PROGRESS", "COMPLETED"].includes(s.status)) throw httpError(409, "Start the surgery before adding what was used");
      const usedOn = istDate(s.startedAt ?? s.scheduledStart);
      if (i.expiresOn && i.expiresOn < usedOn) throw httpError(409, `${i.name} expired on ${i.expiresOn}. Check the label.`, { code: "ITEM_EXPIRED" });
      // One serial number is one implant: the same one in two patients means that one of the two labels was read wrongly.
      if (i.kind === "IMPLANT" && i.serialNo) {
        const twin = await tx.surgeryItem.findFirst({ where: { kind: "IMPLANT", serialNo: { equals: i.serialNo, mode: "insensitive" }, name: { equals: i.name, mode: "insensitive" }, voidedAt: null } });
        if (twin) throw httpError(409, "An implant with that serial number is already recorded. Check the label.", { code: "SERIAL_USED" });
      }
      const { tid: tenantId, sub } = staff(req);
      const row = await tx.surgeryItem.create({ data: { tenantId, branchId: s.branchId, surgeryId: id, patientId: s.patientId, ...i, expiresOn: toDate(i.expiresOn), recordedBy: sub } });
      if (i.feeItemId) {
        const [line] = await priceLines(tx, req, [{ feeItemId: i.feeItemId, quantity: i.quantity }]);
        const source = { kind: "OT" as const, id };
        // One line per price-list item: a second implant of the same kind makes it two of them.
        const more = await tx.careCharge.updateMany({ where: { surgeryId: id, feeItemId: i.feeItemId, status: "PENDING" }, data: { quantity: { increment: i.quantity } } });
        if (more.count === 0) await addCharges(tx, req, source, s.branchId, [line!]);
        const stay = await openStay(tx, s.patientId);
        if (stay && (!s.admissionId || s.admissionId === stay.id)) await moveToAdmission(tx, req, source, stay.id);
      }
      await audit(tx, req, "surgery_item.add", "surgery", id, { itemId: row.id, kind: i.kind, name: i.name, lotNo: i.lotNo, serialNo: i.serialNo, charged: !!i.feeItemId });
      return supplies(tx, id);
    });
  });
  /** A wrong entry is struck out and stays readable. Its charge is money, so that is left to the billing desk. */
  app.post("/cssd/items/:id/strike-out", { ...use, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = strikeOut.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const i = await tx.surgeryItem.findFirst({ where: { id, ...inScope(req) } });
      if (!i) throw httpError(404, "Item not found");
      if ((await tx.surgeryItem.updateMany({ where: { id, voidedAt: null }, data: { voidedAt: new Date(), voidedBy: staff(req).sub, voidReason: reason } })).count === 0) throw httpError(409, "This was already struck out");
      await audit(tx, req, "surgery_item.strike_out", "surgery", i.surgeryId, { itemId: id, reason });
      return { ...(await supplies(tx, i.surgeryId)), chargeStays: !!i.feeItemId };
    });
  });

  /** A maker recalls a lot: who has it. Also finds a serial number or a UDI. Names are for people who work with patients' records. */
  const traceQuery = z.object({ q: z.string().trim().min(3, "Type at least three characters of the lot, serial number or UDI").max(200) });
  const trace = async (req: FastifyRequest, q: string) => {
    const rows = await withTenant(db, staff(req).tid, async (tx) => {
      const part = { contains: q, mode: "insensitive" as const };
      await noteView(tx, req, "surgery_item.trace", "surgery_item", codeOf(q).slice(0, 60));
      return tx.surgeryItem.findMany({ where: { ...inScope(req), voidedAt: null, OR: [{ lotNo: part }, { serialNo: part }, { udi: part }] }, include: { patient: { select: { id: true, fullName: true, patientNo: true, phone: true } }, surgery: { select: { id: true, procedure: true, scheduledStart: true, startedAt: true, surgeonId: true } } }, orderBy: { createdAt: "desc" }, take: 1000 });
    });
    const who = await namesOf(db, rows.map((r) => r.surgery.surgeonId));
    return rows.map((r) => ({ ...r, expiresOn: dayOf(r.expiresOn), surgeon: who.get(r.surgery.surgeonId) ?? null }));
  };
  const names = { preHandler: [gate, staffGuard("cssd:read", "cssd:use"), staffGuard("patients:read")] };
  app.get("/cssd/trace", names, async (req) => trace(req, traceQuery.parse(req.query).q));
  app.get("/cssd/trace.csv", names, async (req, reply) => {
    const { q } = traceQuery.parse(req.query);
    return sendCsv(reply, "implant-trace", ["Kind", "Item", "Maker", "Catalogue number", "Lot", "Serial number", "UDI", "Quantity", "Site", "Patient", "Patient number", "Phone", "Operation", "Date", "Surgeon"], (await trace(req, q)).map((r) => [r.kind === "IMPLANT" ? "Implant" : "Consumable", r.name, r.maker, r.catalogueNo, r.lotNo, r.serialNo, r.udi, r.quantity, r.site, r.patient.fullName, r.patient.patientNo, r.patient.phone, r.surgery.procedure, stamp(r.surgery.startedAt ?? r.surgery.scheduledStart), r.surgeon]));
  });
}
