import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import PDFDocument from "../pdfDoc";
import { schemeImportInput } from "@hms/contracts";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { inScope, need } from "../authz";
import { checklistOf, lockClaim, today } from "../claims";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { dayOf, Letter, rs } from "../letter";
import { noteView } from "../patients";
import { claimPdf, type ClaimPaper } from "../payerPdf";
import { PdfPack, PdfUnreadable } from "../pdfJoin";
import { audit, idParam, namesOf, rs as plainRupees, sendCsv, sendPdf } from "../plant";
import { schemeRoom, schemeSteps } from "../schemes";
import { unseal } from "../sealed";
import type { FileStore } from "../storage";
import { headOf } from "../tax";
import { httpError } from "../util";
import { pageOf, pageParams } from "../paging";

const STEP: Record<string, string> = { ADMITTED: "Admitted", PREAUTH_ASKED: "Pre-authorisation asked", PREAUTH_DECIDED: "Pre-authorisation answered", DISCHARGED: "Discharged", SENT: "Claim sent", DECIDED: "Claim answered", PAID: "Paid" };
const stamp = (d: Date | null) => (d ? `${dayOf(d)}, ${d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}` : "-");
const OPEN = ["DRAFT", "PREAUTH_PENDING", "PREAUTH_QUERY", "PREAUTH_APPROVED", "ENHANCEMENT_PENDING", "ENHANCEMENT_QUERY"];
/** A pack above this is printed in parts by hand: the server holds all of it in memory. */
const PACK_BYTES = 80 * 1_048_576;

/** A picture on a page of its own, as large as it fits. */
const picture = (bytes: Buffer, title: string) => new Promise<Buffer>((resolve, reject) => {
  const pdf = new PDFDocument({ size: "A4", margin: 28, info: { Title: title } }), out: Buffer[] = [];
  pdf.on("data", (b: Buffer) => out.push(b)); pdf.on("end", () => resolve(Buffer.concat(out))); pdf.on("error", reject);
  try { pdf.image(bytes, 28, 28, { fit: [539, 786], align: "center", valign: "center" }); pdf.end(); } catch (e) { reject(e as Error); }
});

/**
 * Government schemes (PM-JAY and those of the States) inside the insurance desk: the hospital's own copy of the package list, what a claim uses of it,
 * when each step is due, what the patient may be asked to pay, and the claim as one file. Nothing is sent to a scheme from here: the desk uploads the
 * file on the scheme's own portal. The National Health Claims Exchange (NHCX) is not connected.
 */
