import { GRACE_DAYS, GST_STATES, INVOICE_DUE_DAYS, PLANS, computePlatformInvoice, documentCounter, documentNumber, financialYear, monthOf } from "@hms/billing-core";
import { withTenant, type PrismaClient } from "./index";

/** Usage for one hospital over an IST calendar month, read through that hospital's own row-level security. */
export async function tenantUsage(db: PrismaClient, tenantId: string, label: string): Promise<{ patientsAdded: number; messagesSent: number }> {
  const [y, m] = label.split("-").map(Number) as [number, number];
  const from = new Date(Date.UTC(y, m - 1, 1) - 5.5 * 3600_000);
  const to = new Date(Date.UTC(y, m, 1) - 5.5 * 3600_000);
  return withTenant(db, tenantId, async (tx) => ({
    patientsAdded: await tx.patient.count({ where: { createdAt: { gte: from, lt: to } } }),
    messagesSent: await tx.message.count({ where: { status: { in: ["SENT", "DELIVERED"] }, sentAt: { gte: from, lt: to } } }),
  }));
}

export interface PlatformBuyer { name: string; address: string; gstin: string | null; stateCode: string | null }
/** The hospital as our invoice names it: what the operator recorded at onboarding, or else what the hospital entered for its own bills. */
async function buyerOf(db: PrismaClient, t: { id: string; name: string }): Promise<PlatformBuyer> {
  const p = await db.tenantProfile.findUnique({ where: { tenantId: t.id } });
  if (p) {
    const byName = Object.entries(GST_STATES).find(([, name]) => name.toLowerCase() === p.state.trim().toLowerCase())?.[0] ?? null;
    return { name: p.legalName, address: [p.addressLine1, p.addressLine2, p.city, p.state, p.pincode].filter(Boolean).join(", "), gstin: p.gstin, stateCode: p.gstin?.slice(0, 2) ?? byName };
  }
  const own = (await withTenant(db, t.id, (tx) => tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId: t.id, key: "profile" } } })))?.value as { legalName?: string; address?: string; gstin?: string; stateCode?: string } | undefined;
  return { name: own?.legalName || t.name, address: own?.address ?? "", gstin: own?.gstin || null, stateCode: own?.gstin?.slice(0, 2) || own?.stateCode || null };
}

/**
 * Creates the invoices for a month (YYYY-MM). Safe to run again: one invoice per hospital per month.
 * Hospitals still inside their free trial for the whole month are skipped, as are months with nothing to charge.
 */
