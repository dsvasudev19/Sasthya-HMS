import type { FastifyRequest } from "fastify";
import type { TenantTx } from "@hms/db";
import { ceilingFor, getMoneySettings } from "@hms/db/money";
import { authorize } from "./authz";
import { staff } from "./guards";
import { httpError } from "./util";

export interface DiscountAsk {
  context: "BILL" | "POS" | "IPD";
  /** The permission the hospital's policies are written against. */
  permission: string;
  subtotalPaise: number;
  discountPaise: number;
  /** Given away without being called a discount: a price typed below the price list, or a line at zero. */
  underPricePaise?: number;
  /** A line without a price and without a list price to compare with: nothing is charged for it, so it counts as given away in full. */
  freeLine?: boolean;
  reason?: string;
  approvalId?: string;
  patientId?: string | null;
}

/** Exact to a hundredth of a percent, so a limit of 10 also stops 10.4. */
export const percentOff = (off: number, of: number) => (of > 0 ? Math.round((off / of) * 10_000) / 100 : 0);

/**
 * Decides whether the signed-in person may give this discount: the hospital's own policies first, then a reason, then the ceiling of their role.
 * Above the ceiling it needs an approval that a different person has given for this much on a bill this large, and uses that approval up.
 */
export async function allowDiscount(req: FastifyRequest, tx: TenantTx, d: DiscountAsk): Promise<{ reason?: string; approvedBy?: string; approvalId?: string }> {
  const under = d.underPricePaise ?? 0, off = d.discountPaise + under, gross = d.subtotalPaise + under;
  const percent = d.freeLine ? 100 : percentOff(off, gross);
  authorize(req, d.permission, { discountPercent: percent, amountPaise: d.subtotalPaise - d.discountPaise });
  if (off <= 0 && !d.freeLine) return {};
  if ((d.reason?.length ?? 0) < 3) throw httpError(400, d.freeLine ? "An item is billed at no charge. Say why." : under > 0 ? "A price is below the hospital's price list. Say why." : "Say why the discount is given", { code: "DISCOUNT_REASON" });
  const { sub, tid } = staff(req);
  const ceiling = ceilingFor(await getMoneySettings(tx, tid), req.access!.roles);
  if (percent <= ceiling) return { reason: d.reason };
  if (!d.approvalId) throw httpError(403, `You can give up to ${ceiling}% by yourself. This is ${percent}%, so someone who approves discounts has to agree first.`, { code: "DISCOUNT_APPROVAL", ceiling, percent, offPaise: off, grossPaise: gross });
  // Taken in one step: an approval works once, for the person who asked, for no more than was agreed.
  const rows = await tx.$queryRaw<{ decided_by: string }[]>`UPDATE hms.discount_approvals SET status = 'USED', used_at = now()
    WHERE id = ${d.approvalId}::uuid AND status = 'APPROVED' AND requested_by = ${sub}::uuid AND decided_by <> ${sub}::uuid AND expires_at > now() AND context = ${d.context} AND branch_id = ANY(${req.access!.branchIds}::uuid[])
      AND discount_paise >= ${off} AND (discount_paise::bigint * ${gross}::bigint) >= (${off}::bigint * subtotal_paise::bigint) AND (patient_id IS NULL OR patient_id = ${d.patientId ?? null}::uuid)
    RETURNING decided_by`;
  if (rows.length === 0) throw httpError(409, "That approval does not fit this bill any more: it was used, has run out, or the bill has changed. Ask again.", { code: "DISCOUNT_APPROVAL", ceiling, percent, offPaise: off, grossPaise: gross });
  return { reason: d.reason, approvedBy: rows[0]!.decided_by, approvalId: d.approvalId };
}

/** Ties the approval to the bill it was used on. */
export const usedOn = async (tx: TenantTx, a: { approvalId?: string }, invoiceId: string) => {
  if (a.approvalId) await tx.discountApproval.update({ where: { id: a.approvalId }, data: { invoiceId } });
};

/** How far typed prices are below the price list. A line picked from the list is compared with that item, any other only when its text is exactly the name of one. */
export async function belowList(tx: TenantTx, lines: { feeItemId?: string; description: string; quantity: number; unitPaise: number }[]): Promise<{ underPricePaise: number; freeLine: boolean }> {
  const list = new Map((await tx.feeItem.findMany({ where: { active: true }, select: { id: true, name: true, pricePaise: true } })).flatMap((f) => [[f.id, f.pricePaise], [f.name.trim().toLowerCase(), f.pricePaise]]));
  let underPricePaise = 0, freeLine = false;
  for (const l of lines) {
    const at = list.get(l.feeItemId ?? l.description.trim().toLowerCase());
    if (at !== undefined) underPricePaise += Math.max(0, at - l.unitPaise) * l.quantity;
    else if (l.unitPaise === 0) freeLine = true;
  }
  return { underPricePaise, freeLine };
}
