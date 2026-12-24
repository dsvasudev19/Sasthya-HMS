// `pnpm db:seed:demo`: a small made-up hospital to look around in on your own computer. Every name, number and result here is invented.
import "dotenv/config";
import { createAdminDb } from "../src";
import { hospitalWithStaff, inTenant, printPeople, refuseProduction } from "./seed-people";

refuseProduction("The demo hospital");
const db = createAdminDb(), DAY = 86_400_000;
const pick = <T>(xs: readonly T[], i: number) => xs[i % xs.length]!;
const at = (days: number, hour: number, minute = 0) => new Date(new Date(new Date(Date.now() + 5.5 * 3_600_000 + days * DAY).toISOString().slice(0, 10) + "T00:00:00+05:30").getTime() + (hour * 60 + minute) * 60_000);

async function main() {
  const tag = Date.now().toString(36).slice(-4);
  const h = await hospitalWithStaff(db, { slug: `demo-${tag}`, name: `Demo Hospital ${tag.toUpperCase()} (made-up data)`, tag });
  const { tenantId, branchId } = h, who = (r: string) => h.people.filter((p) => p.role === r).map((p) => p.id), [d1, d2] = who("DOCTOR") as [string, string], desk = who("RECEPTIONIST")[0]!;
  await inTenant(db, tenantId, async (tx) => {
    // Nothing is ever sent to these made-up numbers: every automatic message is off, and every patient has opted out of reminders.
    await tx.tenantSetting.create({ data: { tenantId, key: "messaging", value: { appointmentConfirmed: false, appointmentReminder: false, followUpReminder: false, cardExpiry: false, reportReady: false } } });
    for (const [i, id] of [d1, d2].entries()) {
      const p = await tx.doctorProfile.create({ data: { tenantId, identityId: id, displayName: i ? "Dr Diya Demo" : "Dr Dev Demo", specialty: i ? "Paediatrics" : "General medicine", feeInPersonPaise: 50_000, slotMinutes: 15 } });
      await tx.doctorSchedule.createMany({ data: [1, 2, 3, 4, 5, 6].map((weekday) => ({ tenantId, doctorId: p.id, branchId, weekday, startMinute: 9 * 60, endMinute: 17 * 60 })) });
    }
    const names = ["Asha", "Bharat", "Chitra", "Dinesh", "Esha", "Farhan", "Gita", "Harish", "Indu", "Jatin", "Kavya", "Lokesh", "Meera", "Naveen", "Ojas", "Pooja", "Qadir", "Rekha", "Suresh", "Tara", "Uday", "Vani", "Waseem", "Yamini"];
    const patients = [];
    for (const [i, n] of names.entries()) patients.push(await tx.patient.create({ data: { tenantId, patientNo: `DEM-${String(i + 1).padStart(6, "0")}`, fullName: `${n} Example`, gender: i % 2 ? "MALE" : "FEMALE", dateOfBirth: new Date(Date.UTC(1950 + ((i * 7) % 70), i % 12, 1 + (i % 28))), phone: `60000${String(i + 1).padStart(5, "0")}`, reminderOptOut: true, allergyStatus: "NONE_KNOWN", allergyConfirmedBy: who("NURSE")[0]!, allergyConfirmedAt: new Date() } }));
    const meds = [];
    for (const [i, [name, strength, price]] of ([["Paracetamol", "500 mg", 200], ["Amoxicillin", "500 mg", 900], ["Cetirizine", "10 mg", 300], ["Omeprazole", "20 mg", 600], ["Metformin", "500 mg", 250], ["ORS sachet", "21 g", 2_100]] as const).entries()) {
      const m = await tx.medicine.create({ data: { tenantId, name, strength, genericName: name, pricePaise: price, reorderLevel: 100 } }); meds.push(m);
      await tx.stockBatch.create({ data: { tenantId, branchId, medicineId: m.id, batchNo: `DEMO${i + 1}`, expiryDate: new Date(Date.now() + (60 + i * 90) * DAY), qtyReceived: 1000, qtyOnHand: 1000, costPaise: Math.round(price * 0.7) } });
    }
    for (const [i, p] of patients.entries()) {
      const past = i < 14, when = past ? at(-(i % 7), 9 + (i % 7), (i % 4) * 15) : at(0, 10 + ((i - 14) >> 1), (i % 2) * 30), doctorId = i % 3 ? d1 : d2;
      const a = await tx.appointment.create({ data: { tenantId, branchId, patientId: p.id, doctorId, scheduledAt: when, tokenNo: 1 + (i % 20), status: past ? "COMPLETED" : pick(["SCHEDULED", "CHECKED_IN"] as const, i), reason: pick(["Fever", "Cough", "Check-up", "Back pain"], i) } });
      if (!past) continue;
      await tx.consultation.create({ data: { tenantId, appointmentId: a.id, patientId: p.id, doctorId, complaints: "Made-up complaint", diagnosis: pick(["Viral fever", "Common cold", "Healthy"], i), advice: "Rest and fluids", vitals: { bpSystolic: 118 + (i % 12), bpDiastolic: 76, pulse: 72 }, completedAt: new Date(when.getTime() + 15 * 60_000) } });
      const paid = i % 5 !== 0;
      const inv = await tx.invoice.create({ data: { tenantId, branchId, invoiceNo: `DEMO-${String(i + 1).padStart(5, "0")}`, patientId: p.id, appointmentId: a.id, status: paid ? "PAID" : "UNPAID", subtotalPaise: 50_000, totalPaise: 50_000, paidPaise: paid ? 50_000 : 0, createdBy: desk, createdAt: when, lines: { create: [{ kind: "CONSULTATION", description: "Consultation", unitPaise: 50_000, amountPaise: 50_000 }] } } });
      if (paid) await tx.payment.create({ data: { tenantId, branchId: inv.branchId, invoiceId: inv.id, amountPaise: 50_000, businessDate: new Date(new Date(when.getTime() + 19_800_000).toISOString().slice(0, 10)), method: pick(["CASH", "UPI", "CARD"] as const, i), receivedBy: desk, receivedAt: when } });
    }
    await tx.counter.createMany({ data: [{ tenantId, key: "patient", value: names.length }, { tenantId, key: `token:${new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)}`, value: 30 }] });
  });
  console.log(`\nDemo Hospital ${tag.toUpperCase()} is ready. Everything in it is made up. These passwords are shown only now:\n`); printPeople(h.people);
  console.log("\nOpen http://localhost:5173 and sign in with one of these. Never connect a real SMS service to this database.");
}
main().catch((e) => { console.error("The demo hospital could not be made:", e); process.exitCode = 1; }).finally(() => db.$disconnect());
