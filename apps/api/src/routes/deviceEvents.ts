import type { FastifyInstance, FastifyRequest } from "fastify";
import { deviceEventInput, deviceEventPatch, deviceEventSent, MDAE, type DeviceForm } from "@hms/contracts";
import { withTenant, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { inAnyBranch, inScope } from "../authz";
import { whileOn } from "../care";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { beforeParam, NEWEST_FIRST, olderThan } from "../older";
import { drawHead, type Letterhead } from "../letter";
import { Paper } from "../paper";
import { headOf } from "../tax";
import { inUse, noteView } from "../patients";
import { audit, dayOf, idParam, namesOf, nextNo, sendCsv, sendPdf, toDate } from "../plant";
import { httpError } from "../util";
import { z } from "zod";

const KIND: Record<string, string> = { ADVERSE_EVENT: "Adverse event", PRODUCT_PROBLEM: "Product problem", NEAR_MISS: "Near miss" };
const words = (o: Record<string, string>, k: unknown) => (typeof k === "string" ? o[k] ?? k : "");
const yn = (v: unknown) => (v === true ? "Yes" : v === false ? "No" : "");

/** The filled parts of the form, in its own order. A box nobody filled prints empty, so what is missing can be seen. */
function sections(e: { eventNo: string; eventOn: Date; eventKind: string; serious: boolean; description: string; createdAt: Date }, f: DeviceForm, hospital: { name: string; address: string }): [string, [string, string][]][] {
  const t = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  return [
    ["Report", [["Date of report", dayOf(e.createdAt) ?? ""], ["Type of report", words(MDAE.reportType, f.reportType ?? "INITIAL")], ["Hospital's own number", e.eventNo], ["Reporter", [f.reporterName, f.reporterRole].filter(Boolean).join(", ")], ["Reporter's phone and email", [f.reporterPhone, f.reporterEmail].filter(Boolean).join(", ")], ["Manufacturer informed", yn(f.makerTold)]]],
    ["Device", [["Name", t(f.deviceName)], ["Brand", t(f.brand)], ["Purpose", words(MDAE.purpose, f.purpose)], ["Risk class", t(f.riskClass)], ["Manufacturer", t(f.maker)], ["Importer", t(f.importer)], ["Distributor", t(f.distributor)], ["Licence number", t(f.licenceNo)], ["Model", t(f.model)], ["Catalogue number", t(f.catalogueNo)], ["Lot or batch", t(f.lotNo)], ["Serial number", t(f.serialNo)], ["Software version", t(f.softwareVersion)], ["UDI", t(f.udi)], ["Accessories used with it", t(f.accessories)],
      ["Implantable", yn(f.implantable)], ["Invasive", yn(f.invasive)], ["Single use", yn(f.singleUse)], ["Single-use device used again", yn(f.reusedSingleUse)], ["Sterile", yn(f.sterile)], ["Refurbished", yn(f.refurbished)], ["Used as the maker directs", [yn(f.usedAsDirected), f.notAsDirectedHow].filter(Boolean).join(". ")], ["Installed on", t(f.installedOn)], ["Expires on", t(f.expiresOn)], ["Last maintenance", t(f.lastMaintenanceOn)], ["Last calibration", t(f.lastCalibrationOn)], ["Year made", t(f.madeInYear)], ["In use for", t(f.usedFor)], ["Can be examined", yn(f.availableForCheck)]]],
    ["Event", [["Date", dayOf(e.eventOn) ?? ""], ["Kind", KIND[e.eventKind] ?? e.eventKind], ["Serious", [yn(e.serious), (f.seriousBecause ?? []).map((s) => MDAE.seriousBecause[s]).join(", ")].filter(Boolean).join(": ")], ["Place", words(MDAE.place, f.place)], ["Who was using it", words(MDAE.operator, f.operator)], ["Where the device is now", [words(MDAE.whereNow, f.whereNow), f.returnedOn].filter(Boolean).join(", ")], ["Still in use", yn(f.stillInUse)], ["Implanted on", t(f.implantedOn)], ["Taken out on", t(f.explantedOn)], ["Other devices at the same time", t(f.otherDevices)], ["Stopped when use stopped", words(MDAE.yesNo, f.stoppedAfter)], ["Came back when used again", words(MDAE.yesNo, f.cameBack)], ["What happened", e.description]]],
    ["Patient", [["Initials", t(f.patientInitials)], ["Age", t(f.patientAge)], ["Gender", t(f.patientGender).toLowerCase().replace(/^./, (c) => c.toUpperCase())], ["Weight (kg)", t(f.patientWeightKg)], ["History", t(f.history)], ["Outcome", [words(MDAE.outcome, f.outcome), f.outcomeOn].filter(Boolean).join(", ")]]],
    ["Hospital", [["Name", hospital.name], ["Address", hospital.address]]],
    ["The hospital's assessment", [["Done at once", t(f.immediateAction)], ["Suspected cause", t(f.suspectedCause)], ["Link to the device", words(MDAE.causality, f.causality)], ["Investigation", t(f.investigation)], ["Root cause", t(f.rootCause)], ["To prevent it again", t(f.prevention)]]],
  ];
}

async function eventPdf(no: string, head: Letterhead, body: ReturnType<typeof sections>): Promise<Buffer> {
  const title = `Device incident ${no}`;
  const p = new Paper("A4", title), L = 44, W = 507;
  let y = drawHead(p, { name: head.name, about: [head.branch, head.address], logo: head.logo, title: "Device incident", strong: no, right: [] }, { x: L, w: W, top: 36 });
  const room = (h: number) => { if (y + h > 790) { p.pdf.addPage(); y = 40; } };
  y += p.text("Filled from the hospital's records, in the order of the Medical Device Adverse Event Reporting Form (Materiovigilance Programme of India, version 1.2). The hospital sends the report itself. Reporting does not say who or what was at fault.", L, y, { width: W, size: 8, color: "#5b6470" }) + 10;
  for (const [name, rows] of body) {
    room(50); p.box(L, y, W, 17, "#e6f4f3"); p.text(name, L + 6, y + 3, { size: 9.5, bold: true, color: "#0f5a5b" }); y += 22;
    for (const [k, v] of rows) {
      // A long account is allowed to run over the page, line by line.
      const lines = p.wrap(v || " ", W - 176, 9);
      room(14); p.text(k, L + 6, y, { width: 158, size: 8.5, color: "#5b6470" });
      for (const line of lines) { room(13); p.text(line, L + 172, y, { size: 9 }); y += 12.5; }
      y = Math.max(y, y + p.height(k, 158, 8.5) - lines.length * 12.5) + 2;
    }
    y += 6;
  }
  return p.finish();
}

/** Harm a device caused, or could have caused. Kept apart from the equipment register because it is about patients and may concern an implant or a disposable. */
export default async function deviceEventRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const pre = { preHandler: [featureGate(db, "equipment"), staffGuard("equipment:incidents")] };
  const view = (e: Prisma.DeviceEventGetPayload<object>) => ({ ...e, eventOn: dayOf(e.eventOn), sentOn: dayOf(e.sentOn) });
  const find = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const e = await tx.deviceEvent.findFirst({ where: { id, ...inScope(req) }, include: { asset: { select: { id: true, assetNo: true, name: true } }, surgeryItem: { select: { id: true, name: true, lotNo: true, serialNo: true, surgeryId: true } }, patient: { select: { id: true, fullName: true, patientNo: true } } } });
    if (!e) throw httpError(404, "Report not found");
    return e;
  };

  app.get("/equipment/incidents", pre, async (req) => {
    const q = z.object({ before: beforeParam }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.deviceEvent.findMany({ where: { ...inScope(req), ...olderThan(q.before) }, include: { asset: { select: { assetNo: true, name: true } } }, orderBy: NEWEST_FIRST, take: 200 }));
    const who = await namesOf(db, rows.map((r) => r.createdBy));
    return rows.map((r) => ({ id: r.id, eventNo: r.eventNo, eventOn: dayOf(r.eventOn), eventKind: r.eventKind, serious: r.serious, description: r.description.slice(0, 160), device: r.asset ? `${r.asset.name} (${r.asset.assetNo})` : ((r.form as DeviceForm).deviceName ?? null), status: r.status, sentOn: dayOf(r.sentOn), createdAt: r.createdAt, byName: who.get(r.createdBy) ?? null }));
  });

  app.post("/equipment/incidents", { ...pre, config: { care: whileOn("equipment") } }, async (req, reply) => {
    const i = deviceEventInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      // What the hospital already knows about the device goes on the form by itself; what the person typed wins.
      let known: DeviceForm = {}, patientId = i.patientId ?? null;
      if (i.assetId) {
        const a = await tx.asset.findFirst({ where: { id: i.assetId, ...inAnyBranch(req) }, include: { assetWorkOrders: { where: { status: "DONE", result: "PASSED" }, orderBy: { closedAt: "desc" }, take: 50 } } });
        if (!a) throw httpError(404, "Equipment not found");
        const last = (kind: string) => dayOf(a.assetWorkOrders.find((w) => w.kind === kind)?.closedAt);
        known = { deviceName: a.name, brand: a.make, maker: a.make, model: a.model, serialNo: a.serialNo, udi: a.udi, riskClass: a.riskClass as DeviceForm["riskClass"], licenceNo: a.licenceNo, distributor: a.supplier, installedOn: dayOf(a.installedOn), lastMaintenanceOn: last("MAINTENANCE"), lastCalibrationOn: last("CALIBRATION"), implantable: false };
      }
      if (i.surgeryItemId) {
        const s = await tx.surgeryItem.findFirst({ where: { id: i.surgeryItemId, voidedAt: null, ...inAnyBranch(req) }, include: { surgery: { select: { startedAt: true, scheduledStart: true } } } });
        if (!s) throw httpError(404, "That item was not found on an operation");
        if (patientId && patientId !== s.patientId) throw httpError(409, "That item was used on another patient");
        patientId = s.patientId;
        known = { deviceName: s.name, maker: s.maker, catalogueNo: s.catalogueNo, lotNo: s.lotNo, serialNo: s.serialNo, udi: s.udi, expiresOn: dayOf(s.expiresOn), implantable: s.kind === "IMPLANT", ...(s.kind === "IMPLANT" ? { implantedOn: dayOf(new Date((s.surgery.startedAt ?? s.surgery.scheduledStart).getTime() + 19_800_000)) } : {}) };
      }
      if (patientId && !(await tx.patient.findFirst({ where: { id: patientId, ...inUse } }))) throw httpError(404, "Patient not found");
      const typed = Object.fromEntries(Object.entries(i.form).filter(([, v]) => v !== null && v !== undefined));
      const e = await tx.deviceEvent.create({ data: { tenantId, branchId: req.access!.branchId, eventNo: await nextNo(tx, tenantId, "DE"), assetId: i.assetId, surgeryItemId: i.surgeryItemId, patientId, eventOn: toDate(i.eventOn)!, eventKind: i.eventKind, serious: i.serious, description: i.description, form: { ...known, ...typed }, createdBy: sub } });
      await audit(tx, req, "device_event.create", "device_event", e.id, { eventNo: e.eventNo, kind: e.eventKind, serious: e.serious });
      return view(e);
    }));
  });

  app.get("/equipment/incidents/:id", pre, async (req) => {
    const { id } = idParam.parse(req.params);
    const e = await withTenant(db, staff(req).tid, async (tx) => { const e = await find(tx, req, id); if (e.patientId) await noteView(tx, req, "device_event.view", "device_event", id); return e; });
    const who = await namesOf(db, [e.createdBy, e.sentBy]);
    return { ...view(e), byName: who.get(e.createdBy) ?? null, sentByName: e.sentBy ? who.get(e.sentBy) ?? null : null };
  });
  /** The assessment is added as it is made. Once the hospital has sent the report, what was sent stays as it was. */
  app.patch("/equipment/incidents/:id", { ...pre, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { form, eventOn, ...i } = deviceEventPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      await tx.$queryRaw`SELECT id FROM hms.device_events WHERE id = ${id}::uuid FOR UPDATE`;
      const e = await find(tx, req, id);
      if (e.status === "SENT") throw httpError(409, "This report was already sent. Record a follow-up as a new report.");
      const after = await tx.deviceEvent.update({ where: { id }, data: { ...i, ...(eventOn ? { eventOn: toDate(eventOn)! } : {}), ...(form ? { form: { ...(e.form as object), ...form } } : {}) } });
      await audit(tx, req, "device_event.update", "device_event", id, { fields: [...Object.keys(i), ...Object.keys(form ?? {})] });
      return view(after);
    });
  });
  app.post("/equipment/incidents/:id/sent", { ...pre, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = deviceEventSent.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const e = await find(tx, req, id);
      if (i.sentOn < dayOf(e.eventOn)!) throw httpError(400, "It cannot have been sent before it happened");
      if ((await tx.deviceEvent.updateMany({ where: { id, status: "OPEN" }, data: { status: "SENT", sentOn: toDate(i.sentOn), sentReference: i.reference, sentBy: staff(req).sub } })).count === 0) throw httpError(409, "This report was already marked as sent");
      await audit(tx, req, "device_event.sent", "device_event", id, i);
      return view(await tx.deviceEvent.findUniqueOrThrow({ where: { id } }));
    });
  });
  app.get("/equipment/incidents/:id/form.pdf", pre, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid }, select: { name: true } });
    const { e, branch } = await withTenant(db, staff(req).tid, async (tx) => { const e = await find(tx, req, id); await noteView(tx, req, "device_event.print", "device_event", id); return { e, branch: await tx.branch.findUniqueOrThrow({ where: { id: e.branchId } }) }; });
    return sendPdf(reply, e.eventNo, await eventPdf(e.eventNo, await withTenant(db, staff(req).tid, (tx) => headOf(tx, staff(req).tid, e.branchId)), sections(e, e.form as DeviceForm, { name: [tenant.name, branch.name].filter((x, n, all) => all.indexOf(x) === n).join(", "), address: branch.address ?? "" })));
  });
  // Counts and dates for the safety committee. Nothing here names a patient.
  app.get("/equipment/incidents.csv", pre, async (req, reply) => {
    const rows = await withTenant(db, staff(req).tid, async (tx) => { await audit(tx, req, "export.download", "report", "device-incidents"); return tx.deviceEvent.findMany({ where: inScope(req), include: { asset: { select: { assetNo: true, name: true } } }, orderBy: { createdAt: "asc" } }); });
    return sendCsv(reply, "device-incidents", ["Number", "Date", "Kind", "Serious", "Device", "Equipment number", "Lot", "Serial number", "Outcome", "Link to the device", "Status", "Sent on", "Reference"], rows.map((r) => { const f = r.form as DeviceForm; return [r.eventNo, dayOf(r.eventOn), KIND[r.eventKind] ?? r.eventKind, r.serious ? "Yes" : "No", r.asset?.name ?? f.deviceName ?? "", r.asset?.assetNo ?? "", f.lotNo ?? "", f.serialNo ?? "", words(MDAE.outcome, f.outcome), words(MDAE.causality, f.causality), r.status === "SENT" ? "Sent" : "Not sent", dayOf(r.sentOn), r.sentReference]; }));
  });
}
