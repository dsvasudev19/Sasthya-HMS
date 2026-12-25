// One small made-up hospital for each journey, so that they can run side by side without getting in each other's way. Everything in them is invented.
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { hashPassword } from "../../packages/auth/src";
import { createAdminDb } from "../../packages/db/src";
import { hospitalWithStaff, inTenant } from "../../packages/db/scripts/seed-people";

const db = createAdminDb(), DAY = 86_400_000, HOSPITALS = ["desk", "doctor", "pharmacy", "lab", "emergency", "insurance", "money", "staff", "radiology", "payroll", "icu", "offline", "quality"] as const;
/** The modules that are in no plan: who works there, and what the operator has to switch on. */
const ADDED: Partial<Record<(typeof HOSPITALS)[number], { feature: string; people: [key: string, role: string, name: string][] }>> = {
  radiology: { feature: "radiology", people: [["RADIOLOGIST", "RADIOLOGIST", "Dr Rohan Sample"], ["RADIOLOGIST_2", "RADIOLOGIST", "Dr Tara Sample"], ["RADIOGRAPHER", "RADIOGRAPHER", "Vijay Sample"]] },
  payroll: { feature: "payroll", people: [["ACCOUNTANT", "ACCOUNTANT", "Suman Sample"]] },
  icu: { feature: "icu", people: [] },
  quality: { feature: "quality", people: [["QUALITY", "QUALITY", "Qamar Sample"]] },
};
let phone = 6_100_000_000 + randomBytes(3).readUIntBE(0, 3) * 50;

async function hospital(key: (typeof HOSPITALS)[number]) {
  const tag = `${key}${randomBytes(2).toString("hex")}`, h = await hospitalWithStaff(db, { slug: `e2e-${tag}`, name: `Sample ${key[0]!.toUpperCase()}${key.slice(1)} Hospital`, tag }), { tenantId, branchId } = h;
  const who = (role: string) => h.people.filter((p) => p.role === role), nurse = who("NURSE")[0]!.id;
  const added: Record<string, { id: string; name: string; login: string; password: string }> = {}, extra = ADDED[key];
  if (extra) await db.tenantFeatureOverride.create({ data: { tenantId, feature: extra.feature, enabled: true, setBy: who("OWNER")[0]!.id } });
  for (const [k, role, name] of extra?.people ?? []) {
    const login = `${k.toLowerCase()}.${tag}@demo.invalid`, password = `Pw-${randomBytes(9).toString("base64url")}`, i = await db.identity.create({ data: { email: login, fullName: name, passwordHash: await hashPassword(password) } });
    await db.tenantMembership.create({ data: { tenantId, identityId: i.id, role } });
    added[k] = { id: i.id, name, login, password };
  }
  return inTenant(db, tenantId, async (tx) => {
    // The second doctor keeps hours, every day; the first one is booked for any time.
    const p = await tx.doctorProfile.create({ data: { tenantId, identityId: who("DOCTOR")[1]!.id, displayName: "Dr Diya Demo", specialty: "Paediatrics", feeInPersonPaise: 40_000, slotMinutes: 15 } });
    await tx.doctorSchedule.createMany({ data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ tenantId, doctorId: p.id, branchId, weekday, startMinute: 9 * 60, endMinute: 17 * 60 })) });
    const patients = [];
    for (const [i, fullName] of ["Asha Example", "Bharat Example", "Chitra Example"].entries()) patients.push(await tx.patient.create({ data: { tenantId, patientNo: `E2E-${String(i + 1).padStart(6, "0")}`, fullName, gender: i % 2 ? "MALE" : "FEMALE", dateOfBirth: new Date(Date.UTC(1980 + i * 7, i, 3)), phone: String(phone++), reminderOptOut: true, allergyStatus: "NONE_KNOWN", allergyConfirmedBy: nurse, allergyConfirmedAt: new Date() } }));
    await tx.counter.create({ data: { tenantId, key: "patient", value: patients.length } });
    const medicines = [];
    for (const [name, genericName, strength, pricePaise, qty] of [["Paracetamol", "Paracetamol", "500 mg", 200, 1000], ["Amoxicillin", "Amoxicillin", "500 mg", 900, 500], ["Cetirizine", "Cetirizine", "10 mg", 300, 400]] as const) {
      const m = await tx.medicine.create({ data: { tenantId, name, genericName, strength, pricePaise, reorderLevel: 20 } }), b = await tx.stockBatch.create({ data: { tenantId, branchId, medicineId: m.id, batchNo: `B-${name.slice(0, 3).toUpperCase()}`, expiryDate: new Date(Date.now() + 400 * DAY), qtyReceived: qty, qtyOnHand: qty, costPaise: Math.round(pricePaise * 0.7) } });
      await tx.stockMovement.create({ data: { tenantId, branchId, medicineId: m.id, batchId: b.id, type: "RECEIPT", qty, note: "Opening stock" } });
      medicines.push({ id: m.id, name, qty, pricePaise });
    }
    const ward = await tx.ward.create({ data: { tenantId, branchId, name: "General ward", kind: "GENERAL", dailyRatePaise: 150_000 } });
    await tx.bed.createMany({ data: ["G-1", "G-2", "G-3"].map((code) => ({ tenantId, wardId: ward.id, code })) });
    // The hospital's own prices for an emergency; without them nothing is charged for one.
    if (key === "emergency") for (const [code, pricePaise] of [["ER_REGISTRATION", 20_000], ["ER_CONSULT", 50_000]] as const) await tx.feeItem.updateMany({ where: { code }, data: { pricePaise } });
    if (key === "insurance") await tx.payer.create({ data: { tenantId, name: "Sample Health TPA", kind: "TPA", creditDays: 30 } });
    if (key === "radiology") {
      await tx.imagingStudy.create({ data: { tenantId, code: "XCHEST", name: "X-ray chest PA", modality: "DX", pricePaise: 50_000 } });
      for (const k of ["RADIOLOGIST", "RADIOLOGIST_2"]) await tx.doctorProfile.create({ data: { tenantId, identityId: added[k]!.id, displayName: added[k]!.name, specialty: "Radiology", registrationNo: `SAMPLE-${k.length}`, active: false } });
    }
    return { tenantId, branchId, name: `Sample ${key[0]!.toUpperCase()}${key.slice(1)} Hospital`, people: Object.fromEntries(["OWNER", "ADMIN", "DOCTOR", "NURSE", "RECEPTIONIST", "PHARMACIST", "CASHIER", "PATHOLOGIST", "LAB_TECH"].map((r) => [r, who(r)[0]!]).concat(Object.entries(added) as never)), patients: patients.map((x) => ({ id: x.id, fullName: x.fullName, patientNo: x.patientNo, phone: x.phone! })), medicines };
  });
}

const password = `Op-${randomBytes(9).toString("base64url")}`, operator = await db.identity.create({ data: { email: "operator@e2e.invalid", fullName: "Olga Operator", passwordHash: await hashPassword(password) } });
await db.platformAdmin.create({ data: { identityId: operator.id } });
const hospitals = Object.fromEntries(await Promise.all(HOSPITALS.map(async (k) => [k, await hospital(k)] as const)));
writeFileSync(process.env["E2E_WORLD"]!, JSON.stringify({ hospitals, operator: { login: "operator@e2e.invalid", password } }), { mode: 0o600 });
await db.$disconnect();
