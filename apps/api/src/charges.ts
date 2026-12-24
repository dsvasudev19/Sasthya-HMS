import type { FastifyRequest } from "fastify";
import type { ChargeLine, PaymentMethod } from "@hms/contracts";
import type { CareCharge, ErVisit, FeeItem, TenantTx } from "@hms/db";
import { need } from "./authz";
import { SAC } from "@hms/billing-core";
import { consultationInvoice, createInvoice, feeTax, type BranchRef } from "./billing";
import { applyCoverage } from "./cards";
import { allowDiscount, belowList } from "./discounts";
import { staff } from "./guards";
import { type Covered, cover, recordUse } from "./packages";
import { httpError } from "./util";

// ───────────── settings ─────────────

/** When a video visit is billed: as soon as it is booked, or when the doctor starts the call. */
export interface ChargeSettings { teleBillAt: "BOOKING" | "START" }
const KEY = "charging";
export async function getChargeSettings(tx: TenantTx, tenantId: string): Promise<ChargeSettings> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: KEY } } });
  return { teleBillAt: "START", ...((row?.value as Partial<ChargeSettings> | undefined) ?? {}) };
}
export const saveChargeSettings = (tx: TenantTx, tenantId: string, value: ChargeSettings) =>
  tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: KEY } }, update: { value: { ...value } }, create: { tenantId, key: KEY, value: { ...value } } });

/** Bills a video visit at booking when the hospital asks for that. The health card is used first, exactly as at check-in. */
export async function bookTele(tx: TenantTx, a: { id: string; tenantId: string; branchId: string; patientId: string; doctorId: string | null; channel: "IN_PERSON" | "TELE" }, o: { tenantPrefix: string; branch: BranchRef; createdBy: string }): Promise<void> {
  if (a.channel !== "TELE" || (await getChargeSettings(tx, a.tenantId)).teleBillAt !== "BOOKING") return;
  const feeWaived = await applyCoverage(tx, a);
  await consultationInvoice(tx, a, { ...o, feeWaived });
  await tx.appointment.update({ where: { id: a.id }, data: { feeWaived } });
}

// ───────────── what was done, from the price list ─────────────

export interface PricedLine { feeItemId: string | null; description: string; quantity: number; unitPaise: number }
/**
 * Reads the lines someone entered. The price comes from the price list; a price of one's own, or something not on the list, is a billing decision.
 * An item the hospital has not priced is refused rather than recorded at nothing. A price below the list is a discount without the name, so the same
 * limits hold for it as on a bill: a reason, and above the person's ceiling someone else's approval.
 */
export async function priceLines(tx: TenantTx, req: FastifyRequest, items: ChargeLine[], under: { discountReason?: string; discountApprovalId?: string } = {}): Promise<PricedLine[]> {
  const ids = [...new Set(items.map((i) => i.feeItemId).filter((x): x is string => !!x))];
  const list = ids.length ? await tx.feeItem.findMany({ where: { id: { in: ids }, active: true } }) : [];
  if (list.length !== ids.length) throw httpError(404, "That item is no longer on the price list");
  const out: PricedLine[] = [];
  for (const i of items) {
    const fee = list.find((f) => f.id === i.feeItemId);
    const own = i.unitPaise !== undefined && i.unitPaise !== fee?.pricePaise;
    if (own || !fee) await need(req, "billing:write", { amountPaise: (i.unitPaise ?? 0) * i.quantity });
    const unitPaise = own ? i.unitPaise! : fee!.pricePaise;
    if (fee && !own && unitPaise === 0) throw httpError(409, `“${fee.name}” has no price yet. Set it in Settings, under Price list.`, { code: "NO_PRICE", feeItemId: fee.id });
    out.push({ feeItemId: fee?.id ?? null, description: i.description ?? fee!.name, quantity: i.quantity, unitPaise });
  }
  const own = items.filter((i) => i.unitPaise !== undefined);
  if (own.length) {
    const typed = own.map((i) => ({ feeItemId: i.feeItemId, description: i.description ?? "", quantity: i.quantity, unitPaise: i.unitPaise! }));
    const off = await belowList(tx, typed);
    if (off.underPricePaise > 0 || off.freeLine) {
      const r = await allowDiscount(req, tx, { context: "BILL", permission: "billing:write", subtotalPaise: typed.reduce((a, l) => a + l.quantity * l.unitPaise, 0), discountPaise: 0, ...off, reason: under.discountReason, approvalId: under.discountApprovalId });
      await tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action: "charge.below_list", entity: "charge", meta: { items: typed, reason: r.reason, approvedBy: r.approvedBy ?? null } } });
    }
  }
  return out;
}

