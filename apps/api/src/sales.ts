import type { FastifyRequest } from "fastify";
import type { z } from "zod";
import type { posSaleInput } from "@hms/contracts";
import type { TenantTx } from "@hms/db";
import { createInvoice, type Provisional } from "./billing";
import { allowDiscount, usedOn } from "./discounts";
import { lockPatientMoney } from "./money";
import { coverMedicines, recordMedicines } from "./packages";
import { prescribedBy } from "./rule65";
import { checkSale } from "./safety";
import { allocateFefo, takeAsSold } from "./stock";
import { inpatientExempt, issuerOf, medicineLine } from "./tax";
import { httpError } from "./util";

/** The person's open drawer in this branch, held so it cannot be closed while money is going into or out of it. */
export async function openShift(tx: TenantTx, branchId: string, identityId: string): Promise<{ id: string } | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.pos_shifts WHERE branch_id = ${branchId}::uuid AND opened_by = ${identityId}::uuid AND closed_at IS NULL ORDER BY opened_at DESC LIMIT 1 FOR SHARE`;
  return rows[0] ?? null;
}

/** A sale that was made during an internet cut: the goods and the money have already changed hands, so it is recorded as it was, or somebody decides. */
export interface Sold {
  provisional: Provisional;
  items: { medicineId: string; qty: number; pricePaise: number; gstPercent: number; taxCategory: string; batches: { batchId: string; qty: number }[] }[];
  /** The drawer the money went into. NONE: it was counted when that drawer was closed. OPEN: it is in the drawer that is open now. */
  shiftId: string; drawer?: "NONE" | "OPEN";
  /** Somebody decided that the price and tax of the time of the sale stand. */
  priceStands?: boolean;
  /** Why an alert that nobody could see during the cut is accepted afterwards. */
  safetyReason?: string;
}
export interface Shortage { medicineId: string; medicine: string; batchId: string; batchNo: string; short: number }

/** The drawer for a sale of the past. A drawer that was closed in between was counted with this money in it, which only a person can sort out. */
async function drawerOf(tx: TenantTx, branchId: string, by: string, s: Sold): Promise<string | null> {
  if (s.drawer === "NONE") return null;
  const open = await openShift(tx, branchId, by);
  if (open && (s.drawer === "OPEN" || open.id === s.shiftId)) return open.id;
  throw httpError(409, s.drawer === "OPEN" ? "This person has no open shift. Ask them to open one, or count this sale without a drawer." : "The shift this money went into was closed before the sale arrived. Say where the money is.", { code: "SHIFT_CLOSED" });
}

/** The sale at the counter, inside the caller's transaction. */
export async function sell(tx: TenantTx, req: FastifyRequest, input: z.infer<typeof posSaleInput>, o: { tenantId: string; prefix: string; by: string; sold?: Sold }) {
  const { tenantId, prefix } = o, { branchId, branchCode } = req.access!;
  const sold = o.sold, shiftId = sold ? await drawerOf(tx, branchId, o.by, sold) : (await openShift(tx, branchId, o.by))?.id;
  if (shiftId === undefined) throw httpError(409, "Open your shift before selling");
  if (input.patientId && !(await tx.patient.findUnique({ where: { id: input.patientId } }))) throw httpError(404, "Patient not found");
  await lockPatientMoney(tx, tenantId, input.patientId);
  if (input.consultationId) {
    if (!input.patientId) throw httpError(400, "A prescription sale needs the patient");
    const c = await tx.consultation.findFirst({ where: { id: input.consultationId, patientId: input.patientId } });
    if (!c) throw httpError(404, "Prescription not found for this patient");
    if (!c.completedAt) throw httpError(409, "The doctor has not signed this prescription yet");
    if (await tx.dispense.findFirst({ where: { consultationId: c.id, voidedAt: null } })) throw httpError(409, "This prescription was already dispensed");
  }
  const want = new Map<string, number>();
  for (const i of input.items) want.set(i.medicineId, (want.get(i.medicineId) ?? 0) + i.qty);
  const meds = await tx.medicine.findMany({ where: { id: { in: [...want.keys()] }, ...(sold ? {} : { active: true }) }, orderBy: { id: "asc" } }); // one order for everyone, so two sales never wait on each other
  if (meds.length !== want.size) throw httpError(404, "Medicine not found");
  if (sold) {
    const was = (id: string) => sold.items.find((i) => i.medicineId === id)!;
    const changed = meds.filter((m) => { const s = was(m.id); return s.pricePaise !== m.pricePaise || s.gstPercent !== m.gstPercent || s.taxCategory !== m.taxCategory; });
    if (changed.length && !sold.priceStands) throw httpError(409, `The price or GST of ${changed.map((m) => m.name).join(", ")} is not what it was at the time of the sale.`, { code: "PRICE_CHANGED", changed: changed.map((m) => ({ medicineId: m.id, name: m.name, then: { pricePaise: was(m.id).pricePaise, gstPercent: was(m.id).gstPercent }, now: { pricePaise: m.pricePaise, gstPercent: m.gstPercent } })) });
    // Goods are taxed at the rate of the time of supply, which is when they were handed over (CGST Act 2017, sections 12 and 31).
    for (const m of meds) { const s = was(m.id); m.pricePaise = s.pricePaise; m.gstPercent = s.gstPercent; m.taxCategory = s.taxCategory; }
  }
  const { seller } = await issuerOf(tx, tenantId, branchId);
  const rx = await prescribedBy(tx, { ...input, tenantId, seller, medicines: meds });
  const exempt = await inpatientExempt(tx, tenantId, input.patientId);

  const subtotal = meds.reduce((s, m) => s + m.pricePaise * want.get(m.id)!, 0);
  const discount = Math.min(subtotal, input.discountPaise ?? Math.round((subtotal * (input.discountPercent ?? 0)) / 100));
  const allowed = await allowDiscount(req, tx, { context: "POS", permission: "pharmacy:pos", subtotalPaise: subtotal, discountPaise: discount, reason: input.discountReason, approvalId: input.discountApprovalId, patientId: input.patientId });
  // The patient's package pays for medicines up to its limit, when the counter picked it. Not a discount anyone decided, so it comes after that check.
  const included = input.packageSaleId && input.patientId ? await coverMedicines(tx, { saleId: input.packageSaleId, patientId: input.patientId, branchId, amountPaise: subtotal - discount }) : [];
  const inPackage = included.reduce((s, x) => s + x.paise, 0);
  const total = subtotal - discount - inPackage;
  const paid = input.payments.reduce((s, p) => s + p.amountPaise, 0);
  if (paid > total) throw httpError(400, "Payments add up to more than the total");
  if (sold && paid !== total) throw httpError(409, "What was paid is not the total of this sale.", { code: "PAID_DIFFERS", paidPaise: paid, totalPaise: total });
  if (paid < total && !input.patientId) throw httpError(400, `Collect the full ${(total / 100).toFixed(2)} from a walk-in customer`);

  const check = (acknowledgements: typeof input.acknowledgements) => checkSale(tx, { patientId: input.patientId, consultationId: input.consultationId, medicines: meds, acknowledgements });
  const safety = await check(input.acknowledgements).catch((e: { extra?: { code?: string; unresolved?: string[] } }) => {
    if (!sold?.safetyReason || e.extra?.code !== "SAFETY_ALERTS") throw e;
    const open = new Set(e.extra.unresolved);
    return check([...input.acknowledgements.filter((a) => !open.has(a.key)), ...[...open].map((key) => ({ key, reason: sold.safetyReason }))]);
  });

  const picks = [], shortages: Shortage[] = [];
  for (const m of meds) if (sold) { const r = await takeAsSold(tx, { tenantId, branchId, by: o.by, no: sold.provisional.no, medicine: m, batches: sold.items.find((i) => i.medicineId === m.id)!.batches }); picks.push(...r.picks); shortages.push(...r.shortages); }
  else picks.push(...(await allocateFefo(tx, { branchId, medicine: m, qty: want.get(m.id)! })));
  const invoice = await createInvoice(tx, {
    tenantId, tenantPrefix: prefix, branch: { id: branchId, code: branchCode }, patientId: input.patientId, customerName: input.customerName, customerPhone: input.customerPhone,
    customerGstin: input.customerGstin, customerAddress: input.customerAddress, customerState: input.customerState,
    source: "PHARMACY", createdBy: o.by, payments: input.payments, shiftId: shiftId ?? undefined, provisional: sold?.provisional, discountPaise: discount + inPackage, agreedPaise: inPackage, discountReason: [included[0] ? `In package ${included[0].saleNo}` : "", allowed.reason].filter(Boolean).join(". ") || undefined, discountApprovedBy: allowed.approvedBy, note: [input.prescriber ? `Prescriber: ${input.prescriber}` : "", included[0] ? `${(inPackage / 100).toFixed(2)} in package ${included[0].saleNo}` : ""].filter(Boolean).join(". ") || undefined,
    lines: meds.map((m) => ({ kind: "MEDICINE" as const, description: `${m.name}${m.strength ? ` ${m.strength}` : ""}`, quantity: want.get(m.id)!, unitPaise: m.pricePaise, ...medicineLine(m, exempt) })),
  });
  await usedOn(tx, allowed, invoice.id);
  const sale = await tx.dispense.create({
    data: { tenantId, branchId, patientId: input.patientId, customerName: input.customerName, customerPhone: input.customerPhone, customerAddress: input.customerAddress, ...rx.record, consultationId: input.consultationId, invoiceId: invoice.id, shiftId, ...(sold ? { createdAt: sold.provisional.at } : {}), safetyCheck: safety.safetyCheck, createdBy: o.by },
  });
  await tx.dispenseLine.createMany({ data: picks.map((p) => ({ tenantId, dispenseId: sale.id, medicineId: p.medicineId, batchId: p.batchId, qty: p.qty, unitPaise: p.unitPaise, amountPaise: p.qty * p.unitPaise, scheduleClass: meds.find((m) => m.id === p.medicineId)!.scheduleClass })) });
  await tx.stockMovement.createMany({ data: picks.map((p) => ({ tenantId, branchId, medicineId: p.medicineId, batchId: p.batchId, type: "DISPENSE" as const, qty: -p.qty, refType: "dispense", refId: sale.id, createdBy: o.by })) });
  await safety.keep({ tenantId, dispenseId: sale.id, by: o.by });
  if (included.length) await recordMedicines(tx, tenantId, o.by, included, invoice.id);
  return { saleId: sale.id, invoice, warnings: [...invoice.taxWarnings, ...rx.warnings], changePaise: 0, shortages };
}