export async function generateInvoices(db: PrismaClient, label: string, now = new Date(), onlyTenants?: string[]): Promise<{ created: number }> {
  const { start, end } = monthOf(new Date(`${label}-15T00:00:00Z`));
  const monthEnd = new Date(end.getTime() + 24 * 3600_000 - 5.5 * 3600_000);
  const tenants = await db.tenant.findMany({ where: { status: { in: ["ACTIVE", "TRIAL", "SUSPENDED"] }, ...(onlyTenants ? { id: { in: onlyTenants } } : {}) } });
  const op = await db.operatorProfile.findUnique({ where: { id: 1 } });
  let created = 0;
  for (const t of tenants) {
    if (t.trialEndsAt && t.trialEndsAt >= monthEnd) continue; // trial covers the whole month
    if (t.createdAt >= monthEnd) continue;
    const usage = await tenantUsage(db, t.id, label);
    // No GSTIN, no tax (CGST Act, section 32): the invoice is then a plain one, and the operator's console says why.
    const inv = computePlatformInvoice({ plan: t.planCode, ...usage, gstPercent: op?.gstin ? op.gstPercent! : 0 });
    if (inv.totalPaise === 0) continue;
    const due = new Date(now.getTime() + INVOICE_DUE_DAYS * 86_400_000);
    const buyer = await buyerOf(db, t);
    // Software and support for a registered hospital are supplied where the hospital is; otherwise where its address on record is (IGST Act, section 12(2)).
    const place = buyer.stateCode ?? op?.stateCode ?? null;
    const away = !!op && !!place && place !== op.stateCode;
    const half = Math.round(inv.gstPaise / 2), tax = away ? { cgstPaise: 0, sgstPaise: 0, igstPaise: inv.gstPaise } : { cgstPaise: half, sgstPaise: half, igstPaise: 0 };
    const gstPaise = tax.cgstPaise + tax.sgstPaise + tax.igstPaise;
    // One at a time: the number is taken only when the invoice is really made, so the numbers have no gaps.
    created += await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('platform-invoice', 0))`;
      if (await tx.platformInvoice.findUnique({ where: { tenantId_periodStart: { tenantId: t.id, periodStart: start } }, select: { id: true } })) return 0;
      const kind = op?.gstin ? "T" : "R", fy = financialYear(now), series = op?.invoiceSeries ?? "SWA", key = documentCounter(series, kind, fy);
      const [n] = await tx.$queryRaw<{ value: number }[]>`INSERT INTO platform.document_counters (key, value) VALUES (${key}, 1) ON CONFLICT (key) DO UPDATE SET value = platform.document_counters.value + 1 RETURNING value`;
      await tx.platformInvoice.create({
        data: {
          tenantId: t.id, invoiceNo: documentNumber(series, kind, fy, n!.value), periodStart: start, periodEnd: end, planCode: t.planCode, docType: op?.gstin ? "TAX_INVOICE" : "RECEIPT",
          lines: inv.lines.map((l) => ({ ...l })), subtotalPaise: inv.subtotalPaise, gstPaise, totalPaise: inv.subtotalPaise + gstPaise, ...tax, gstPercent: op?.gstin ? op.gstPercent : null, sacCode: op?.sacCode, placeOfSupply: place,
          seller: op ? { legalName: op.legalName, address: op.address, stateCode: op.stateCode, gstin: op.gstin, email: op.email, phone: op.phone } : undefined, buyer: { ...buyer },
          dueDate: new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate())), createdAt: now,
        },
      });
      return 1;
    }, { timeout: 20_000, maxWait: 20_000 });
  }
  return { created };
}

/**
 * Trial expiry, suspension for unpaid invoices and reactivation once they are paid.
 * A hospital an operator has given more time is left alone until that moment, then follows the normal rule again.
 */
export async function enforceBilling(db: PrismaClient, now = new Date(), onlyTenants?: string[]): Promise<{ trialsEnded: number; suspended: number; reactivated: number }> {
  const scope = onlyTenants ? { id: { in: onlyTenants } } : {};
  const trials = await db.tenant.updateMany({ where: { status: "TRIAL", trialEndsAt: { lte: now }, ...scope }, data: { status: "ACTIVE" } });

  const cutoff = new Date(now.getTime() - GRACE_DAYS * 86_400_000);
  const overdue = await db.platformInvoice.findMany({ where: { status: "DUE", dueDate: { lt: cutoff }, ...(onlyTenants ? { tenantId: { in: onlyTenants } } : {}) }, select: { tenantId: true } });
  const overdueIds = [...new Set(overdue.map((o) => o.tenantId))];
  // The extra time is checked in the same statement that suspends, so an operator reactivating at this very moment is never overruled.
  const sus = overdueIds.length ? await db.tenant.updateMany({
    where: { id: { in: overdueIds }, status: "ACTIVE", OR: [{ billingGraceUntil: null }, { billingGraceUntil: { lte: now } }] },
    data: { status: "SUSPENDED", suspendedReason: "unpaid_invoice", billingGraceUntil: null, billingGraceReason: null },
  }) : { count: 0 };

  const suspended = await db.tenant.findMany({ where: { status: "SUSPENDED", suspendedReason: "unpaid_invoice", ...scope }, select: { id: true } });
  const free = suspended.filter((s) => !overdueIds.includes(s.id)).map((s) => s.id);
  const back = free.length ? await db.tenant.updateMany({ where: { id: { in: free } }, data: { status: "ACTIVE", suspendedReason: null } }) : { count: 0 };
  // Once nothing is owed the extra time has done its job; the next invoice starts afresh.
  await db.tenant.updateMany({ where: { billingGraceUntil: { not: null }, platformInvoices: { none: { status: "DUE" } }, ...scope }, data: { billingGraceUntil: null, billingGraceReason: null } });
  return { trialsEnded: trials.count, suspended: sus.count, reactivated: back.count };
}

export const planLabel = (code: keyof typeof PLANS) => PLANS[code].label;
