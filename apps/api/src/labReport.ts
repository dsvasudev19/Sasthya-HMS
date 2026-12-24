import { withTenant, type Prisma, type PrismaClient } from "@hms/db";
import { isCritical } from "./lab";
import { valueText } from "./labAlerts";
import { labReportPdf } from "./pdf";
import { httpError } from "./util";

/** Values that a released report replaced, oldest version first. */
export function amendmentsOf(o: {
  versions: { version: number; reason: string | null; issuedAt: Date; issuedBy: string | null }[];
  revisions: { itemId: string; revision: number; kind: string; reportVersion: number | null; resultValue: unknown; resultText: string | null; unit: string | null; flag: string | null }[];
  items: { id: string; testName: string }[];
}) {
  const said = (r: { resultValue: unknown; resultText: string | null; unit: string | null; flag: string | null } | undefined) => {
    const v = valueText(r);
    return v === null ? "no value" : `${v}${r!.flag && r!.flag !== "NORMAL" ? ` (${r!.flag.replace("_", " ")})` : ""}`;
  };
  return o.versions.filter((v) => v.version > 1).map((v) => ({
    version: v.version, at: v.issuedAt, reason: v.reason ?? "", issuedBy: v.issuedBy,
    changes: o.revisions.filter((r) => r.kind === "AMENDMENT" && r.reportVersion === v.version).map((r) => {
      const before = o.revisions.find((x) => x.itemId === r.itemId && x.revision === r.revision - 1);
      return { itemId: r.itemId, testName: o.items.find((i) => i.id === r.itemId)?.testName ?? "Test", from: said(before), to: said(r), wasCritical: isCritical(before?.flag) };
    }),
  }));
}

/** Builds the report as it stands now. Before release it is marked provisional, and only people working on it may open it. */
export async function labReport(db: PrismaClient, tenantId: string, where: Prisma.LabOrderWhereInput, mayPreview: boolean) {
  const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const profile = await db.tenantProfile.findUnique({ where: { tenantId } });
  const { order, issuer } = await withTenant(db, tenantId, async (tx) => {
    const order = await tx.labOrder.findFirst({
      where,
      include: {
        items: { orderBy: { testName: "asc" } }, patient: true, versions: { orderBy: { version: "asc" } }, revisions: { orderBy: { revision: "asc" } },
        branch: { select: { name: true, address: true, phone: true } },
        consultation: { select: { doctor: { select: { fullName: true } }, appointment: { select: { doctor: { select: { fullName: true } } } } } },
      },
    });
    const by = order?.versions[order.versions.length - 1]?.issuedBy;
    return { order, issuer: by ? await tx.doctorProfile.findFirst({ where: { identityId: by }, select: { registrationNo: true } }) : null };
  });
  if (!order) throw httpError(404, "Lab order not found");
  const released = order.status === "RELEASED";
  if (!released && !mayPreview) throw httpError(409, "This report has not been released yet");
  if (order.status === "CANCELLED") throw httpError(409, "This order was cancelled");
  if (!order.items.some((i) => i.resultValue !== null || i.resultText !== null)) throw httpError(409, "There are no results on this order yet");

  const last = released ? order.versions[order.versions.length - 1] : undefined;
  const people = await db.identity.findMany({ where: { id: { in: [...new Set([...order.items.map((i) => i.resultedBy), ...order.versions.map((v) => v.issuedBy)].filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } });
  const name = (id: string | null | undefined) => (id ? people.find((p) => p.id === id)?.fullName ?? null : null);
  const amendments = amendmentsOf(order);
  const amendedItems = new Set(amendments.flatMap((a) => a.changes.map((c) => c.itemId)));

  const pdf = await labReportPdf({
    hospital: {
      name: profile?.legalName || tenant.name, branchName: order.branch.name, address: profile?.addressLine1 || order.branch.address,
      phone: profile?.contactPhone || order.branch.phone, gstin: profile?.gstin,
    },
    order: { orderNo: order.orderNo, sampleBarcode: order.sampleBarcode, collectedAt: order.collectedAt, doctor: order.consultation?.doctor?.fullName ?? order.consultation?.appointment.doctor?.fullName, clinicalNotes: order.clinicalNotes },
    patient: { name: order.patient.fullName, patientNo: order.patient.patientNo, gender: order.patient.gender, dob: order.patient.dateOfBirth },
    items: order.items.map((i) => ({ testName: i.testName, unit: i.unit, refRange: i.refRange, rangeLabel: i.rangeLabel, resultText: i.resultText, resultValue: i.resultValue?.toString() ?? null, flag: i.flag, notes: i.notes, method: i.method, amended: amendedItems.has(i.id) })),
    issued: last ? { version: last.version, at: last.issuedAt, firstAt: order.versions[0]!.issuedAt, firstBy: name(order.versions[0]!.issuedBy), by: name(last.issuedBy), registrationNo: issuer?.registrationNo, verification: last.verification } : null,
    enteredBy: [...new Set(order.items.map((i) => name(i.resultedBy)).filter((x): x is string => !!x))],
    amendments: amendments.map((a) => ({ ...a, by: name(a.issuedBy) })),
  });
  return { pdf, orderNo: order.orderNo };
}
