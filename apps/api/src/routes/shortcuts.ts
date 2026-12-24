import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prescriptionItemInput, shortcutInput } from "@hms/contracts";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { staff, staffGuard } from "../guards";
import { IN_ORDER } from "../safety";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
type Item = z.infer<typeof prescriptionItemInput>;
const MOST = 200;

/** Favourite medicines, medicine sets and note templates. Each person sees and changes only their own. They fill in a form; nothing is prescribed until it is signed. */
export default async function shortcutRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  /** A medicine taken off the list since is kept by its name, so an old favourite still works and is checked like any typed medicine. */
  const linked = async (tx: TenantTx, lists: Item[][]) => {
    const ids = [...new Set(lists.flat().map((i) => i.medicineId).filter(Boolean) as string[])];
    const meds = new Map((ids.length ? await tx.medicine.findMany({ where: { id: { in: ids }, active: true }, select: { id: true, form: true, unitLabel: true } }) : []).map((m) => [m.id, m]));
    return (i: Item) => { const m = i.medicineId ? meds.get(i.medicineId) : undefined; return { ...i, medicineId: m?.id ?? null, form: m?.form ?? null, unitLabel: m?.unitLabel ?? null }; };
  };

  app.get("/clinical/shortcuts", { preHandler: staffGuard("clinical:write") }, async (req) => {
    const me = staff(req).sub;
    return withTenant(db, staff(req).tid, async (tx) => {
      const rows = await tx.doctorShortcut.findMany({ where: { ownerId: me }, orderBy: [{ name: "asc" }], take: MOST });
      // What this doctor wrote in the last three months, most often first, with the dose as last written.
      const recent = await tx.consultation.findMany({ where: { doctorId: me, completedAt: { gte: new Date(Date.now() - 90 * 86_400_000) } }, select: { items: { orderBy: IN_ORDER } }, orderBy: { completedAt: "desc" }, take: 200 });
      const seen = new Map<string, { n: number; last: Item }>();
      for (const i of recent.flatMap((c) => c.items)) {
        const key = i.name.trim().toLowerCase(), had = seen.get(key);
        if (had) had.n++; else seen.set(key, { n: 1, last: { medicineId: i.medicineId ?? undefined, name: i.name, dose: i.dose ?? undefined, frequency: i.frequency ?? undefined, durationDays: i.durationDays ?? undefined, instructions: i.instructions ?? undefined, quantity: i.quantity } });
      }
      const often = [...seen.values()].sort((a, b) => b.n - a.n).slice(0, 12);
      const itemsOf = (r: (typeof rows)[number]) => (r.kind === "SET" ? (r.body as { items: Item[] }).items : r.kind === "MEDICINE" ? [r.body as unknown as Item] : []);
      const withForm = await linked(tx, [...rows.map(itemsOf), often.map((o) => o.last)]);
      return {
        shortcuts: rows.map((r) => ({ id: r.id, kind: r.kind, name: r.name, body: r.kind === "SET" ? { items: itemsOf(r).map(withForm) } : r.kind === "MEDICINE" ? withForm(itemsOf(r)[0]!) : r.body, updatedAt: r.updatedAt })),
        often: often.map((o) => ({ times: o.n, item: withForm(o.last) })),
      };
    });
  });

  app.post("/clinical/shortcuts", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req, reply) => {
    const { kind, name, body } = shortcutInput.parse(req.body);
    const tenantId = staff(req).tid, ownerId = staff(req).sub;
    const made = await withTenant(db, tenantId, async (tx) => {
      if ((await tx.doctorShortcut.count({ where: { ownerId } })) >= MOST) throw httpError(409, `You have ${MOST} shortcuts already. Remove some you no longer use.`);
      if (await tx.doctorShortcut.findUnique({ where: { tenantId_ownerId_kind_name: { tenantId, ownerId, kind, name } } })) throw httpError(409, `You already have one called “${name}”. Choose another name, or change that one.`, { code: "NAME_TAKEN" });
      return tx.doctorShortcut.create({ data: { tenantId, ownerId, kind, name, body: body as object } });
    });
    return reply.code(201).send({ id: made.id, kind: made.kind, name: made.name, body: made.body });
  });

  app.put("/clinical/shortcuts/:id", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { kind, name, body } = shortcutInput.parse(req.body);
    const tenantId = staff(req).tid, ownerId = staff(req).sub;
    return withTenant(db, tenantId, async (tx) => {
      if (!(await tx.doctorShortcut.findFirst({ where: { id, ownerId, kind } }))) throw httpError(404, "Shortcut not found");
      const other = await tx.doctorShortcut.findUnique({ where: { tenantId_ownerId_kind_name: { tenantId, ownerId, kind, name } } });
      if (other && other.id !== id) throw httpError(409, `You already have one called “${name}”. Choose another name.`, { code: "NAME_TAKEN" });
      const r = await tx.doctorShortcut.update({ where: { id }, data: { name, body: body as object } });
      return { id: r.id, kind: r.kind, name: r.name, body: r.body };
    });
  });

  app.delete("/clinical/shortcuts/:id", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const gone = await withTenant(db, staff(req).tid, (tx) => tx.doctorShortcut.deleteMany({ where: { id, ownerId: staff(req).sub } }));
    if (!gone.count) throw httpError(404, "Shortcut not found");
    return { removed: true };
  });
}
