import type { FastifyRequest } from "fastify";
import type { TenantTx } from "@hms/db";
import { createInvoice, type BranchRef } from "./billing";
import { addCharges, careTax, openStay } from "./charges";
import { OPEN_ER } from "./care";
import { staff } from "./guards";

/** What a module does for a patient ends up where the rest of their care does: on the stay, with the emergency visit, or on a bill of its own. */
export interface ModuleCharge {
  /** The record it belongs to. Together with `kind` it can be charged once. */
  sourceId: string;
  lines: { kind: string; feeItemId: string; quantity: number; note?: string }[];
  patientId: string | null; label: string; erVisitId?: string | null; branch: BranchRef; tenantPrefix: string; note: string;
}
export interface Charged { where: "STAY" | "ER" | "BILL" | "NONE"; invoiceId: string | null; amountPaise: number; /** Items the hospital has not priced, which were left off. */ unpriced: string[] }

export async function chargeForModule(tx: TenantTx, req: FastifyRequest, c: ModuleCharge): Promise<Charged> {
  const { tid: tenantId, sub } = staff(req);
  const fees = await tx.feeItem.findMany({ where: { id: { in: c.lines.map((l) => l.feeItemId) }, active: true } });
  const priced = c.lines.flatMap((l) => { const fee = fees.find((f) => f.id === l.feeItemId); return fee && fee.pricePaise > 0 && l.quantity > 0 ? [{ ...l, fee, description: l.note ? `${fee.name} (${l.note})` : fee.name }] : []; });
  const unpriced = c.lines.filter((l) => l.quantity > 0 && !priced.some((p) => p.feeItemId === l.feeItemId)).map((l) => fees.find((f) => f.id === l.feeItemId)?.name ?? "an item no longer on the price list");
  const amountPaise = priced.reduce((a, l) => a + l.quantity * l.fee.pricePaise, 0);
  if (priced.length === 0) return { where: "NONE", invoiceId: null, amountPaise: 0, unpriced };

  const stay = c.patientId ? await openStay(tx, c.patientId) : null;
  if (stay) {
    // Held against the final bill being raised at this moment; if it just was, the stay is no longer open and this goes on a bill of its own.
    const [held] = await tx.$queryRaw<{ bill_status: string }[]>`SELECT bill_status FROM hms.admissions WHERE id = ${stay.id}::uuid FOR NO KEY UPDATE`;
    if (held && ["OPEN", "PENDING"].includes(held.bill_status)) {
      await tx.admissionCharge.createMany({ data: priced.map((l) => ({ tenantId, admissionId: stay.id, sourceType: l.kind, sourceId: c.sourceId, feeItemId: l.feeItemId, description: l.description, quantity: l.quantity, unitPaise: l.fee.pricePaise, createdBy: sub })) });
      return { where: "STAY", invoiceId: null, amountPaise, unpriced };
    }
  }
  const visit = await tx.erVisit.findFirst({ where: { status: { in: OPEN_ER }, ...(c.erVisitId ? { id: c.erVisitId } : c.patientId ? { patientId: c.patientId } : { id: "00000000-0000-0000-0000-000000000000" }) }, select: { id: true, branchId: true } });
  if (visit) {
    for (const l of priced) {
      // The same item twice in one visit is one row with a larger quantity.
      const more = await tx.careCharge.updateMany({ where: { erVisitId: visit.id, feeItemId: l.feeItemId, status: "PENDING", unitPaise: l.fee.pricePaise }, data: { quantity: { increment: l.quantity } } });
      if (more.count === 0) await addCharges(tx, req, { kind: "ER", id: visit.id }, visit.branchId, [{ feeItemId: l.feeItemId, description: l.fee.name, quantity: l.quantity, unitPaise: l.fee.pricePaise }]);
    }
    return { where: "ER", invoiceId: null, amountPaise, unpriced };
  }
  const inv = await createInvoice(tx, {
    tenantId, tenantPrefix: c.tenantPrefix, branch: c.branch, source: "MANUAL", createdBy: sub, note: c.note, ...(c.patientId ? { patientId: c.patientId } : { customerName: c.label }),
    lines: priced.map((l) => ({ kind: "SERVICE" as const, description: l.description, quantity: l.quantity, unitPaise: l.fee.pricePaise, ...careTax({ feeItem: l.fee }) })),
  });
  return { where: "BILL", invoiceId: inv.id, amountPaise, unpriced };
}

/** Takes a charge back while it is still only noted. What is already on a bill needs a refund, which is the billing desk's decision; then this says so. */
export async function uncharge(tx: TenantTx, req: FastifyRequest, o: { kind: string; sourceId: string; feeItemId?: string; erVisitId?: string | null; invoiceId?: string | null; reason: string }): Promise<"TAKEN_BACK" | "ON_A_BILL" | "NONE"> {
  const by = { decidedBy: staff(req).sub, decidedAt: new Date() };
  const stay = await tx.admissionCharge.findFirst({ where: { sourceType: o.kind, sourceId: o.sourceId } });
  if (stay) return (await tx.admissionCharge.updateMany({ where: { id: stay.id, status: "PENDING" }, data: { status: "WAIVED", reason: o.reason, ...by } })).count ? "TAKEN_BACK" : stay.status === "BILLED" ? "ON_A_BILL" : "NONE";
  if (o.invoiceId) return "ON_A_BILL";
  if (o.erVisitId && o.feeItemId) {
    const row = await tx.careCharge.findFirst({ where: { erVisitId: o.erVisitId, feeItemId: o.feeItemId } });
    if (!row) return "NONE";
    if (row.status !== "PENDING") return "ON_A_BILL";
    await tx.careCharge.updateMany({ where: { id: row.id, status: "PENDING" }, data: row.quantity > 1 ? { quantity: { decrement: 1 } } : { status: "WAIVED", reason: o.reason, ...by } });
    return "TAKEN_BACK";
  }
  return "NONE";
}
