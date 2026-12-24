import { expect, test, type Page } from "@playwright/test";
import { apiAs, at, hospital, look, noTroubles, ok, sql, todayIst, type Client } from "../pages/kit";
import { addPolicy, claimStep, newClaim, recordCheck } from "../pages/insurance";

// Insurance: from the policy card to the money in the bank. The insurer pays part, keeps tax back, refuses the rest, and the patient's bill says what is left.
test.describe.serial("insurance claim", () => {
  const h = hospital("insurance"), patient = h.patients[0];
  let page: Page, api: Client, bill: { id: string; invoiceNo: string };
  test.beforeAll(async ({ browser }) => {
    page = await at(browser, h, "ADMIN"); api = await apiAs(h.people.ADMIN);
    bill = await ok(api("POST", "/invoices", { patientId: patient.id, lines: [{ kind: "SERVICE", description: "Cataract surgery, sample", quantity: 1, unitPaise: 2_000_000 }] }));
  });
  test.afterAll(async () => { await page.context().close(); noTroubles(); });
  const claim = async () => (await sql(h.tenantId, "SELECT id, status, claimed_paise, approved_paise, settled_paise, tds_paise FROM hms.claims"))[0];

  test("records the policy and what the TPA said about it", async () => {
    await addPolicy(page, patient.id, { payer: /sample health tpa/i, policyNo: "POL-778899", sumInsured: 300_000 });
    await recordCheck(page, "Call with Ms Rao");
    const [p] = await ok(api("GET", `/patients/${patient.id}/policies`));
    expect(p).toMatchObject({ policyNo: "POL-778899", sumInsuredPaise: 30_000_000 });
    expect(p.checks[0]).toMatchObject({ result: "ELIGIBLE", reference: "Call with Ms Rao" });
  });

  test("asks for pre-authorisation and gets it", async () => {
    await newClaim(page, { patient, policy: /POL-778899/, preauth: 20_000, diagnosis: "Cataract, right eye" });
    await look(page, "");
    await claimStep(page, /^pre-auth approved/i, async (d) => { await d.getByLabel(/total approved/i).fill("20000"); await d.getByLabel(/approval number/i).fill("PA-4411"); }, /./);
    expect((await claim()).status).toBe("PREAUTH_APPROVED");
  });

  test("sends the final bill", async () => {
    await claimStep(page, /^send the claim/i, async (d) => { await d.getByRole("combobox", { name: /final bill/i }).click(); await page.getByRole("option", { name: new RegExp(bill.invoiceNo) }).click(); }, /./);
    expect(await claim()).toMatchObject({ status: "SUBMITTED", claimed_paise: 2_000_000 });
  });

  test("the insurer approves less, with a reason", async () => {
    await claimStep(page, /^claim approved/i, async (d) => { await d.getByLabel(/amount approved/i).fill("18000"); await d.getByLabel(/^reason/i).fill("Consumables not covered"); }, /./);
    expect(await claim()).toMatchObject({ approved_paise: 1_800_000 });
  });

  test("the money arrives with tax deducted, and closes the claim against the bill", async () => {
    await claimStep(page, /^money received/i, async (d) => { await d.getByLabel(/amount received/i).fill("16200"); await d.getByLabel(/tax deducted/i).fill("1800"); await d.getByLabel(/utr/i).fill("UTR0099887766"); await d.getByLabel(/date received/i).fill(todayIst()); }, /./);
    expect(await claim()).toMatchObject({ settled_paise: 1_620_000, tds_paise: 180_000 });
    const inv = await ok(api("GET", `/invoices/${bill.id}`));
    expect(inv).toMatchObject({ status: "PARTIAL", duePaise: 200_000, paidPaise: 1_620_000 });
    // The same payment advice entered twice is not the same money twice.
    const id = (await claim()).id, again = await api("POST", `/insurance/claims/${id}/act`, { action: "settle", amountPaise: 1_620_000, tdsPaise: 180_000, reference: "UTR0099887766", receivedOn: todayIst() });
    expect(again.status === 409 || again.body.duplicate === true).toBe(true);
    expect((await ok(api("GET", `/invoices/${bill.id}`))).paidPaise).toBe(1_620_000);
  });

  test("what was refused is for the patient to pay", async () => {
    await page.getByRole("button", { name: /decide|who (pays|bears)/i }).first().click();
    const d = page.getByRole("dialog").last();
    await d.getByRole("radio", { name: /the patient/i }).click();
    const reason = d.getByLabel(/reason|why/i); if (await reason.first().isVisible().catch(() => false)) await reason.first().fill("Told at admission that these are not covered");
    await look(page, "who bears it");
    await d.getByRole("button", { name: /^patient pays/i }).click();
    await expect(d).toBeHidden();
    expect((await ok(api("GET", `/invoices/${bill.id}`))).payers.patientDuePaise).toBe(200_000);
  });
});