export default async function schemeRoutes(app: FastifyInstance, { db, store, secret, claimDetail }: { db: PrismaClient; store: FileStore; secret: string; claimDetail: (req: FastifyRequest, id: string) => Promise<ClaimPaper> }) {
  const gate = featureGate(db, "insurance");
  const read = { preHandler: [gate, staffGuard("insurance:read")] }, write = { preHandler: [gate, staffGuard("insurance:write")] }, manage = { preHandler: [gate, staffGuard("insurance:manage")] };
  const scheme = async (tx: TenantTx, id: string) => { const p = await tx.payer.findUnique({ where: { id } }); if (!p) throw httpError(404, "Payer not found"); if (p.kind !== "GOVERNMENT") throw httpError(400, "Only a government scheme has a package list"); return p; };

  app.get("/insurance/payers/:id/packages", read, async (req) => {
    const { id } = idParam.parse(req.params), q = z.object({ q: z.string().trim().max(80).optional(), all: z.enum(["true"]).optional(), ...pageParams }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      await scheme(tx, id);
      const has = q.q ? { contains: q.q, mode: "insensitive" as const } : undefined, where = { payerId: id, ...(q.all ? {} : { active: true }), ...(has ? { OR: [{ code: has }, { name: has }, { specialty: has }] } : {}) };
      const [total, rows] = [await tx.schemePackage.count({ where }), await tx.schemePackage.findMany({ where, orderBy: { code: "asc" }, ...(q.page ? pageOf(q) : { skip: 0, take: 200 }), select: { id: true, code: true, name: true, specialty: true, ratePaise: true, active: true, updatedAt: true } })];
      return q.page ? { total, rows } : { total, packages: rows };
    });
  });
  // The list as the hospital has it from its scheme. A code that is there already gets the new name and rate; claims keep the rate they were made with.
  app.post("/insurance/payers/:id/packages/import", { ...manage, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = schemeImportInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    const seen = new Map<string, number>();
    i.rows.forEach((r, n) => { const k = r.code.toUpperCase(); if (seen.has(k)) throw httpError(400, `Code ${r.code} is in rows ${seen.get(k)! + 1} and ${n + 1}`, { code: "SAME_CODE", row: n + 1 }); seen.set(k, n); });
    return withTenant(db, tenantId, async (tx) => {
      const p = await scheme(tx, id);
      await tx.$queryRaw`SELECT id FROM hms.payers WHERE id = ${id}::uuid FOR UPDATE`; // two lists at once would mix
      const had = new Map((await tx.schemePackage.findMany({ where: { payerId: id } })).map((x) => [x.code, x]));
      const rows = i.rows.map((r) => ({ ...r, code: r.code.toUpperCase(), specialty: r.specialty || null })), fresh = rows.filter((r) => !had.has(r.code));
      const moved = rows.filter((r) => { const x = had.get(r.code); return x && (x.name !== r.name || x.ratePaise !== r.ratePaise || x.specialty !== r.specialty || !x.active); });
      await tx.schemePackage.createMany({ data: fresh.map((r) => ({ ...r, tenantId, payerId: id, updatedBy: sub })) });
      for (const r of moved) await tx.schemePackage.update({ where: { id: had.get(r.code)!.id }, data: { name: r.name, specialty: r.specialty, ratePaise: r.ratePaise, active: true, updatedBy: sub, updatedAt: new Date() } });
      const gone = i.replace ? await tx.schemePackage.updateMany({ where: { payerId: id, active: true, code: { notIn: rows.map((r) => r.code) } }, data: { active: false, updatedBy: sub, updatedAt: new Date() } }) : { count: 0 };
      await audit(tx, req, "scheme.packages.import", "payer", id, { payer: p.name, added: fresh.length, changed: moved.length, switchedOff: gone.count });
      return { added: fresh.length, changed: moved.length, unchanged: rows.length - fresh.length - moved.length, switchedOff: gone.count };
    });
  });

  const schemeClaim = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const c = await tx.claim.findFirst({ where: { id, ...inScope(req) }, include: { payer: true, policy: { select: { beneficiarySealed: true, memberId: true } }, admission: { select: { admittedAt: true, dischargedAt: true } }, packages: { orderBy: { addedAt: "asc" } }, patientCharges: { orderBy: { allowedAt: "asc" } }, invoice: { select: { id: true } } } });
    if (!c) throw httpError(404, "Claim not found");
    if (c.payer.kind !== "GOVERNMENT") throw httpError(400, "This claim is not on a government scheme");
    return c;
  };
  /** What the scheme adds to a claim. The claim itself is GET /insurance/claims/:id. */
  app.get("/insurance/claims/:id/scheme", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const { c, room } = await withTenant(db, staff(req).tid, async (tx) => { const c = await schemeClaim(tx, req, id); return { c, room: c.admissionId ? await schemeRoom(tx, { admissionId: c.admissionId }) : c.invoiceId ? await schemeRoom(tx, { invoiceId: c.invoiceId }) : null }; });
    const who = await namesOf(db, [...c.packages.map((p) => p.addedBy), ...c.patientCharges.map((p) => p.allowedBy)]), live = c.packages.filter((p) => !p.removedAt);
    return {
      packages: live.map((p) => ({ id: p.id, code: p.code, name: p.name, ratePaise: p.ratePaise, addedAt: p.addedAt, addedBy: who.get(p.addedBy) ?? null })), ratePaise: live.reduce((a, p) => a + p.ratePaise, 0),
      charges: c.patientCharges.map((p) => ({ id: p.id, amountPaise: p.amountPaise, reason: p.reason, at: p.allowedAt, by: who.get(p.allowedBy) ?? null })), covered: !!room, takenPaise: room?.takenPaise ?? 0, leftPaise: room?.leftPaise ?? 0,
      steps: schemeSteps(c).map((s) => ({ ...s, label: STEP[s.key] })), limits: { preauthHours: c.payer.preauthHours, submitDays: c.payer.submitDays, creditDays: c.payer.creditDays, queryDays: c.payer.queryDays },
      beneficiary: c.policy?.memberId ?? null, sealed: !!c.policy?.beneficiarySealed, canChange: OPEN.includes(c.status),
    };
  });
  app.post("/insurance/claims/:id/packages", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), { packageId } = z.object({ packageId: z.string().uuid() }).parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const c = await lockClaim(tx, id, req.access!.branchIds);
      if (c.payer.kind !== "GOVERNMENT") throw httpError(400, "This claim is not on a government scheme");
      if (!OPEN.includes(c.status)) throw httpError(409, "The claim has been sent, so its packages can no longer be changed");
      const p = await tx.schemePackage.findFirst({ where: { id: packageId, payerId: c.payerId, active: true } });
      if (!p) throw httpError(404, "That package is not on this scheme's list");
      if (await tx.claimPackage.count({ where: { claimId: id, packageId, removedAt: null } })) throw httpError(409, `${p.code} is already on this claim`);
      const row = await tx.claimPackage.create({ data: { tenantId, claimId: id, packageId, code: p.code, name: p.name, ratePaise: p.ratePaise, addedBy: sub } });
      // The code on the letter is that of all its packages.
      const codes = (await tx.claimPackage.findMany({ where: { claimId: id, removedAt: null }, orderBy: { addedAt: "asc" } })).map((x) => x.code).join(", ").slice(0, 200);
      await tx.claim.update({ where: { id }, data: { packageCode: codes } });
      await tx.claimEvent.create({ data: { tenantId, claimId: id, status: c.status, amountPaise: p.ratePaise, note: `Package ${p.code} added: ${p.name}`.slice(0, 1000), byId: sub } });
      return { id: row.id, code: row.code, name: row.name, ratePaise: row.ratePaise };
    }));
  });
  app.post("/insurance/claims/:id/packages/:rowId/remove", { ...write, config: { care: "continue" } }, async (req) => {
    const { id, rowId } = z.object({ id: z.string().uuid(), rowId: z.string().uuid() }).parse(req.params), { reason } = z.object({ reason: z.string().trim().min(3, "Say why").max(300) }).parse(req.body), { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const c = await lockClaim(tx, id, req.access!.branchIds);
      if (!OPEN.includes(c.status)) throw httpError(409, "The claim has been sent, so its packages can no longer be changed");
      const p = await tx.claimPackage.findFirst({ where: { id: rowId, claimId: id, removedAt: null } });
      if (!p) throw httpError(404, "That package is not on this claim");
      await tx.claimPackage.update({ where: { id: rowId }, data: { removedBy: sub, removedAt: new Date() } });
      const left = await tx.claimPackage.findMany({ where: { claimId: id, removedAt: null }, orderBy: { addedAt: "asc" } });
      await tx.claim.update({ where: { id }, data: { packageCode: left.map((x) => x.code).join(", ").slice(0, 200) || null } });
      await tx.claimEvent.create({ data: { tenantId, claimId: id, status: c.status, amountPaise: p.ratePaise, note: `Package ${p.code} taken off: ${reason}`, byId: sub } });
      return { removed: true };
    });
  });
  // Something outside the package, such as food for a relative. Only with a reason, by someone who manages insurance, and kept for ever.
  app.post("/insurance/claims/:id/patient-charges", { ...manage, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ amountPaise: z.number().int().min(1, "Enter the amount").max(1_000_000_000), reason: z.string().trim().min(5, "Say what the patient pays for, and why the package does not cover it").max(500) }).parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const c = await lockClaim(tx, id, req.access!.branchIds);
      if (c.payer.kind !== "GOVERNMENT") throw httpError(400, "This claim is not on a government scheme");
      const row = await tx.claimPatientCharge.create({ data: { tenantId, claimId: id, ...i, allowedBy: sub } });
      await tx.claimEvent.create({ data: { tenantId, claimId: id, status: c.status, amountPaise: i.amountPaise, note: `Patient may be asked to pay: ${i.reason}`, byId: sub } });
      await audit(tx, req, "scheme.patient_charge", "claim", id, { claimNo: c.claimNo, ...i });
      return { id: row.id, amountPaise: row.amountPaise, reason: row.reason };
    }));
  });

  /** The beneficiary's number in full, for typing it into the scheme's portal. Each look is on the audit trail. */
  app.get("/insurance/policies/:id/beneficiary", write, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const p = await tx.patientPolicy.findUnique({ where: { id }, select: { patientId: true, beneficiarySealed: true } });
      if (!p) throw httpError(404, "Policy not found");
      if (!p.beneficiarySealed) throw httpError(404, "No beneficiary number is on record");
      await noteView(tx, req, "policy.beneficiary.view", "patient", p.patientId, { policyId: id });
      return reply.header("cache-control", "private, no-store").send({ beneficiaryId: unseal(secret, "scheme-beneficiary", p.beneficiarySealed) });
    });
  });

  // One file: a page that lists everything in order, the claim's own letter, then each paper in the order of the scheme's list.
  app.get("/insurance/claims/:id/file.pdf", read, async (req, reply) => {
    const { id } = idParam.parse(req.params), { tid: tenantId } = staff(req);
    await need(req, "documents:read");
    const paper = await claimDetail(req, id);
    const got = await withTenant(db, tenantId, async (tx) => {
      const c = await schemeClaim(tx, req, id);
      const docs = await tx.claimDocument.findMany({ where: { claimId: id, removedAt: null, document: { removedAt: null } }, include: { document: true }, orderBy: { addedAt: "asc" } });
      await noteView(tx, req, "claim.file", "patient", c.patientId, { claimNo: c.claimNo });
      return { c, docs, head: await headOf(tx, tenantId, c.branchId) };
    });
    const { c, head } = got, list = checklistOf(c.payer), order = (k: string | null) => { const n = list.findIndex((x) => x.key === k); return n < 0 ? list.length : n; };
    const docs = [...got.docs].sort((a, b) => order(a.checklistKey) - order(b.checklistKey));
    if (docs.reduce((a, d) => a + d.document.sizeBytes, 0) > PACK_BYTES) throw httpError(413, "The papers on this claim are too large for one file. Open and print them one by one.");
    const full = c.policy?.beneficiarySealed ? unseal(secret, "scheme-beneficiary", c.policy.beneficiarySealed) : c.policy?.memberId ?? null;
    const parts: { label: string; title: string; pages: Buffer | null; why?: string }[] = [];
    for (const d of docs) {
      const label = list.find((x) => x.key === d.checklistKey)?.label ?? "Other paper", title = d.document.title;
      try {
        const bytes = await store.get(d.document.storageKey);
        const pages = d.document.mimeType === "application/pdf" ? bytes : ["image/jpeg", "image/png"].includes(d.document.mimeType) ? await picture(bytes, title) : null;
        if (pages) new PdfPack().add(pages);
        parts.push({ label, title, pages, ...(pages ? {} : { why: "this kind of picture cannot be put into the file" }) });
      } catch (e) { parts.push({ label, title, pages: null, why: e instanceof PdfUnreadable ? e.message : "it could not be read" }); }
    }
    const missing = list.filter((x) => !docs.some((d) => d.checklistKey === x.key));
    const d = new Letter(head, "Claim file", c.claimNo, [`Made ${dayOf(new Date())}`]);
    d.para(c.payer.name, { bold: true, size: 11 }).gap(4);
    d.heading("Beneficiary").facts([["Name", paper.patient.fullName], ["Hospital no.", paper.patient.patientNo], ["Beneficiary ID", full], ["Pre-auth no.", c.preauthNo], ["Their claim no.", c.payerClaimNo], ["Diagnosis", c.diagnosis]]);
    const live = c.packages.filter((p) => !p.removedAt);
    if (live.length) d.heading("Packages").table([{ label: "Code", w: 90 }, { label: "Package", w: 330 }, { label: "Rate", w: 100, right: true }], [...live.map((p) => [p.code, p.name, rs(p.ratePaise)]), ["", "Total", rs(live.reduce((a, p) => a + p.ratePaise, 0))]], [live.length]);
    d.heading("Dates").table([{ label: "Step", w: 200 }, { label: "Done", w: 160 }, { label: "Due by the scheme's limit", w: 160 }], schemeSteps(c).map((s) => [STEP[s.key]!, stamp(s.at), s.dueAt ? `${stamp(s.dueAt)}${s.late ? " (late)" : ""}` : "-"]));
    d.heading("In this file").table([{ label: "No.", w: 30 }, { label: "Paper", w: 330 }, { label: "", w: 160 }], [["1", "Claim letter", ""], ...parts.map((p, n) => [String(n + 2), p.title === p.label ? p.title : `${p.label}: ${p.title}`, p.pages ? "" : `Not included: ${p.why}`])]);
    if (missing.length) d.heading("Missing").para(missing.map((m) => `${m.label}${m.required ? "" : " (if there is one)"}`).join(", "));
    const pack = new PdfPack();
    pack.add(await d.finish("Prepared from the hospital's records for upload on the scheme's own portal. Nothing was sent electronically."));
    pack.add(await claimPdf("summary", { ...paper, policy: paper.policy && { ...paper.policy, memberId: full } }, head));
    for (const p of parts) if (p.pages) pack.add(p.pages);
    reply.header("x-papers-left-out", String(parts.filter((p) => !p.pages).length));
    return sendPdf(reply, `${c.claimNo}-file`, pack.finish(`Claim file ${c.claimNo}`));
  });

  app.get("/insurance/scheme-claims.csv", read, async (req, reply) => {
    const q = z.object({ payerId: z.string().uuid().optional() }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.claim.findMany({ where: { ...inScope(req), payer: { kind: "GOVERNMENT" }, ...(q.payerId ? { payerId: q.payerId } : {}) }, orderBy: { createdAt: "desc" }, take: 5000, include: { payer: true, patient: { select: { fullName: true, patientNo: true } }, policy: { select: { memberId: true } }, admission: { select: { admissionNo: true, admittedAt: true, dischargedAt: true } }, packages: { where: { removedAt: null }, orderBy: { addedAt: "asc" } }, documents: { where: { removedAt: null }, select: { checklistKey: true } } } }));
    const due = (c: (typeof rows)[number], k: string) => { const s = schemeSteps(c).find((x) => x.key === k); return [stamp(s?.at ?? null), s?.dueAt ? stamp(s.dueAt) : ""]; };
    return sendCsv(reply, `scheme-claims-${today().toISOString().slice(0, 10)}`,
      ["Claim no.", "Scheme", "Patient", "Hospital no.", "Beneficiary ID (end only)", "Admission", "Admitted", "Discharged", "Package codes", "Packages", "Package rate (Rs)", "Status", "Pre-auth no.", "Their claim no.", "Pre-auth asked", "Pre-auth due", "Pre-auth given (Rs)", "Claim sent", "Claim due", "Claimed (Rs)", "Approved (Rs)", "Received (Rs)", "Required papers missing"],
      rows.map((c) => [c.claimNo, c.payer.name, c.patient.fullName, c.patient.patientNo, c.policy?.memberId ?? "", c.admission?.admissionNo ?? "", c.admission ? stamp(c.admission.admittedAt) : "", c.admission?.dischargedAt ? stamp(c.admission.dischargedAt) : "", c.packages.map((p) => p.code).join(", "), c.packages.map((p) => p.name).join("; "), plainRupees(c.packages.reduce((a, p) => a + p.ratePaise, 0)), c.status.toLowerCase().replace(/_/g, " "),
        c.preauthNo ?? "", c.payerClaimNo ?? "", ...due(c, "PREAUTH_ASKED"), plainRupees(c.preauthApprovedPaise), ...due(c, "SENT"), plainRupees(c.claimedPaise), plainRupees(c.approvedPaise), plainRupees(c.settledPaise), checklistOf(c.payer).filter((x) => x.required && !c.documents.some((d) => d.checklistKey === x.key)).map((x) => x.label).join(", ")]));
  });
}
