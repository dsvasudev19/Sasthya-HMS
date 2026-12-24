import { expect, test, type Page } from "@playwright/test";
import { callPatient, goAheadWith, prescribe, recordAllergy, sign, writeNotes } from "../pages/consult";
import { book, checkIn } from "../pages/desk";
import { apiAs, at, hospital, look, noTroubles, ok, paper, sql, type Client } from "../pages/kit";

// Doctor: consult, the allergy alert answered with a reason, sign, print.
test.describe.serial("doctor", () => {
  const h = hospital("doctor"), patient = h.patients[0], REASON = "Tolerated last year under observation, no other option today";
  let page: Page, api: Client;
  test.beforeAll(async ({ browser }) => { page = await at(browser, h, "DOCTOR"); api = await apiAs(h.people.DOCTOR); });
  test.afterAll(async () => { await page.context().close(); noTroubles(); });
  const record = async () => (await sql(h.tenantId, "SELECT id, completed_at, rx_no, rx_code, diagnosis FROM hms.consultations WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 1", [patient.id]))[0];

  test("the desk sends the patient in", async ({ browser }) => {
    const desk = await at(browser, h, "RECEPTIONIST");
    await book(desk, { patient, doctor: /Dev Demo/, reason: "Sore throat" });
    await checkIn(desk, patient.patientNo);
    await expect(desk.getByRole("status").filter({ hasText: patient.fullName })).toContainText(/checked in/i);
    await desk.context().close();
  });

  test("the nurse records a penicillin allergy", async ({ browser }) => {
    const nurse = await at(browser, h, "NURSE");
    await recordAllergy(nurse, patient.id, "Penicillins", "Rash");
    await nurse.context().close();
    expect((await ok(api("GET", `/patients/${patient.id}/allergies`))).allergies.map((a: { text: string }) => a.text)).toEqual(["Penicillins"]);
  });

  test("writes the visit, and a prescription that clashes is not signed", async () => {
    await callPatient(page, patient.fullName);
    await expect(page.getByRole("region", { name: /allergies/i }).first()).toContainText(/penicillins/i);
    await writeNotes(page, { complaints: "Sore throat since three days", diagnosis: "Acute pharyngitis", advice: "Warm fluids" });
    await prescribe(page, "Amoxicillin", { days: 5, quantity: 10 });
    await expect(page.getByText(/allerg/i).filter({ hasText: /amoxicillin|penicillin/i }).first()).toBeVisible();
    await look(page, "allergy alert");
    await sign(page);
    await expect(page.getByRole("dialog", { name: /before you sign/i })).toBeVisible();
    expect((await record()).completed_at).toBeNull();
    // Not from the screen either: the server refuses the signature without an answer.
    const [visit] = await sql(h.tenantId, "SELECT appointment_id FROM hms.consultations WHERE patient_id = $1", [patient.id]);
    expect(await api("POST", `/appointments/${visit.appointment_id}/consultation/complete`, {})).toMatchObject({ status: 409, body: { code: "SAFETY_ALERTS" } });
  });

  test("goes ahead with a written reason, which is kept", async () => {
    await goAheadWith(page, REASON);
    await expect(page).toHaveURL(/\/$/);
    const c = await record();
    expect(c.completed_at).not.toBeNull();
    expect(c.rx_no).toMatch(/^RX-/);
    const kept = await sql(h.tenantId, "SELECT level, reason FROM hms.safety_overrides WHERE consultation_id = $1", [c.id]);
    expect(kept.filter((k) => k.level === "STOP").map((k) => k.reason)).toEqual([REASON]);
  });

  test("prints the signed prescription, and anyone can check that it is real", async () => {
    const c = await record();
    const [visit] = await sql(h.tenantId, "SELECT appointment_id FROM hms.consultations WHERE id = $1", [c.id]);
    await page.goto(`/consult/${visit.appointment_id}`);
    await expect(page.getByText(/notes are locked|visit completed/i).first()).toBeVisible();
    await expect(page.getByRole("textbox", { name: /^diagnosis/i })).toBeDisabled();
    await look(page, "signed");
    expect((await paper(page, () => page.getByRole("button", { name: /print rx|prescription.*pdf|print prescription/i }).first().click())).length).toBeGreaterThan(1_000);
    await page.goto(`/verify/${h.tenantId}/${c.rx_code}`);
    await expect(page.getByText(new RegExp(c.rx_no)).first()).toBeVisible();
    await look(page, "check a prescription");
  });
});
