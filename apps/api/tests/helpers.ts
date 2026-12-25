import { randomBytes } from "node:crypto";
import { hashPassword } from "@hms/auth";
import { createAdminDb, createDb } from "@hms/db";
import { ConsoleProvider, type MessageProvider } from "@hms/notifications";
import { ensureMainBranch, ensureSystemRoles } from "@hms/db/access";
import { ensureDefaultCardPlans, ensureDefaultFeeItems, ensureDefaultLabTests } from "@hms/db/defaults";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AbdmPlatform } from "../src/abdm/config";
import { buildApp } from "../src/app";
import { LocalFileStore } from "../src/storage";

/** One throwaway, encrypted document store per test process. */
export const testStore = new LocalFileStore(mkdtempSync(path.join(tmpdir(), "hms-docs-")), "ab".repeat(32));

export const PASSWORD = "Test@12345";
const tag = () => randomBytes(3).toString("hex");

// Fixtures are created and removed as the owner role (hms_migrator); the app under test uses the DML-only role.
export const admin = createAdminDb();
export const appDb = createDb();

export const provider = new ConsoleProvider();

// A made-up video server, so that a test can open a room. Nothing is ever sent to it.
process.env["TELE_BASE_URL"] ??= "https://video.example.org";
export const APP_SECRET = "test-secret-test-secret-test-secret-1234";

/** `devCodes` returns one-time codes in the answer. Operators in these tests sign in with a password alone unless a test is about their second step. */
export async function makeApp(o: { abdm?: AbdmPlatform; video?: boolean; messagingLive?: boolean; devCodes?: boolean; operatorSecondStep?: boolean; provider?: MessageProvider } = {}) {
  return buildApp(appDb, { jwtSecret: APP_SECRET, abdm: o.abdm, video: o.video, provider: o.provider ?? provider, store: testStore, rateLimit: false, systemLog: false, logger: false, messagingLive: o.messagingLive, devCodes: o.devCodes ?? true, operatorSecondStep: o.operatorSecondStep ?? false });
}

export interface Fixture {
  tenantId: string;
  slug: string;
  receptionist: { phone: string; id: string };
  doctor: { phone: string; id: string };
  extra: string[];
}

let phoneSeq = Math.floor(Math.random() * 90_000_000) + 10_000_000;
export const newPhone = () => `7${String(phoneSeq++).padStart(9, "0")}`;

export type StaffRole = string;

export async function addStaff(f: Fixture, role: StaffRole, fullName: string): Promise<{ phone: string; id: string }> {
  const phone = newPhone();
  const identity = await admin.identity.create({ data: { phone, fullName, passwordHash: await hashPassword(PASSWORD) } });
  await admin.tenantMembership.create({ data: { tenantId: f.tenantId, identityId: identity.id, role } });
  f.extra.push(identity.id);
  return { phone, id: identity.id };
}

export async function makeTenant(name: string): Promise<Fixture> {
  const slug = `t-${name}-${tag()}`;
  const tenant = await admin.tenant.create({ data: { slug, name: `Test ${name}`, kind: "HOSPITAL", status: "ACTIVE", planCode: "STARTER" } });
  await ensureSystemRoles(admin, tenant.id);
  const hash = await hashPassword(PASSWORD);
  const mk = async (role: "RECEPTIONIST" | "DOCTOR", fullName: string) => {
    const phone = newPhone();
    const identity = await admin.identity.create({ data: { phone, fullName, passwordHash: hash } });
    await admin.tenantMembership.create({ data: { tenantId: tenant.id, identityId: identity.id, role } });
    return { phone, id: identity.id };
  };
  const receptionist = await mk("RECEPTIONIST", `Desk ${name}`);
  const doctor = await mk("DOCTOR", `Dr ${name}`);
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenant.id}, true)`;
    await ensureMainBranch(tx, tenant.id, `Test ${name}`);
    await ensureDefaultCardPlans(tx, tenant.id);
    await ensureDefaultFeeItems(tx, tenant.id);
    await ensureDefaultLabTests(tx, tenant.id);
  });
  return { tenantId: tenant.id, slug, receptionist, doctor, extra: [] };
}

/** Switches on modules that are in no plan, the way an operator does. */
export const switchOn = (f: Fixture, ...features: string[]) => admin.tenantFeatureOverride.createMany({ data: features.map((feature) => ({ tenantId: f.tenantId, feature, enabled: true, setBy: f.receptionist.id })) });

/** Someone asked and there are none: the everyday starting point for a test that is not about allergies. */
export async function noKnownAllergies<P extends { id: string }>(f: Fixture, patient: P): Promise<P> {
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`;
    await tx.patient.update({ where: { id: patient.id }, data: { allergyStatus: "NONE_KNOWN", allergyConfirmedBy: f.doctor.id, allergyConfirmedAt: new Date() } });
  });
  return patient;
}

