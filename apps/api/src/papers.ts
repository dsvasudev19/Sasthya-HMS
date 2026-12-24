import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { TenantTx } from "@hms/db";
import { enqueue, getSettings, messagingOn, type PaperTemplate } from "@hms/notifications";

export type PaperKind = "BILL" | "RX" | "LAB";
export const PAPER_DAYS = 7;
/** A link that is opened this often is being passed around. */
export const MAX_OPENED = 30;
export const PAPER_NAME: Record<PaperKind, string> = { BILL: "bill", RX: "prescription", LAB: "report" };

export const paperHash = (token: string) => createHash("sha256").update(token).digest("hex");
const webUrl = () => (process.env["PUBLIC_WEB_URL"] ?? "http://localhost:5173").replace(/\/$/, "");
/** What staff see of a message: the link itself would open the paper for whoever reads the list. */
export const hideLinks = (body: string) => body.replace(/https?:\/\/\S+\/d\/\S+/g, "(private link)");

/**
 * Queues one paper for the patient's phone: a link that works for a week by SMS, the PDF itself on WhatsApp. The link holds a long random secret of which
 * only the hash is kept with the record; the page it opens shows nothing before it is asked to. Returns null when nothing was queued.
 */
export async function sendPaper(tx: TenantTx, o: { tenantId: string; hospital: string; patientId: string; kind: PaperKind; recordId: string; template: PaperTemplate; vars?: Record<string, string>; dedupeKey: string; by?: string }): Promise<{ channel: "SMS" | "WHATSAPP" } | null> {
  const token = randomBytes(18).toString("base64url"), id = randomUUID(), expiresAt = new Date(Date.now() + PAPER_DAYS * 86_400_000);
  const queued = await enqueue(tx, { id, tenantId: o.tenantId, patientId: o.patientId, template: o.template, dedupeKey: o.dedupeKey, expiresAt, vars: () => ({ ...o.vars, hospital: o.hospital, link: `${webUrl()}/d/${o.tenantId}/${token}` }) });
  if (!queued) return null;
  await tx.documentLink.create({ data: { tenantId: o.tenantId, patientId: o.patientId, messageId: id, kind: o.kind, recordId: o.recordId, tokenHash: paperHash(token), createdBy: o.by, expiresAt } });
  return tx.message.findUniqueOrThrow({ where: { id }, select: { channel: true } });
}

/** A receipt after a payment, where the hospital has asked for that. Several payments saved together make one message. */
export async function sendReceipt(tx: TenantTx, o: { tenantId: string; invoiceId: string; by?: string }): Promise<void> {
  if (!(await getSettings(tx, o.tenantId)).receiptAfterPayment) return;
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: o.tenantId } });
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: o.invoiceId }, select: { patientId: true, invoiceNo: true } });
  if (!inv.patientId || !(await messagingOn(tx, tenant))) return;
  const [at] = await tx.$queryRaw<{ ms: number }[]>`SELECT (extract(epoch FROM transaction_timestamp()) * 1000000)::float8 AS ms`;
  await sendPaper(tx, { tenantId: o.tenantId, hospital: tenant.name, patientId: inv.patientId, kind: "BILL", recordId: o.invoiceId, template: "PAYMENT_RECEIVED", vars: { billNo: inv.invoiceNo }, dedupeKey: `receipt:${o.invoiceId}:${at!.ms}`, by: o.by });
}
