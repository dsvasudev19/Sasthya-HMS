import type { FastifyInstance } from "fastify";
import { visitFieldInput, visitFieldPatch } from "@hms/contracts";
import { Prisma, withTenant, type PrismaClient, type VisitField } from "@hms/db";
import { staff, staffGuard } from "../guards";
import { noteView } from "../patients";
import { audit, idParam } from "../plant";
import { httpError } from "../util";
import { extraOf } from "../visitFields";

const view = ({ tenantId: _t, createdBy: _b, ...f }: VisitField) => ({ ...f, min: f.min === null ? null : Number(f.min), max: f.max === null ? null : Number(f.max) });
const taken = (e: unknown): never => { if ((e as { code?: string }).code === "P2002") throw httpError(409, "This speciality already has a field with that name", { code: "FIELD_TAKEN" }); throw e; };

/** Fields a hospital adds to the visit note for a speciality: what they are, and how a patient's numbers moved. */
export default async function visitFieldRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.get("/clinical/fields", { preHandler: staffGuard("clinical:read", "doctors:manage") }, async (req) =>
    (await withTenant(db, staff(req).tid, (tx) => tx.visitField.findMany({ orderBy: [{ specialty: "asc" }, { position: "asc" }, { label: "asc" }] }))).map(view));

  app.post("/clinical/fields", { config: { care: "normal" }, preHandler: staffGuard("doctors:manage") }, async (req, reply) => {
    const i = visitFieldInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const f = await tx.visitField.create({ data: { ...i, tenantId, createdBy: sub } }).catch(taken);
      await audit(tx, req, "visit_field.create", "visit_field", f.id, { specialty: f.specialty, label: f.label, kind: f.kind });
      return view(f);
    }));
  });
  // What kind of answer a field takes never changes: old notes would no longer fit it. A wrong one is switched off and made again.
  app.patch("/clinical/fields/:id", { config: { care: "normal" }, preHandler: staffGuard("doctors:manage") }, async (req) => {
    const { id } = idParam.parse(req.params), i = visitFieldPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const f = await tx.visitField.findUnique({ where: { id } });
      if (!f) throw httpError(404, "Field not found");
      const next = { kind: f.kind, specialty: f.specialty, label: i.label ?? f.label, unit: i.unit === undefined ? f.unit : i.unit, options: i.options ?? f.options, min: i.min === undefined ? view(f).min : i.min, max: i.max === undefined ? view(f).max : i.max, position: i.position ?? f.position };
      const { kind: _k, specialty: _s, ...data } = visitFieldInput.parse(next);
      const after = await tx.visitField.update({ where: { id }, data: { ...data, ...(i.active === undefined ? {} : { active: i.active }) } }).catch(taken);
      await audit(tx, req, "visit_field.update", "visit_field", id, { label: after.label, changed: Object.keys(i) });
      return view(after);
    });
  });

  /** A patient's numbers of each field over their signed visits, oldest first. A value in another unit is a line of its own, never joined. */
  app.get("/patients/:id/visit-fields", { preHandler: staffGuard("clinical:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      if (!(await tx.patient.findUnique({ where: { id }, select: { id: true } }))) throw httpError(404, "Patient not found");
      await noteView(tx, req, "consultation.view", "patient", id);
      const notes = await tx.consultation.findMany({ where: { patientId: id, completedAt: { not: null }, extra: { not: Prisma.DbNull } }, select: { completedAt: true, extra: true }, orderBy: { completedAt: "desc" }, take: 100 });
      const lines = new Map<string, { id: string; label: string; unit: string | null; points: { at: Date; value: number }[] }>();
      for (const n of notes.reverse()) for (const e of extraOf(n.extra)) if (e.kind === "NUMBER") {
        const key = `${e.id}|${e.unit ?? ""}`, l = lines.get(key) ?? { id: e.id, label: e.label, unit: e.unit, points: [] };
        l.label = e.label; l.points.push({ at: n.completedAt!, value: Number(e.value) }); lines.set(key, l);
      }
      return [...lines.values()];
    });
  });
}