export async function cleanupTenant(f: Fixture) {
  await admin.messageRef.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.jobState.deleteMany({ where: { scope: f.tenantId } });
  await admin.staffInvite.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.passwordReset.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.staffBranch.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.userAccessOverride.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.tenantFeatureOverride.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.tenantAgreement.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.tenantProfile.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.tenantLimits.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.tenantSecurity.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`;
    for (const t of ["incidentNote", "qualityAction", "incident", "qualityMeeting", "qualityDocumentRead", "qualityDocumentVersion", "qualityDocument", "visitField", "claimPatientCharge", "claimPackage", "schemePackage"] as const) await (tx[t] as unknown as { deleteMany(): Promise<unknown> }).deleteMany();
    await tx.offlineEntry.deleteMany();
    await tx.offlinePerson.deleteMany();
    await tx.offlineComputer.deleteMany();
    await tx.waitingDisplay.deleteMany();
    await tx.heldBill.deleteMany();
    await tx.payerShareMove.deleteMany();
    await tx.abdmGatewayRequest.deleteMany();
    await tx.abdmExchange.deleteMany();
    await tx.abdmExternalRecord.deleteMany();
    await tx.abdmTransfer.deleteMany();
    await tx.abdmConsentArtifact.deleteMany();
    await tx.abdmConsentRequest.deleteMany();
    await tx.abdmLinkSession.deleteMany();
    await tx.abdmLinkToken.deleteMany();
    await tx.abdmProfileShare.deleteMany();
    await tx.abdmAbhaSession.deleteMany();
    await tx.abdmCareContext.deleteMany();
    await tx.abdmFacilityConfig.deleteMany();
    await tx.bloodReaction.deleteMany();
    await tx.bloodIssue.deleteMany();
    await tx.bloodCrossmatch.deleteMany();
    await tx.bloodGrouping.deleteMany();
    await tx.bloodOverride.deleteMany();
    await tx.bloodRequest.deleteMany();
    await tx.bloodUnit.deleteMany();
    await tx.bloodTest.deleteMany();
    await tx.bloodDonation.deleteMany();
    await tx.bloodDeferral.deleteMany();
    await tx.bloodDonor.deleteMany();
    await tx.bloodCentre.deleteMany();
    await tx.dietServing.deleteMany();
    await tx.dietNote.deleteMany();
    await tx.dietOrder.deleteMany();
    await tx.dietType.deleteMany();
    await tx.ambulanceTrip.deleteMany();
    await tx.ambulanceDocument.deleteMany();
    await tx.ambulanceVehicle.deleteMany();
    await tx.ambulanceDriver.deleteMany();
    await tx.payslipLine.deleteMany();
    await tx.payslip.deleteMany();
    await tx.payrollRun.deleteMany();
    await tx.payrollRule.deleteMany();
    await tx.salaryStructure.deleteMany();
    await tx.payProfile.deleteMany();
    for (const t of [tx.deviceEvent, tx.surgeryItem, tx.sterileIssue, tx.sterilePack, tx.sterileCycle, tx.instrumentSet, tx.steriliser, tx.assetCondemnation, tx.assetEvent, tx.assetDowntime, tx.assetWorkPart, tx.assetWorkOrder, tx.assetSchedule, tx.assetDocument, tx.asset, tx.wasteBag, tx.wasteHandover, tx.wasteAccident, tx.needleStickCount]) await (t as { deleteMany(): Promise<unknown> }).deleteMany();
    await tx.packageUse.deleteMany();
    await tx.patientPackageItem.deleteMany();
    await tx.patientPackage.deleteMany();
    await tx.carePackageItem.deleteMany();
    await tx.carePackage.deleteMany();
    await tx.companyAllocation.deleteMany();
    await tx.companyReceipt.deleteMany();
    await tx.companyStatementLine.deleteMany();
    await tx.companyStatement.deleteMany();
    await tx.companyCharge.deleteMany();
    await tx.companyMember.deleteMany({ where: { employeeId: { not: null } } });
    await tx.companyMember.deleteMany();
    await tx.companyRate.deleteMany();
    await tx.companyAccount.deleteMany();
    await tx.invoiceCredit.deleteMany();
    await tx.claimAppeal.deleteMany();
    await tx.claimDeduction.deleteMany();
    await tx.claimSettlement.deleteMany();
    await tx.payerRemittance.deleteMany();
    await tx.claimDocument.deleteMany();
    await tx.claimQuery.deleteMany();
    await tx.eligibilityCheck.deleteMany();
    await tx.idempotencyKey.deleteMany();
    await tx.unmatchedPayment.deleteMany();
    await tx.discountApproval.deleteMany();
    await tx.admissionCharge.deleteMany();
    await tx.advanceAllocation.deleteMany();
    await tx.advanceRefund.deleteMany();
    for (const t of ["imagingFile", "imagingAlert", "imagingReport", "imagingFormF", "imagingOrder", "imagingRoom", "imagingStudy", "codeFavourite", "diagnosisCode", "codeSet", "diagnosis", "procedureDone", "recordDeficiency", "recordFileItem", "recordMovement", "recordAmendment", "recordRelease", "recordFile", "registerChange", "mlcCase", "birthEntry", "deathEntry"] as const) await (tx[t] as { deleteMany(): Promise<unknown> }).deleteMany();
    await tx.claimEvent.deleteMany();
    await tx.claim.deleteMany();
    await tx.patientPolicy.deleteMany();
    await tx.payer.deleteMany();
    await tx.chargeDecision.deleteMany();
    await tx.careCharge.deleteMany();
    await tx.admissionCharge.deleteMany();
    await tx.patientMerge.deleteMany();
    while ((await tx.surgeryCheck.deleteMany({ where: { correctedBy: { is: null } } })).count) { /* until none is left */ }
    await tx.surgery.deleteMany();
    await tx.theatre.deleteMany();
    await tx.safetyOverride.deleteMany({ where: { medicineOrderId: { not: null } } });
    // Corrections point at what they correct, and may themselves be corrected: the newest go first.
    while ((await tx.icuInfusionRate.deleteMany({ where: { correctedBy: { is: null } } })).count) { /* until none is left */ }
    await tx.icuInfusion.deleteMany();
    while ((await tx.medicineDose.deleteMany({ where: { correctedBy: { is: null } } })).count) { /* until none is left */ }
    while ((await tx.medicineOrder.deleteMany({ where: { replacedBy: { is: null } } })).count) { /* until none is left */ }
    await tx.erEntry.deleteMany({ where: { correctsId: { not: null } } });
    await tx.erEntry.deleteMany();
    await tx.erVisit.deleteMany();
    await tx.shift.deleteMany();
    await tx.attendance.deleteMany();
    await tx.leaveRequest.deleteMany();
    await tx.doctorShare.deleteMany();
    await tx.doctorPayout.deleteMany();
    await tx.feedback.deleteMany();
    await tx.reportRun.deleteMany();
    await tx.reportSchedule.deleteMany();
    await tx.patientAdvance.deleteMany();
    await tx.safetyOverride.deleteMany({ where: { admissionId: { not: null } } });
    await tx.dischargePlan.deleteMany();
    await tx.shiftHandover.deleteMany();
    while ((await tx.fluidEntry.deleteMany({ where: { correctedBy: { is: null } } })).count) { /* until none is left */ }
    await tx.icuDeviceReading.deleteMany();
    await tx.icuDeviceBed.deleteMany();
    await tx.icuDevice.deleteMany();
    await tx.icuScore.deleteMany();
    await tx.icuGoal.deleteMany();
    while ((await tx.icuBundleCheck.deleteMany({ where: { correctedBy: { is: null } } })).count) { /* until none is left */ }
    await tx.icuBundle.deleteMany();
    await tx.icuLine.deleteMany();
    await tx.icuVentilation.deleteMany();
    await tx.icuLimit.deleteMany();
    while ((await tx.icuReading.deleteMany({ where: { correctedBy: { is: null } } })).count) { /* until none is left */ }
    await tx.deteriorationAlert.deleteMany();
    await tx.observationPlan.deleteMany();
    while ((await tx.admissionNote.deleteMany({ where: { correctedBy: { is: null } } })).count) { /* until none is left */ }
    await tx.bedStay.deleteMany();
    await tx.admission.deleteMany();
    await tx.bed.deleteMany();
    await tx.ward.deleteMany();
    await tx.task.deleteMany();
    await tx.labOrderItem.updateMany({ where: { outsideDocumentId: { not: null } }, data: { outsideDocumentId: null } });
    await tx.patientDocument.deleteMany();
    await tx.teleSession.deleteMany();
    await tx.creditNoteLine.deleteMany();
    await tx.creditNote.deleteMany();
    await tx.saleReturnLine.deleteMany();
    await tx.saleReturn.deleteMany();
    await tx.supplierPayment.deleteMany();
    await tx.goodsReceiptLine.deleteMany();
    await tx.goodsReceipt.deleteMany();
    await tx.purchaseOrderLine.deleteMany();
    await tx.purchaseOrder.deleteMany();
    await tx.supplier.deleteMany();
    await tx.whatsappConsent.deleteMany();
    await tx.documentLink.deleteMany();
    await tx.summarySubscriber.deleteMany();
    await tx.summarySend.deleteMany();
    await tx.accountingExport.deleteMany();
    await tx.message.deleteMany();
    await tx.pushMessage.deleteMany();
    await tx.tenantSetting.deleteMany();
    await tx.labResultAlert.deleteMany();
    await tx.labMachineResult.deleteMany();
    await tx.labControlResult.deleteMany();
    await tx.labControlTarget.deleteMany();
    await tx.labControl.deleteMany();
    await tx.labMachineCode.deleteMany();
    await tx.labQcNote.deleteMany();
    await tx.labMachine.deleteMany();
    await tx.labResultRevision.deleteMany();
    await tx.labReportVersion.deleteMany();
    await tx.labTestRange.deleteMany();
    await tx.labOrderItem.deleteMany();
    await tx.labOrder.deleteMany();
    await tx.labTest.deleteMany();
    await tx.safetyOverride.deleteMany();
    await tx.interactionRule.deleteMany();
    await tx.patientAllergy.deleteMany();
    await tx.dispenseLine.deleteMany();
    await tx.dispense.deleteMany();
    await tx.stockMovement.deleteMany();
    await tx.stockBatch.deleteMany();
    await tx.consultationAmendment.deleteMany();
    await tx.doctorShortcut.deleteMany();
    await tx.prescriptionItem.deleteMany();
    await tx.consultation.deleteMany();
    await tx.refund.deleteMany();
    await tx.paymentLink.deleteMany();
    await tx.payment.deleteMany({ where: { reversesId: { not: null } } });
    await tx.payment.deleteMany();
    await tx.invoiceLine.deleteMany();
    await tx.medicine.deleteMany();
    await tx.invoice.deleteMany();
    await tx.posShift.deleteMany();
    await tx.dailyClosing.deleteMany();
    await tx.feeItem.deleteMany();
    await tx.counter.deleteMany();
    await tx.benefitUsage.deleteMany();
    await tx.cardSubscription.deleteMany();
    await tx.healthCardMember.deleteMany();
    await tx.healthCard.deleteMany();
    await tx.healthCardPlan.deleteMany();
    await tx.appointment.deleteMany();
    await tx.deviceEntry.deleteMany();
    await tx.familyLink.deleteMany();
    await tx.patientRequest.deleteMany();
    await tx.pharmacyOrder.deleteMany();
    await tx.patient.updateMany({ where: { mergedIntoId: { not: null } }, data: { mergedIntoId: null, mergedAt: null } });
    await tx.patient.deleteMany();
    await tx.searchKey.deleteMany();
    await tx.auditLog.deleteMany();
    await tx.doctorLeave.deleteMany();
    await tx.doctorSchedule.deleteMany();
    await tx.doctorProfile.deleteMany();
    await tx.branch.deleteMany();
  });
  await admin.tenantPolicy.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.platformInvoice.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.tenantPlanPrice.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.patientLink.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.tenantMembership.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.tenantRole.deleteMany({ where: { tenantId: f.tenantId } });
  await admin.tenant.delete({ where: { id: f.tenantId } });
  await admin.refreshToken.deleteMany({ where: { identityId: { in: [f.receptionist.id, f.doctor.id, ...f.extra] } } });
  await admin.identityMfa.deleteMany({ where: { identityId: { in: [f.receptionist.id, f.doctor.id, ...f.extra] } } });
  await admin.identity.deleteMany({ where: { id: { in: [f.receptionist.id, f.doctor.id, ...f.extra] } } });
}

export async function cleanupIdentities(phones: string[]) {
  await admin.patientLink.deleteMany({ where: { identity: { phone: { in: phones } } } });
  await admin.refreshToken.deleteMany({ where: { identity: { phone: { in: phones } } } });
  await admin.identityMfa.deleteMany({ where: { identity: { phone: { in: phones } } } });
  await admin.identity.deleteMany({ where: { phone: { in: phones } } });
  await admin.otpChallenge.deleteMany({ where: { phone: { in: phones } } });
}

type App = Awaited<ReturnType<typeof makeApp>>;

export async function staffToken(app: App, phone: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/auth/login", payload: { phone, password: PASSWORD } });
  if (res.statusCode !== 200) throw new Error(`login failed: ${res.body}`);
  return res.json().token;
}

export const auth = (token: string) => ({ authorization: `Bearer ${token}` });

export async function patientToken(app: App, phone: string): Promise<string> {
  const req = await app.inject({ method: "POST", url: "/patient/otp/request", payload: { phone } });
  // An app built without devCodes answers without the code; then it is read from the message, as a person would.
  const code = req.json().devCode ?? /\d{6}/.exec(provider.sent.findLast((m) => m.to.endsWith(phone))?.body ?? "")?.[0];
  const res = await app.inject({ method: "POST", url: "/patient/otp/verify", payload: { phone, code } });
  if (res.statusCode !== 200) throw new Error(`otp failed: ${res.body}`);
  return res.json().token;
}

/** Accepts an invitation as somebody who has never used Swasthya, the way the link does. `invited` is the answer of POST /team. */
export async function acceptInvite(app: App, invited: { link: string }, password = PASSWORD): Promise<{ token: string; id: string }> {
  const res = await app.inject({ method: "POST", url: "/auth/invites/accept", payload: { token: invited.link.split("#")[1], password } });
  if (res.statusCode !== 201) throw new Error(`invitation not accepted: ${res.body}`);
  return { token: res.json().token, id: res.json().user.id };
}
