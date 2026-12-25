// What has to have happened before a journey starts, done through the API: these steps have journeys of their own.
import { apiAs, ok, type Hospital, type Patient } from "./kit";

/** A visit that is checked in, with its bill. */
export async function givenVisit(h: Hospital, patient: Patient) {
  const desk = await apiAs(h.people.RECEPTIONIST);
  const visit = await ok(desk("POST", "/appointments", { patientId: patient.id, doctorId: h.people.DOCTOR.id, scheduledAt: new Date().toISOString() }));
  return ok(desk("PATCH", `/appointments/${visit.id}`, { status: "CHECKED_IN" })) as Promise<{ id: string; invoice: { id: string; invoiceNo: string } }>;
}
/** A signed prescription waiting at the pharmacy. */
export async function givenPrescription(h: Hospital, patient: Patient, items: { id: string; name: string; quantity: number }[]) {
  const visit = await givenVisit(h, patient), doctor = await apiAs(h.people.DOCTOR);
  await ok(doctor("PUT", `/appointments/${visit.id}/consultation`, { complaints: "Cold", diagnosis: "Common cold", items: items.map((i) => ({ medicineId: i.id, name: i.name, durationDays: 3, quantity: i.quantity })) }));
  return ok(doctor("POST", `/appointments/${visit.id}/consultation/complete`, { overrides: [] })) as Promise<{ id: string; rxNo: string }>;
}
