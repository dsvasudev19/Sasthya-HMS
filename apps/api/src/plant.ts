import PDFDocument from "pdfkit";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { addDaysTo, istDate, ymdSchema } from "@hms/contracts";
import type { PrismaClient, TenantTx } from "@hms/db";
import { barcodePng } from "./codes";
import { CSV_BOM, cell, type Cell } from "./exports";
import { staff } from "./guards";
import { httpError } from "./util";

// What equipment, sterile supply and biomedical waste have in common: numbers for labels, the labels, dates and spreadsheets.

export const idParam = z.object({ id: z.string().uuid() });
export const HOUR = 3_600_000, DAY = 24 * HOUR;

/** The next number of its kind in this hospital: EQ-00042. The row is locked until the transaction ends, so two people never get the same one. */
export async function nextNo(tx: TenantTx, tenantId: string, prefix: "EQ" | "WO" | "DE" | "SS" | "SC" | "BW" | "WH" | "WA"): Promise<string> {
  const c = await tx.counter.upsert({ where: { tenantId_key: { tenantId, key: `plant:${prefix}` } }, create: { tenantId, key: `plant:${prefix}`, value: 1 }, update: { value: { increment: 1 } } });
  return `${prefix}-${String(c.value).padStart(5, "0")}`;
}
/** A code as a scanner or a person gives it. */
export const codeOf = (raw: string) => raw.trim().replace(/\s+/g, "").toUpperCase();

export const toDate = (d: string | null | undefined) => (d === undefined ? undefined : d === null ? null : new Date(`${d}T00:00:00Z`));
export const dayOf = (d: Date | null | undefined) => d?.toISOString().slice(0, 10) ?? null;
/** The day and time in India, for a printed sheet. */
export const stamp = (d: Date | null | undefined) => (d ? `${istDate(d)} ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}` : "");

/** A period on a report, both days included: the last 30 days unless asked otherwise, 13 months at most. */
export const period = z.object({ from: ymdSchema.optional(), to: ymdSchema.optional() }).transform((q) => { const to = q.to ?? istDate(); return { from: q.from ?? addDaysTo(to, -29), to }; })
  .refine((q) => q.from <= q.to, "The start date must not be after the end date").refine((q) => q.to <= addDaysTo(q.from, 400), "Choose a range of up to 13 months");

export const namesOf = async (db: PrismaClient, ids: (string | null | undefined)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
/** Somebody work can be given to: a member of this hospital's staff who is not paused. */
export async function mustBeStaff(db: PrismaClient, tenantId: string, id: string | null | undefined): Promise<void> {
  if (id && !(await db.tenantMembership.count({ where: { tenantId, identityId: id, pausedAt: null } }))) throw httpError(404, "That person is not on the staff");
}
export const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId: string, meta?: object) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });

export const sendCsv = (reply: FastifyReply, name: string, header: string[], rows: Cell[][]) =>
  reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${name}.csv"`).header("cache-control", "private, no-store").send(`${CSV_BOM}${[header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`);
export const sendPdf = (reply: FastifyReply, name: string, bytes: Buffer) => reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${name}.pdf"`).header("cache-control", "private, no-store").send(bytes);
export const rs = (paise: number) => (paise / 100).toFixed(2);

/** Sticky labels of the size the sample labels use, for a machine, an instrument set or a waste bag. */
export async function labelPdf(o: { code: string; title: string; lines: string[]; copies?: number }): Promise<Buffer> {
  const barcode = await barcodePng(o.code, { height: 10 });
  // The built-in fonts print Latin letters only; the number and its barcode are what the label is for.
  const plain = (s: string) => s.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").trim();
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: [180, 90], margins: { top: 0, left: 0, right: 0, bottom: 0 }, autoFirstPage: false, info: { Title: o.code, Producer: "Swasthya HMS" } });
    const chunks: Buffer[] = [];
    pdf.on("data", (c: Buffer) => chunks.push(c)); pdf.on("end", () => resolve(Buffer.concat(chunks))); pdf.on("error", reject);
    for (let i = 0; i < (o.copies ?? 1); i++) {
      pdf.addPage({ size: [180, 90], margin: 0 });
      pdf.fillColor("#000").font("Helvetica-Bold").fontSize(9).text(plain(o.title), 6, 5, { width: 168, height: 11, ellipsis: true });
      pdf.font("Helvetica").fontSize(7);
      o.lines.slice(0, 2).forEach((l, n) => pdf.text(plain(l), 6, 17 + n * 9, { width: 168, height: 9, ellipsis: true }));
      pdf.image(barcode, 10, 38, { width: 160, height: 40 });
      pdf.font("Helvetica-Bold").fontSize(7.5).text(o.code, 6, 80, { width: 168, align: "center", lineBreak: false });
    }
    pdf.end();
  });
}
