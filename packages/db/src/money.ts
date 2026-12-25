import { withTenant, type PrismaClient, type TenantTx } from "./index";

export interface MoneySettings {
  /** Refuse cash of `cashLimitPaise` or more from one person in a day, on one bill, or for one stay. */
  cashLimitOn: boolean;
  cashLimitPaise: number;
  /** The most each role may take off a bill by itself, in percent. Above it a second person approves. */
  discountCeilings: Record<string, number>;
  /** How much of what it bills the hospital aims to collect, in percent. Null until someone sets it: then nothing is called too low. */
  collectionTargetPercent: number | null;
}
/**
 * Two lakh rupees is the amount in section 186(1) of the Income-tax Act, 2025, in force since 1 April 2026 (section 269ST of the 1961 Act before
 * that): "No person shall receive an amount of Rs. 200000 or more (a) in aggregate from a person in a day; or (b) in respect of a single
 * transaction; or (c) in respect of transactions relating to one event or occasion from a person", except through an account payee cheque or bank
 * draft, electronic clearing through a bank account, or another prescribed electronic mode.
 * Text: https://www.incometaxindia.gov.in/w/section-186-41 and, for the date, https://www.incometaxindia.gov.in/w/section-1-1
 *
 * The discount ceilings are only a cautious starting point for the hospital to change. They come from no law or standard.
 */
export const DEFAULT_MONEY_SETTINGS: MoneySettings = { cashLimitOn: true, cashLimitPaise: 20_000_000, discountCeilings: { OWNER: 100, ADMIN: 10 }, collectionTargetPercent: null };
export const DEFAULT_CEILING = 5;

export async function getMoneySettings(tx: TenantTx, tenantId: string): Promise<MoneySettings> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "money" } } });
  const saved = (row?.value as Partial<MoneySettings> | undefined) ?? {};
  return { ...DEFAULT_MONEY_SETTINGS, ...saved, discountCeilings: { ...DEFAULT_MONEY_SETTINGS.discountCeilings, ...saved.discountCeilings } };
}
export async function saveMoneySettings(tx: TenantTx, tenantId: string, s: MoneySettings): Promise<void> {
  await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: "money" } }, update: { value: { ...s } }, create: { tenantId, key: "money", value: { ...s } } });
}
/** Someone with several roles has the highest of their ceilings. */
export const ceilingFor = (s: MoneySettings, roles: string[]): number => Math.max(0, ...roles.map((r) => s.discountCeilings[r] ?? DEFAULT_CEILING));

/** Forgets kept answers past their date. They hold names and amounts, so they are not kept longer than they are useful. */
/** Bills nobody came back to. They are shown for a day, and hold a customer's name. */
export async function purgeHeldBills(db: PrismaClient, now = new Date(), onlyTenants?: string[]): Promise<number> {
  let n = 0;
  for (const t of await db.tenant.findMany({ where: onlyTenants ? { id: { in: onlyTenants } } : {}, select: { id: true } }))
    n += (await withTenant(db, t.id, (tx) => tx.heldBill.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 86_400_000) } } }))).count;
  return n;
}
export async function purgeIdempotencyKeys(db: PrismaClient, now = new Date(), onlyTenants?: string[]): Promise<number> {
  let n = 0;
  for (const t of await db.tenant.findMany({ where: onlyTenants ? { id: { in: onlyTenants } } : {}, select: { id: true } }))
    n += (await withTenant(db, t.id, (tx) => tx.idempotencyKey.deleteMany({ where: { expiresAt: { lt: now } } }))).count;
  return n;
}