/** An emergency visit or an operation: where its charges hang and who they are for. */
export type CareSource = { kind: "ER"; id: string } | { kind: "OT"; id: string };
const at = (s: CareSource) => (s.kind === "ER" ? { erVisitId: s.id } : { surgeryId: s.id });

export async function addCharges(tx: TenantTx, req: FastifyRequest, source: CareSource, branchId: string, lines: PricedLine[]): Promise<void> {
  if (lines.length === 0) return;
  const { tid: tenantId, sub } = staff(req);
  await holdCare(tx, source);
  await tx.careCharge.createMany({ data: lines.map((l) => ({ tenantId, branchId, ...at(source), ...l, createdBy: sub })) })
    .catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "One of these is already on the list. Change its quantity instead of adding it again.", { code: "ALREADY_ADDED" }) : e; });
}

/** Holds the visit or operation, so that two people cannot add to it, close it and bill it at the same time. Read it after this, not before. */
export const holdCare = (tx: TenantTx, source: CareSource) => (source.kind === "ER" ? tx.$queryRaw`SELECT id FROM hms.er_visits WHERE id = ${source.id}::uuid FOR UPDATE` : tx.$queryRaw`SELECT id FROM hms.surgeries WHERE id = ${source.id}::uuid FOR UPDATE`);
type PendingCharge = CareCharge & { feeItem: FeeItem | null };
async function lockPending(tx: TenantTx, source: CareSource): Promise<PendingCharge[]> {
  await holdCare(tx, source);
  return tx.careCharge.findMany({ where: { ...at(source), status: "PENDING" }, include: { feeItem: true }, orderBy: { createdAt: "asc" } });
}

const by = (req: FastifyRequest) => ({ decidedBy: staff(req).sub, decidedAt: new Date() });

export interface BillTo { patientId: string | null; label: string; branch: BranchRef; tenantPrefix: string; note: string }
/**
 * Puts whatever is pending on one bill, which may stay unpaid. What a running package of the patient includes is used up and left off; if that was
 * everything, there is no bill and `included` says so. Null when there was nothing to bill.
 */
export async function billPending(tx: TenantTx, req: FastifyRequest, source: CareSource, to: BillTo, payment?: { method: PaymentMethod; amountPaise?: number; reference?: string }) {
  const rows = await lockPending(tx, source);
  if (rows.length === 0) return null;
  const { tid: tenantId, sub } = staff(req), used: Covered[] = [];
  const left: { row: PendingCharge; quantity: number; saleNo?: string }[] = [];
  for (const row of rows) {
    const c = to.patientId && row.feeItemId && row.unitPaise > 0 ? await cover(tx, { patientId: to.patientId, branchId: to.branch.id, kind: "FEE", ref: row.feeItemId, quantity: row.quantity }) : [];
    used.push(...c);
    left.push({ row, quantity: row.quantity - c.reduce((a, x) => a + x.quantity, 0), saleNo: c[0]?.saleNo });
  }
  const bill = left.filter((l) => l.quantity > 0);
  if (bill.length === 0) {
    await recordUse(tx, tenantId, sub, used, { note: to.note });
    await tx.careCharge.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: "WAIVED", reason: "Included in the patient's package", ...by(req) } });
    return { invoice: null, included: [...new Set(used.map((u) => u.saleNo))] };
  }
  const invoice = await createInvoice(tx, {
    tenantId, tenantPrefix: to.tenantPrefix, branch: to.branch, source: source.kind, createdBy: sub, note: to.note, payment,
    ...(to.patientId ? { patientId: to.patientId } : { customerName: to.label }),
    lines: bill.map(({ row: r, quantity, saleNo }) => ({ kind: "SERVICE" as const, description: saleNo ? `${r.description} (${r.quantity - quantity} more in package ${saleNo})` : r.description, quantity, unitPaise: r.unitPaise, ...careTax(r) })),
  });
  await recordUse(tx, tenantId, sub, used, { invoiceId: invoice.id, note: to.note });
  await tx.careCharge.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: "BILLED", invoiceId: invoice.id, ...by(req) } });
  return { invoice, included: [...new Set(used.map((u) => u.saleNo))] };
}

/** Hands the pending rows to the patient's running inpatient charges. */
export async function moveToAdmission(tx: TenantTx, req: FastifyRequest, source: CareSource, admissionId: string): Promise<number> {
  const rows = await lockPending(tx, source);
  if (rows.length === 0) return 0;
  await tx.admissionCharge.createMany({ data: rows.map((r) => ({ tenantId: r.tenantId, admissionId, sourceType: source.kind, sourceId: r.id, feeItemId: r.feeItemId, description: r.description, quantity: r.quantity, unitPaise: r.unitPaise, createdBy: r.createdBy })) });
  await tx.careCharge.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: "MOVED", ...by(req) } });
  return rows.length;
}

