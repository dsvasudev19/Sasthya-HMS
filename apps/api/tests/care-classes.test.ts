import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { admin, appDb, makeApp } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App;
before(async () => { app = await makeApp(); });
after(async () => { await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

const list = (want: (c: App["routeCare"][number]) => boolean) => app.routeCare.filter(want).map((r) => `${r.method} ${r.url}`).sort();
const writes = (r: App["routeCare"][number]) => r.method !== "GET";

/** See src/care.ts for what each class means. A new route must declare one, next to the route, before this passes. */
describe("what a plan or an unpaid invoice may block", () => {
  it("every route that changes something declares its class", () => {
    assert.ok(app.routeCare.length > 200, "the routes are all listed");
    assert.deepEqual(list((r) => writes(r) && r.care === undefined), [], "add config: { care: ... } to these routes");
    assert.deepEqual(list((r) => writes(r) && r.care === "commercial"), [], "commercial is only for reading a business report");
  });

  it("only business reports can be closed for reading; anyone adding one has to add it here too", () => {
    assert.deepEqual(list((r) => !writes(r) && r.care !== undefined), [
      "GET /accounting/check", "GET /accounting/exports", "GET /accounting/ledgers", "GET /accounting/ledgers.xml", "GET /analytics/day-summary", "GET /analytics/executive", "GET /analytics/monthly.pdf", "GET /analytics/report", "GET /attendance", "GET /attendance/me", "GET /exports/:report", "GET /exports/gst-summary", "GET /exports/reports", "GET /exports/runs", "GET /exports/runs/:id/download",
      "GET /exports/schedules/list", "GET /feedback", "GET /goods-receipts", "GET /insurance/payers", "GET /insurance/summary", "GET /leave", "GET /payouts/shares", "GET /payouts/statement", "GET /payouts/statement.pdf",
      "GET /pharmacy/reorder-suggestions", "GET /pharmacy/reports/sales", "GET /pharmacy/reports/stock-value", "GET /pos/shifts", "GET /purchase-orders", "GET /purchase-orders/:id", "GET /purchase-orders/:id/pdf", "GET /records/statistics", "GET /records/statistics.csv", "GET /roster", "GET /roster/me",
      "GET /suppliers", "GET /suppliers/:id/ledger",
    ]);
    assert.ok(app.routeCare.every((r) => writes(r) || r.care === undefined || r.care === "commercial"));
  });

  it("the routes that finish a patient's care always work, and what starts something new does not", () => {
    const care = new Map(app.routeCare.map((r) => [`${r.method} ${r.url}`, r.care]));
    for (const r of ["POST /er/visits", "PATCH /er/visits/:id", "POST /er/visits/:id/act", "PUT /appointments/:id/vitals", "PUT /appointments/:id/consultation", "POST /appointments/:id/consultation/complete", "PUT /patients/:id/clinical-profile",
      "POST /ipd/admissions/:id/notes", "POST /ipd/admissions/:id/transfer", "POST /ipd/admissions/:id/discharge", "PATCH /ipd/beds/:id", "POST /ot/surgeries/:id/act", "POST /lab/orders/:id/collect", "PUT /lab/orders/:id/results", "POST /lab/qc/results", "POST /lab/machine-results/:id/repeat", "POST /lab/orders/:id/release", "PUT /radiology/orders/:id/report", "POST /radiology/orders/:id/release", "PUT /ipd/admissions/:id/diagnoses", "POST /records/mlc", "POST /records/deaths", "POST /invoices/:id/payments"])
      assert.equal(care.get(r), "always", r);
    for (const r of ["POST /ipd/wards", "POST /ot/theatres", "POST /appointments", "POST /team", "POST /lab/tests", "POST /lab/machines", "POST /lab/qc/controls", "POST /medicines", "POST /patients/import", "POST /messages"]) assert.equal(care.get(r), "normal", r);
    // These depend on whether the patient is already in the hospital's care; tests/continuity.test.ts proves both answers. For equipment, sterile supply and waste it depends on whether the module is on; tests/equipment.test.ts.
    assert.deepEqual(list((r) => typeof r.care === "function"), ["PATCH /appointments/:id", "POST /appointments/:id/lab-orders", "POST /cssd/issues", "POST /cssd/surgeries/:id/items", "POST /cssd/surgeries/:id/sets", "POST /equipment/faults", "POST /equipment/incidents", "POST /ipd/admissions", "POST /lab/orders", "POST /ot/surgeries", "POST /patients", "POST /patients/:id/advances", "POST /patients/:id/documents", "POST /pharmacy/dispense", "POST /pos/sales", "POST /quality/documents", "POST /quality/incidents", "POST /quality/incidents/take-up", "POST /quality/meetings", "POST /radiology/orders", "POST /waste/accidents", "POST /waste/bags", "POST /waste/handovers", "PUT /quality/settings", "PUT /waste/needle-sticks"]);
    // Nothing that hospital staff do may claim to be outside the gates.
    assert.deepEqual(list((r) => r.care === "open" && !/^\/(auth|platform|patient|public|webhooks)\//.test(r.url)), ["POST /signup"]);
  });
});
