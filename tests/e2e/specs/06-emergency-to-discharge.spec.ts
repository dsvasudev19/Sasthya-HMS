import { expect, test, type Page } from "@playwright/test";
import { admit, arrival, onBoard, startTreatment } from "../pages/emergency";
import { apiAs, at, dialog, hospital, look, noTroubles, ok, open, paper, sql } from "../pages/kit";
import { discharge, finalBill, recordVitals, takeDeposit, writeNote } from "../pages/ward";

// Emergency to home: arrival, triage, admitted, days on the ward, discharged, and one final bill that the deposit is used on.
test.describe.serial("emergency to discharge", () => {
  const h = hospital("emergency"), patient = h.patients[0];
  let nurse: Page, doctor: Page, desk: Page, stay: { id: string; admission_no: string };
  test.beforeAll(async ({ browser }) => { nurse = await at(browser, h, "NURSE"); doctor = await at(browser, h, "DOCTOR"); desk = await at(browser, h, "RECEPTIONIST"); });
  test.afterAll(async () => { for (const p of [nurse, doctor, desk]) await p.context().close(); noTroubles(); });
  const bed = async () => (await sql(h.tenantId, "SELECT status FROM hms.beds WHERE code = 'G-1'"))[0].status;

  test("the nurse registers the arrival as an emergency", async () => {
    await arrival(nurse, { patient, complaint: "Severe chest pain since an hour", level: /very urgent/i });
    await expect(onBoard(nurse, patient.fullName)).toContainText(/chest pain/i);
    expect((await sql(h.tenantId, "SELECT triage, status FROM hms.er_visits"))[0]).toMatchObject({ triage: 2 });
  });

  test("the doctor treats and admits to a ward bed", async () => {
    await open(doctor, "/emergency", /^emergency/i);
    await startTreatment(doctor, patient.fullName);
    await admit(doctor, patient.fullName, { bed: /G-1/, doctor: /Dev Demo/, diagnosis: "Unstable angina" });
    stay = (await sql(h.tenantId, "SELECT id, admission_no FROM hms.admissions WHERE patient_id = $1 AND status = 'ADMITTED'", [patient.id]))[0]!;
    expect(stay).toBeTruthy();
    expect((await sql(h.tenantId, "SELECT provisional_diagnosis FROM hms.admissions WHERE id = $1", [stay.id]))[0]).toMatchObject({ provisional_diagnosis: "Unstable angina" });
    expect(await bed()).toBe("OCCUPIED");
  });

  test("the ward writes readings and a round", async () => {
    await open(nurse, `/ipd/${stay.id}`, patient.fullName);
    await recordVitals(nurse, { Pulse: "88", SpO: "97" });
    await expect.poll(async () => (await sql(h.tenantId, "SELECT count(*)::int AS n FROM hms.admission_notes WHERE kind = 'VITALS'"))[0].n).toBe(1);
    await open(doctor, `/ipd/${stay.id}`, patient.fullName);
    await writeNote(doctor, /round/i, "Pain free, continue treatment");
  });

  test("the desk takes a deposit and prints an interim bill", async () => {
    await open(desk, `/ipd/${stay.id}`, patient.fullName);
    await takeDeposit(desk, 1000);
    await expect.poll(async () => (await sql(h.tenantId, "SELECT amount_paise, balance_paise FROM hms.patient_advances"))[0]).toMatchObject({ amount_paise: 100_000, balance_paise: 100_000 });
    await open(desk, `/ipd/${stay.id}`, patient.fullName);
    expect((await paper(desk, () => desk.getByRole("button", { name: /interim bill/i }).click())).length).toBeGreaterThan(1_000);
  });

  test("the doctor discharges, the bed is free for cleaning, and the summary prints", async () => {
    await open(doctor, `/ipd/${stay.id}`, patient.fullName);
    await discharge(doctor, { diagnosis: "Unstable angina, stabilised", course: "Settled with treatment. No further pain.", medicine: { name: h.medicines[0].name, dose: "1 tablet", howOften: "Once a day", days: 5 } });
    expect((await sql(h.tenantId, "SELECT status, bill_status FROM hms.admissions WHERE id = $1", [stay.id]))[0]).toMatchObject({ status: "DISCHARGED", bill_status: "PENDING" });
    expect(await bed()).toBe("CLEANING");
    expect((await paper(doctor, () => dialog(doctor).getByRole("button", { name: /print the summary/i }).click())).length).toBeGreaterThan(1_000);
  });

  test("one final bill: emergency and ward together, the deposit used, the rest paid", async () => {
    await open(desk, `/ipd/${stay.id}`, patient.fullName);
    await finalBill(desk, /^UPI$/);
    await look(desk, "final bill raised");
    // Registration 200 and doctor 500 in emergency, one day in the ward 1,500.
    const bills = await sql(h.tenantId, "SELECT id, total_paise, paid_paise, status FROM hms.invoices WHERE patient_id = $1 AND status <> 'VOID'", [patient.id]);
    expect(bills).toHaveLength(1);
    expect(bills[0]).toMatchObject({ total_paise: 220_000, paid_paise: 220_000, status: "PAID" });
    const paid = await sql(h.tenantId, "SELECT kind, method, amount_paise FROM hms.payments WHERE invoice_id = $1 ORDER BY amount_paise", [bills[0].id]);
    expect(paid.map((p) => [p.method, p.amount_paise])).toEqual([["ADVANCE", 100_000], ["UPI", 120_000]]);
    expect((await sql(h.tenantId, "SELECT balance_paise FROM hms.patient_advances"))[0].balance_paise).toBe(0);
    // Raising it again changes nothing.
    const api = await apiAs(h.people.RECEPTIONIST);
    expect((await api("POST", `/ipd/admissions/${stay.id}/bill`, { useDeposits: true })).status).toBe(409);
    await ok(api("GET", `/ipd/admissions/${stay.id}/account`));
  });
});