/** Records that nothing will be charged, and why. Waiving charges that are already on the list gives money away, so it takes the permission for that. */
export async function decideNoCharge(tx: TenantTx, req: FastifyRequest, type: "CONSULTATION" | "LAB" | "PHARMACY" | "ER" | "OT", id: string, reason: string): Promise<void> {
  const { tid: tenantId, sub } = staff(req);
  if (type === "ER" || type === "OT") {
    const rows = await lockPending(tx, { kind: type, id });
    if (rows.length) {
      await need(req, "billing:close", { amountPaise: rows.reduce((a, r) => a + r.quantity * r.unitPaise, 0) });
      await tx.careCharge.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: "WAIVED", reason, ...by(req) } });
    }
  }
  await tx.chargeDecision.createMany({ data: [{ tenantId, sourceType: type, sourceId: id, reason, decidedBy: sub }], skipDuplicates: true });
  await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "charge.none", entity: "charge", entityId: id, meta: { type, reason } } });
}

/**
 * How a noted charge is taxed: as the price list says today, since the tax is fixed when the bill is made and not when the care is given. Treatment typed
 * in by hand is exempt with the rest of the treatment (serial 74 of Notification 12/2017-Central Tax (Rate), CBIC Circular 32/06/2018-GST). An item on the
 * list whose tax nobody has decided stays undecided on the bill, except within an inpatient stay, where it is part of the exempt treatment.
 */
export const careTax = (c: { feeItem?: FeeItem | null }, stay = false) => (c.feeItem && (!stay || c.feeItem.taxCategory !== "UNSPECIFIED") ? feeTax(c.feeItem) : { taxCategory: "EXEMPT" as const, gstPercent: 0, hsnSac: stay ? SAC.INPATIENT : SAC.MEDICAL });

/** The charges every emergency visit carries, once the hospital has priced them: registration, and the doctor if one saw the patient. */
export async function addErDefaults(tx: TenantTx, req: FastifyRequest, v: Pick<ErVisit, "id" | "branchId" | "seenAt">): Promise<void> {
  await holdCare(tx, { kind: "ER", id: v.id });
  const fees = await tx.feeItem.findMany({ where: { code: { in: v.seenAt ? ["ER_REGISTRATION", "ER_CONSULT"] : ["ER_REGISTRATION"] }, active: true, pricePaise: { gt: 0 } } });
  const have = new Set((await tx.careCharge.findMany({ where: { erVisitId: v.id }, select: { feeItemId: true } })).map((c) => c.feeItemId));
  await addCharges(tx, req, { kind: "ER", id: v.id }, v.branchId, fees.filter((f) => !have.has(f.id)).map((f) => ({ feeItemId: f.id, description: f.name, quantity: 1, unitPaise: f.pricePaise })));
}

/** Whether somebody has already dealt with the charges of a visit or an operation: billed, moved, waived, or decided there are none. */
export async function chargesSettled(tx: TenantTx, source: CareSource): Promise<boolean> {
  if (await tx.careCharge.count({ where: { ...at(source), status: "PENDING" } })) return false;
  return (await tx.careCharge.count({ where: at(source) })) > 0 || (await tx.chargeDecision.count({ where: { sourceType: source.kind, sourceId: source.id } })) > 0;
}

export const chargesOf = async (tx: TenantTx, source: CareSource) => {
  const rows = await tx.careCharge.findMany({ where: at(source), include: { invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true } } }, orderBy: { createdAt: "asc" } });
  const none = await tx.chargeDecision.findFirst({ where: { sourceType: source.kind, sourceId: source.id } });
  return { charges: rows, pendingPaise: rows.filter((r) => r.status === "PENDING").reduce((a, r) => a + r.quantity * r.unitPaise, 0), noCharge: none ? { reason: none.reason, at: none.createdAt } : null };
};

/** The admission a patient is in right now, if any: what is done for them goes on its running charges. */
export const activeAdmission = (tx: TenantTx, patientId: string) => tx.admission.findFirst({ where: { patientId, status: "ADMITTED" }, select: { id: true } });
/** The stay whose bill is still open: the patient is in, or has gone home and the final bill is not raised yet. */
export const openStay = (tx: TenantTx, patientId: string) => tx.admission.findFirst({ where: { patientId, billStatus: { in: ["OPEN", "PENDING"] } }, select: { id: true }, orderBy: { admittedAt: "desc" } });
