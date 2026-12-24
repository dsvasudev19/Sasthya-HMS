import { withTenant, type PrismaClient } from "@hms/db";
import { labReport } from "./labReport";
import { MAX_OPENED, paperHash, PAPER_NAME, type PaperKind } from "./papers";
import { patientBillPdf } from "./patientBill";
import { buildPrescription } from "./routes/rx";
import { httpError } from "./util";

/** The paper as it stands now: a corrected report opens as corrected, a cancelled bill or a report taken back does not open at all. */
async function paperPdf(db: PrismaClient, tenantId: string, l: { kind: string; recordId: string; patientId: string }): Promise<{ bytes: Buffer; filename: string }> {
  // Still this patient's: the record may have been joined with another one since, in which case both moved.
  if (l.kind === "LAB") { const r = await labReport(db, tenantId, { id: l.recordId, patientId: l.patientId, status: "RELEASED" }, false); return { bytes: r.pdf, filename: `report-${r.orderNo}.pdf` }; }
  if (l.kind === "RX") { const r = await withTenant(db, tenantId, async (tx) => { if (!(await tx.consultation.count({ where: { id: l.recordId, patientId: l.patientId } }))) throw httpError(404, "Not found"); return buildPrescription(db, tenantId, tx, l.recordId, { completedOnly: true }); }); return { bytes: r.bytes, filename: `${r.name}.pdf` }; }
  const live = await withTenant(db, tenantId, (tx) => tx.invoice.count({ where: { id: l.recordId, patientId: l.patientId, status: { not: "VOID" } } }));
  if (!live) throw httpError(404, "This bill was cancelled");
  const b = await patientBillPdf(db, tenantId, l.recordId);
  return { bytes: b.pdf, filename: `${b.name}.pdf` };
}

/** For the worker: the PDF of a message that goes by WhatsApp. */
export async function paperOf(db: PrismaClient, tenantId: string, messageId: string): Promise<{ bytes: Uint8Array; filename: string } | null> {
  const l = await withTenant(db, tenantId, (tx) => tx.documentLink.findFirst({ where: { messageId } }));
  if (!l) return null;
  try { return await paperPdf(db, tenantId, l); } catch (e) { const status = (e as { statusCode?: number }).statusCode; if (status === 404 || status === 409) return null; throw e; }
}

const findLink = async (db: PrismaClient, tenantId: string, token: string) => {
  const l = await withTenant(db, tenantId, (tx) => tx.documentLink.findUnique({ where: { tenantId_tokenHash: { tenantId, tokenHash: paperHash(token) } } }));
  if (!l) throw httpError(404, "This link does not work");
  if (l.expiresAt < new Date() || l.opened >= MAX_OPENED) throw httpError(410, "This link has expired. Ask the hospital to send it again.");
  return l;
};
export async function peekPaper(db: PrismaClient, tenantId: string, token: string) {
  const l = await findLink(db, tenantId, token), t = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } });
  return { hospital: t.name, paper: PAPER_NAME[l.kind as PaperKind], expiresAt: l.expiresAt };
}
export async function openPaper(db: PrismaClient, tenantId: string, token: string) {
  const l = await findLink(db, tenantId, token), pdf = await paperPdf(db, tenantId, l);
  await withTenant(db, tenantId, (tx) => tx.documentLink.update({ where: { id: l.id }, data: { opened: { increment: 1 }, openedAt: new Date() } }));
  return pdf;
}
