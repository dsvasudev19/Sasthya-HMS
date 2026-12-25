import type { FastifyRequest } from "fastify";
import type { Asset, TenantTx } from "@hms/db";
import { istDate, nextDueAfter } from "@hms/contracts";
import { staff } from "./guards";
import { DAY, dayOf } from "./plant";
import { httpError } from "./util";

export const OPEN_WORK = ["OPEN", "IN_PROGRESS", "WAITING_PART"];

/** An amount above the integer limit fits in a JavaScript number, and JSON has no big integers. */
export const assetView = <T extends { costPaise: bigint | null; purchasedOn: Date | null; installedOn: Date | null; warrantyUntil: Date | null; contractFrom: Date | null; contractUntil: Date | null }>(a: T) => ({ ...a, costPaise: a.costPaise === null ? null : Number(a.costPaise), purchasedOn: dayOf(a.purchasedOn), installedOn: dayOf(a.installedOn), warrantyUntil: dayOf(a.warrantyUntil), contractFrom: dayOf(a.contractFrom), contractUntil: dayOf(a.contractUntil) });

export const note = (tx: TenantTx, req: FastifyRequest, assetId: string, action: string, detail?: string | null) => tx.assetEvent.create({ data: { tenantId: staff(req).tid, assetId, action, detail, byId: staff(req).sub } });

/** Waits its turn on the machine, so that two people changing its state at once do so one after the other. */
export async function lockAsset(tx: TenantTx, id: string, branchIds: string[]): Promise<Asset> {
  await tx.$queryRaw`SELECT id FROM hms.assets WHERE id = ${id}::uuid FOR UPDATE`;
  const a = await tx.asset.findFirst({ where: { id, branchId: { in: branchIds } } });
  if (!a) throw httpError(404, "Equipment not found");
  return a;
}
export const inUseOnly = (a: Asset) => { if (a.status === "CONDEMNED") throw httpError(409, `${a.assetNo} has been condemned`); };

/** Out of order from now: the clock starts, unless it is already running. */
export async function setDown(tx: TenantTx, req: FastifyRequest, a: Asset, reason: string, workOrderId?: string): Promise<void> {
  if (a.status === "DOWN") return;
  const { tid: tenantId, sub } = staff(req);
  await tx.asset.update({ where: { id: a.id }, data: { status: "DOWN", statusNote: reason } });
  await tx.assetDowntime.create({ data: { tenantId, assetId: a.id, workOrderId, reason, startedBy: sub } });
  await note(tx, req, a.id, "DOWN", reason);
}
/** Back in use, or gone for good: the clock stops. */
export async function endDown(tx: TenantTx, req: FastifyRequest, a: Asset, to: "WORKING" | "CONDEMNED", detail: string): Promise<void> {
  await tx.asset.update({ where: { id: a.id }, data: { status: to, statusNote: to === "WORKING" ? null : detail } });
  await tx.assetDowntime.updateMany({ where: { assetId: a.id, toAt: null }, data: { toAt: new Date(), endedBy: staff(req).sub } });
  await note(tx, req, a.id, to, detail);
}

/** The next due date once a job is done: counted from the day it was done, so that a late visit does not bring the next one forward. */
export const nextDue = (s: { every: number; unit: string }, done = istDate()) => nextDueAfter(done, s.every, s.unit as "DAY" | "WEEK" | "MONTH");

/** Machines a theatre cannot do without that are out of order now. */
export const theatreStops = (tx: TenantTx, theatreIds: string[]) => tx.asset.findMany({ where: { theatreId: { in: theatreIds }, stopsTheatre: true, status: "DOWN" }, select: { id: true, assetNo: true, name: true, theatreId: true, statusNote: true }, orderBy: { name: "asc" } });

export interface UptimeRow { id: string; branch: string; assetNo: string; name: string; category: string; department: string | null; status: string; countedHours: number; downHours: number; uptimePct: number | null; breakdowns: number; planned: number; labourPaise: number; partsPaise: number; contractPaise: number; totalPaise: number }
/**
 * Hours out of order and money spent, per machine, over whole days in India. A machine counts from the day it was installed (or entered, when that is not
 * known) until it was condemned. The contract is spread over its own length, so a month shows a month of it.
 */
export async function uptimeReport(tx: TenantTx, branchIds: string[], from: string, to: string, now = new Date()): Promise<UptimeRow[]> {
  const A = new Date(`${from}T00:00:00+05:30`), Z = new Date(Math.min(new Date(`${to}T00:00:00+05:30`).getTime() + DAY, now.getTime()));
  const within = (x: Date, y: Date) => Math.max(0, Math.min(y.getTime(), Z.getTime()) - Math.max(x.getTime(), A.getTime())) / 3_600_000;
  const rows = await tx.asset.findMany({ where: { branchId: { in: branchIds } }, include: { branch: { select: { code: true } }, assetDowntimes: { where: { fromAt: { lt: Z }, OR: [{ toAt: null }, { toAt: { gt: A } }] } }, assetCondemnations: { where: { decision: "APPROVED" } }, assetWorkOrders: { where: { reportedAt: { lt: Z }, status: { not: "CANCELLED" }, OR: [{ closedAt: null }, { closedAt: { gte: A } }] }, include: { assetWorkParts: { where: { removedAt: null } } } } }, orderBy: { assetNo: "asc" } });
  const round = (n: number) => Math.round(n * 10) / 10;
  return rows.map((a) => {
    const start = a.installedOn && a.installedOn < a.createdAt ? a.installedOn : a.createdAt, gone = a.assetCondemnations[0]?.decidedAt ?? Z;
    const counted = within(start, gone), down = Math.min(counted, a.assetDowntimes.reduce((s, d) => s + within(d.fromAt, d.toAt ?? Z), 0));
    const closed = a.assetWorkOrders.filter((w) => w.status === "DONE" && w.closedAt! >= A && w.closedAt! < Z);
    const labourPaise = closed.reduce((s, w) => s + w.labourPaise, 0), partsPaise = closed.flatMap((w) => w.assetWorkParts).reduce((s, p) => s + p.quantity * p.unitPaise, 0);
    const c0 = a.contractFrom, c1 = a.contractUntil && new Date(a.contractUntil.getTime() + DAY);
    const contractPaise = a.contractPaise && c0 && c1 ? Math.round((a.contractPaise * within(c0, c1)) / ((c1.getTime() - c0.getTime()) / 3_600_000) / 100) * 100 : 0;
    return { id: a.id, branch: a.branch.code, assetNo: a.assetNo, name: a.name, category: a.category, department: a.department, status: a.status, countedHours: round(counted), downHours: round(down), uptimePct: counted >= 1 ? round(((counted - down) / counted) * 100) : null,
      breakdowns: a.assetWorkOrders.filter((w) => w.kind === "BREAKDOWN" && w.reportedAt >= A).length, planned: closed.filter((w) => w.kind !== "BREAKDOWN").length, labourPaise, partsPaise, contractPaise, totalPaise: labourPaise + partsPaise + contractPaise };
  });
}
