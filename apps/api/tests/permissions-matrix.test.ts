import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { DEFAULT_ROLES, PERMISSION_CATALOG } from "@hms/auth";
import { OPTIONAL_FEATURES } from "@hms/billing-core";
import { addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, patientToken, staffToken, type Fixture } from "./helpers";

/**
 * Who may call what. Every staff route is listed under what it needs ("a|b": either is enough, "a & b": both), and every permission says which of
 * the built-in roles have it. The test then calls every route as every role. A new route, or a role that gains or loses something, fails here until
 * the table says so.
 *   O organization admin, A admin, D doctor, N nurse, R reception, P pharmacist, C pharmacy cashier, H pathologist, L lab technician,
 *   T accountant, I dietitian, K kitchen, B biomedical engineer, S sterile supply, X radiologist, G radiographer, M medical records
 */
const ROLE: Record<string, string> = { O: "OWNER", A: "ADMIN", D: "DOCTOR", N: "NURSE", R: "RECEPTIONIST", P: "PHARMACIST", C: "CASHIER", H: "PATHOLOGIST", L: "LAB_TECH", T: "ACCOUNTANT", I: "DIETITIAN", K: "KITCHEN", B: "BIOMEDICAL", S: "CSSD", X: "RADIOLOGIST", G: "RADIOGRAPHER", M: "MRD" };
const EVERYONE = "OADNRPCHLTIKBSXGM";
const HAS: Record<string, string> = {
  "offline:use": "OANRPC", "offline:settle": "OA", "offline:manage": "OA",
  "patients:read": "OADNRPCHLIXGM", "patients:write": "OAR", "patients:merge": "OA", "patients:export": "O",
  "appointments:read": "OADNR", "appointments:write": "OADR", "appointments:override_slot": "OA", "appointments:backdate": "OA",
  "clinical:read": "OADNM", "clinical:write": "OAD", "clinical:safety": "OAD", "vitals:write": "OADN", "tele:conduct": "OAD", "doctors:manage": "OA",
  "documents:read": "OADNRHLXGM", "documents:write": "OADNRLM",
  "cards:read": "OADNR", "cards:write": "OAR", "billing:read": "OAR", "billing:write": "OAR", "billing:refund": "OA", "billing:close": "OA", "billing:reopen": "OA", "billing:discount_approve": "OA", "billing:controls": "O",
  "pharmacy:read": "OADNPC", "pharmacy:write": "OAP", "pharmacy:pos": "OAPC", "pharmacy:purchase": "OAP", "pharmacy:returns": "OAPC", "pharmacy:transfer": "OAP", "pharmacy:reports": "OAP",
  "lab:read": "OADNRHL", "lab:order": "OAD", "lab:write": "OAL", "lab:verify": "OAH", "lab:catalogue": "OAH", "lab:qc": "OAH", "lab:machines": "OAH", "lab:policy": "O", "lab:release_override": "OA",
  "radiology:read": "OADNRXG", "radiology:order": "OAD", "radiology:schedule": "OARG", "radiology:write": "OAXG", "radiology:report": "OAX", "radiology:verify": "OAX", "radiology:catalogue": "OAX", "radiology:policy": "O", "radiology:release_override": "OA",
  "records:read": "OAM", "records:manage": "OAM", "records:code": "OAM", "records:mlc": "OADM",
  "messages:read": "OAR", "messages:write": "OAR",
  "ipd:read": "OADNRIM", "ipd:write": "OADNR", "ipd:medicines": "OADN", "ipd:discharge": "OAD", "ipd:manage": "OA", "icu:read": "OADN", "icu:chart": "OADN", "icu:manage": "OA", "er:read": "OADNRM", "er:write": "OADNR", "er:treat": "OADN", "ot:read": "OADNS", "ot:write": "OAD", "ot:manage": "OA",
  "insurance:read": "OAR", "insurance:write": "OAR", "insurance:manage": "OA", "insurance:writeoff": "OA", "packages:manage": "OA", "roster:read": "OA", "roster:manage": "OA", "payouts:read": "OA", "payouts:manage": "OA",
  "settings:write": "OA", "team:manage": "OA", "roles:manage": "O", "policies:manage": "O", "branches:manage": "OA", "branches:all": "OA", "security:manage": "O", "subscription:manage": "O",
  "abdm:read": "OA", "abdm:write": "OAD", "exports:read": "OA", "executive:read": "OA", "audit:read": "OA", "reports:read": "OA", "feedback:read": "OA", "tasks:manage": "OA",
  "blood:read": "OADNHL", "blood:request": "OAD", "blood:bank": "OAHL", "blood:results": "OH", "blood:release": "OAH", "blood:transfuse": "OADN", "blood:manage": "OA",
  "diet:read": "OADNI", "diet:write": "OADNI", "diet:serve": "OANIK", "ambulance:read": "OADNR", "ambulance:write": "OAR", "ambulance:manage": "OA", "payroll:read": "OT", "payroll:write": "OT", "payroll:approve": "O",
  "equipment:read": "OAB", "equipment:write": "OAB", "equipment:approve": "OA", "equipment:incidents": "OADNB", "cssd:read": "OAS", "cssd:write": "OAS", "cssd:use": "OADN", "waste:read": "OAN", "waste:write": "OAN",
  "quality:read": "OA", "quality:write": "OA", "quality:close": "OA", "quality:documents": "OA",
  "abdm:abha": "OAR", "abdm:external": "OAD", "abdm:golive": "O",
};

const ROUTES: Record<string, string> = {
  // What everyone on the staff does for themselves, whatever their role.
  "signed-in": "GET /quality/settings, POST /quality/incidents, GET /quality/incidents/mine, GET /quality/incidents/:id, POST /quality/incidents/:id/notes, POST /quality/incidents/:id/actions, GET /quality/documents, GET /quality/document-versions/:id/file, POST /quality/document-versions/:id/read, GET /offline/settings, GET /announcements/active, GET /payroll/me, GET /payroll/me/:id/pdf, GET /me, GET /branches, GET /roster/me, GET /attendance/me, POST /attendance/punch, POST /leave, GET /leave, POST /leave/:id/cancel, GET /analytics/overview, GET /staff-directory, GET /tasks, POST /tasks, PATCH /tasks/:id, GET /inbox, GET /setup/status, GET /workspace, GET /equipment/lookup, POST /equipment/faults, DELETE /analytics/day-summary/subscribe",
  "patients:read": "GET /patients, GET /patients/:id, GET /patients/:id/duplicates, GET /safety/terms, GET /patients/:id/allergies, POST /scan, GET /search, GET /patients/:id/card.pdf, GET /patients/:id/whatsapp, GET /patients/:id/abdm",
  "patients:write": "GET /patient-requests, POST /patient-requests/:id/decide, GET /patients/:id/app-access, DELETE /patients/:id/app-access/:linkId, DELETE /patients/:id/app-access/own/:linkId, PATCH /patients/:id, PUT /patients/:id/whatsapp, POST /patients, PUT /patients/:id/abha, DELETE /patients/:id/abha, POST /patients/import",
  "patients:merge": "GET /patients/:id/merge/:retiredId, POST /patients/:id/merge",
  "patients:export": "GET /exports/patient-data, GET /exports/patient-data/:set",
  "appointments:read": "GET /appointments, GET /appointments/booked, GET /dashboard/today, GET /doctors, GET /doctors/:id/slots, GET /appointments/:id/slip.pdf, GET /appointments/:id/tele, GET /tele/schedule, GET /tele/service, GET /calendar",
  "appointments:write": "POST /appointments, PATCH /appointments/:id, POST /appointments/:id/move, GET /desk/patient, POST /desk/arrivals",
  "clinical:write|vitals:write|appointments:write": "POST /desk/call-next, POST /appointments/:id/call",
  "tele:conduct": "POST /appointments/:id/tele/start, POST /appointments/:id/tele/end",
  "clinical:read": "GET /patients/:id/visit-fields, GET /appointments/:id/diagnoses, GET /ipd/admissions/:id/diagnoses, GET /er/visits/:id/diagnoses, GET /ipd/admissions/:id/procedures, GET /appointments/:id/consultation, GET /patients/:id/consultations, GET /patients/:id/history, GET /safety/rules, GET /consultations/:id/prescription.pdf, GET /patients/:id/consent-requests, GET /patients/:id/external-records, GET /abdm/external-records/:id, GET /abdm/external-records/:id/files/:n",
  "clinical:read & abdm:write": "GET /consultations/:id/fhir",
  "clinical:write": "POST /consultations/:id/send, PUT /appointments/:id/consultation, POST /appointments/:id/consultation/complete, POST /appointments/:id/consultation/amend, GET /clinical/shortcuts, POST /clinical/shortcuts, PUT /clinical/shortcuts/:id, DELETE /clinical/shortcuts/:id, PUT /patients/:id/clinical-profile, POST /appointments/:id/safety-check",
  "clinical:safety": "POST /safety/rules, PATCH /safety/rules/:id, POST /safety/rules/:id/review",
  "vitals:write": "PUT /appointments/:id/vitals, PUT /patients/:id/allergies, POST /ipd/admissions/:id/fluids, POST /ipd/fluids/:id/correct, POST /ipd/admissions/:id/handovers, POST /ipd/handovers/:id/take, PUT /ipd/admissions/:id/ward-checks",
  "doctors:manage": "POST /clinical/fields, PATCH /clinical/fields/:id, GET /doctor-profiles, PUT /doctor-profiles/:id, PUT /doctor-profiles/:id/schedule, POST /doctor-profiles/:id/leaves, DELETE /doctor-leaves/:id",
  "documents:read": "GET /patients/:id/documents, GET /documents, GET /documents/:id/file",
  "documents:read & audit:read": "GET /documents/removed, POST /documents/:id/restore",
  "documents:write": "POST /patients/:id/documents, PATCH /documents/:id, DELETE /documents/:id",
  "cards:read": "GET /card-plans, GET /cards, GET /cards/lookup, GET /cards/:id",
  "cards:write": "POST /cards, POST /cards/:id/renew, POST /cards/:id/members",
  "billing:read": "GET /billing/dues, GET /settings/logo, GET /fee-items, GET /invoices, GET /invoices/:id, GET /invoices/:id/pdf, GET /patients/:id/advances, GET /billing/advances, GET /advances/:id/receipt.pdf, GET /settings/profile, GET /billing/collections, GET /billing/closings, GET /price-list, GET /settings/charging, GET /billing/unbilled, GET /billing/tax-setup, GET /credit-notes, GET /credit-notes/:id/pdf, GET /ipd/admissions/:id/account, GET /ipd/admissions/:id/interim-bill.pdf, GET /advances/:id, GET /billing/cheques, GET /billing/unmatched, GET /packages, GET /patients/:id/packages, GET /package-sales, GET /package-sales/:id, GET /packages/report",
  "billing:write": "POST /invoices/:id/send, POST /invoices, POST /invoices/:id/payments, POST /patients/:id/advances, POST /invoices/:id/payment-link, POST /invoices/:id/pay-qr, POST /invoices/:id/pay-qr/check, POST /er/visits/:id/bill, POST /ot/surgeries/:id/bill, POST /billing/unbilled/:type/:id/bill, POST /billing/unbilled/:type/:id/no-charge, POST /ipd/admissions/:id/bill, POST /companies/:id/quote, POST /companies/:id/bills, POST /invoices/:id/company, POST /patients/:id/packages, POST /package-sales/:id/lab-orders, POST /package-sales/:id/uses, POST /package-sales/:id/uses/:useId/reverse, POST /package-sales/:id/admission, POST /package-sales/:id/bill, POST /package-sales/:id/complete, POST /package-sales/:id/cancel",
  "billing:refund": "POST /invoices/:id/refunds, POST /advances/:id/refunds",
  "billing:close": "POST /invoices/:id/void, POST /billing/closings, POST /price-list, PATCH /price-list/:id, POST /card-plans, PATCH /card-plans/:id, POST /ipd/admissions/:id/charges/:chargeId/waive, GET /billing/discounts, POST /billing/cheques/:kind/:id, POST /billing/unmatched/:id/resolve",
  "billing:reopen": "POST /billing/closings/:id/reopen",
  "billing:controls": "PUT /settings/money",
  "billing:discount_approve": "POST /billing/discount-approvals/:id/decide",
  "billing:write|pharmacy:pos|billing:discount_approve": "POST /billing/discount-approvals, GET /billing/discount-approvals, GET /billing/discount-approvals/:id, POST /billing/discount-approvals/:id/cancel",
  "billing:read|billing:write|pharmacy:pos": "GET /settings/money",
  "billing:read|er:treat|ot:write|ipd:write": "GET /charge-items",
  "er:read": "GET /er/board, GET /er/visits, GET /er/visits/:id, GET /er/metrics",
  "er:write": "POST /ambulance/trips/:id/arrival, POST /er/visits",
  "er:write|er:treat": "PATCH /er/visits/:id, POST /er/visits/:id/act",
  "er:treat|billing:read": "GET /er/visits/:id/charges",
  "er:treat|billing:write": "POST /er/visits/:id/charges, PATCH /er/visits/:id/charges/:chargeId",
  "ot:read": "GET /ot/theatres, GET /ot/schedule, GET /ot/surgeries/:id, GET /ot/utilisation",
  "ot:write": "POST /ot/surgeries, PATCH /ot/surgeries/:id, POST /ot/surgeries/:id/act",
  "equipment:read": "GET /equipment/assets, GET /equipment/assets/:id, GET /equipment/assets/:id/label.pdf, GET /equipment/documents/:id/file, GET /equipment/due, GET /equipment/work, GET /equipment/work/:id, GET /equipment/overview, GET /equipment/report, GET /equipment/export/:sheet",
  "equipment:write": "POST /equipment/assets, PATCH /equipment/assets/:id, POST /equipment/assets/:id/documents, DELETE /equipment/documents/:id, POST /equipment/assets/:id/status, POST /equipment/assets/:id/condemn, POST /equipment/assets/:id/schedules, PATCH /equipment/schedules/:id, POST /equipment/schedules/:id/work, POST /equipment/work/:id/act, POST /equipment/work/:id/parts, DELETE /equipment/work/:id/parts/:partId",
  "equipment:read|equipment:approve": "GET /equipment/condemnations",
  "equipment:approve": "POST /equipment/condemnations/:id/decide",
  "equipment:incidents": "GET /equipment/incidents, POST /equipment/incidents, GET /equipment/incidents/:id, PATCH /equipment/incidents/:id, POST /equipment/incidents/:id/sent, GET /equipment/incidents/:id/form.pdf, GET /equipment/incidents.csv",
  "cssd:read": "GET /cssd/overview, GET /cssd/sets, GET /cssd/sets/:id, GET /cssd/sets/:id/label.pdf, GET /cssd/sterilisers, GET /cssd/cycles, GET /cssd/cycles/:id, GET /cssd/cycles.csv, GET /cssd/issues",
  "cssd:write": "POST /cssd/sets, PATCH /cssd/sets/:id, POST /cssd/sterilisers, PATCH /cssd/sterilisers/:id, POST /cssd/cycles, POST /cssd/cycles/:id/results, POST /cssd/cycles/:id/release, POST /cssd/cycles/:id/recall, POST /cssd/issues, POST /cssd/issues/:id/return",
  "cssd:read|cssd:use|ot:read": "GET /cssd/surgeries/:id",
  "cssd:use": "POST /cssd/surgeries/:id/sets, POST /cssd/surgeries/:id/items, POST /cssd/items/:id/strike-out",
  "cssd:read|cssd:use & patients:read": "GET /cssd/trace, GET /cssd/trace.csv",
  "waste:read": "GET /waste/bags, GET /waste/waiting, GET /waste/bags/:id/label.pdf, GET /waste/handovers, GET /waste/handovers/:id, GET /waste/accidents, GET /waste/needle-sticks, GET /waste/settings, GET /waste/summary, GET /waste/annual, GET /waste/export/:sheet",
  "quality:read": "GET /quality/incidents, GET /quality/incidents/elsewhere, GET /quality/incidents/summary, GET /quality/indicators, GET /quality/indicators/:key, GET /quality/report.csv, GET /quality/report.pdf, GET /quality/meetings",
  "quality:write": "POST /quality/incidents/take-up, POST /quality/incidents/:id/triage, PUT /quality/settings, POST /quality/meetings, POST /quality/meetings/:id/actions",
  "quality:close": "POST /quality/incidents/:id/close, POST /quality/incidents/:id/reopen",
  "quality:documents": "POST /quality/documents, PATCH /quality/documents/:id, GET /quality/documents/:id, POST /quality/documents/:id/versions",
  "waste:write": "POST /waste/bags, POST /waste/bags/:id/strike-out, POST /waste/handovers, POST /waste/accidents, PATCH /waste/accidents/:id, PUT /waste/needle-sticks, PUT /waste/settings",
  "ot:manage": "POST /ot/theatres, PATCH /ot/theatres/:id",
  "ot:write|billing:read": "GET /ot/surgeries/:id/charges",
  "ot:write|billing:write": "POST /ot/surgeries/:id/charges, PATCH /ot/surgeries/:id/charges/:chargeId",
  "ipd:read": "GET /ipd/overview, GET /ipd/admissions, GET /ipd/admissions/:id, GET /ipd/admissions/:id/charges, GET /ipd/admissions/:id/packages, GET /ipd/settings",
  "ipd:read & clinical:read": "GET /ipd/admissions/:id/observations, GET /ipd/alerts, GET /ipd/round, GET /ipd/admissions/:id/fluids, GET /ipd/admissions/:id/handovers, GET /ipd/admissions/:id/discharge-plan, GET /ipd/admissions/:id/medicines, GET /ipd/admissions/:id/medicine-chart.pdf",
  "icu:read & clinical:read": "GET /icu/board, GET /icu/admissions/:id, GET /icu/admissions/:id/flowsheet, GET /icu/admissions/:id/chart.pdf, GET /icu/admissions/:id/sofa",
  "icu:read|icu:manage": "GET /icu/settings, GET /icu/devices/at-beds",
  "icu:chart": "POST /icu/admissions/:id/readings, POST /icu/admissions/:id/readings/correct, POST /icu/admissions/:id/device-readings, POST /icu/admissions/:id/ventilation, POST /icu/ventilation/:id/end, POST /icu/ventilation/:id/withdraw, POST /icu/admissions/:id/lines, POST /icu/lines/:id/remove, POST /icu/lines/:id/withdraw, POST /icu/admissions/:id/checks",
  "icu:chart & ipd:medicines": "POST /icu/admissions/:id/infusions, POST /icu/infusions/:id/rates, POST /icu/infusion-rates/:id/correct",
  "icu:read & clinical:write": "POST /icu/admissions/:id/limits, POST /icu/admissions/:id/goals, POST /icu/admissions/:id/sofa",
  "icu:chart|clinical:write": "POST /icu/goals/:id/close",
  "icu:chart|icu:manage": "POST /icu/devices/:id/bed",
  "icu:manage": "PUT /icu/settings, PUT /icu/beds/:id, POST /icu/bundles, PATCH /icu/bundles/:id, GET /icu/devices, POST /icu/devices, PATCH /icu/devices/:id, POST /icu/devices/:id/key, DELETE /icu/devices/:id",
  "ipd:read & clinical:write": "POST /ipd/admissions/:id/medicines, POST /ipd/admissions/:id/medicines/check, POST /ipd/medicines/:id/stop, POST /ipd/medicines/:id/change",
  "ipd:medicines": "POST /ipd/medicines/:id/doses, POST /ipd/doses/:id/correct",
  "ipd:medicines|er:treat": "GET /ipd/second-people, POST /ipd/second-check",
  "er:treat": "POST /er/visits/:id/entries, POST /er/entries/:id/withdraw, POST /er/medicines/:id/not-given, POST /er/visits/:id/medicines, POST /er/visits/:id/medicines/check",
  "er:write & ipd:write": "POST /er/visits/:id/admit",
  "ot:read & ot:write|vitals:write": "POST /ot/surgeries/:id/checks",
  "ipd:read & clinical:read|insurance:write|ipd:discharge": "GET /ipd/admissions/:id/summary.pdf",
  "ipd:write": "PATCH /ipd/beds/:id, POST /ipd/admissions, POST /ipd/admissions/:id/transfer",
  "ipd:discharge": "POST /ipd/admissions/:id/discharge, PUT /ipd/admissions/:id/discharge-plan, POST /ipd/admissions/:id/take-home/check",
  "ipd:write|billing:write": "POST /ipd/admissions/:id/charges",
  "ipd:manage": "POST /ipd/wards, PATCH /ipd/wards/:id, POST /ipd/wards/:id/beds, PUT /ipd/settings",
  "vitals:write|clinical:write": "POST /ipd/admissions/:id/notes, POST /ipd/admissions/:id/plan, POST /ipd/admissions/:id/notes/:noteId/correct, POST /ipd/alerts/:id/acknowledge",
  "lab:read": "POST /lab/orders/:id/send, GET /lab/tests, GET /lab/settings, GET /lab/orders, GET /lab/orders/:id, GET /lab/stats, GET /lab/orders/:id/report.pdf, GET /lab/orders/:id/labels.pdf",
  "lab:read & clinical:read|lab:write|lab:verify": "GET /lab/orders/:id/history, GET /lab/orders/:id/previous",
  "clinical:read|doctors:manage": "GET /clinical/fields",
  "clinical:read|lab:write|lab:verify": "GET /lab/alerts, POST /lab/alerts/:id/acknowledge, POST /lab/alerts/:id/phone",
  "lab:order": "POST /appointments/:id/lab-orders",
  "lab:write": "POST /lab/machine-results/:id/retry, POST /lab/machine-results/:id/dismiss, POST /lab/machine-results/:id/repeat, POST /lab/orders, POST /lab/orders/:id/collect, POST /lab/orders/:id/sample-reject, POST /lab/orders/:id/outside, POST /lab/orders/:id/outside/received, PUT /lab/orders/:id/results, POST /lab/orders/:id/cancel",
  "lab:verify": "POST /lab/orders/:id/release, POST /lab/orders/:id/amend",
  "lab:read & lab:write|lab:verify": "GET /lab/orders/:id/bench",
  "lab:read & lab:write|lab:verify|lab:qc": "GET /lab/qc, GET /lab/qc/results, GET /lab/qc/notes, GET /lab/qc/report.pdf, GET /lab/qc/export.csv",
  "lab:qc": "POST /lab/qc/controls, PATCH /lab/qc/controls/:id, PUT /lab/qc/controls/:id/targets, POST /lab/qc/results/:id/withdraw",
  "lab:write|lab:qc": "POST /lab/qc/results, POST /lab/qc/results/:id/action, POST /lab/qc/notes",
  "lab:read & lab:machines|lab:write|lab:verify": "GET /lab/machines, GET /lab/machines/:id/codes, GET /lab/machine-results",
  "offline:use": "POST /offline/key, POST /offline/pack, POST /offline/entries",
  "offline:use|offline:settle": "GET /offline/entries, POST /offline/entries/:id/settle",
  "offline:manage": "PUT /offline/settings, GET /offline/computers, POST /offline/computers, DELETE /offline/computers/:id",
  "lab:machines": "POST /lab/machines, PATCH /lab/machines/:id, POST /lab/machines/:id/key, DELETE /lab/machines/:id, PUT /lab/machines/:id/codes",
  "lab:catalogue": "POST /lab/tests, PATCH /lab/tests/:id, PUT /lab/tests/:id/ranges",
  "pharmacy:read": "GET /pharmacy/patient-orders, GET /medicines, GET /medicines/:id/batches, GET /pharmacy/alerts, GET /pharmacy/prescriptions, GET /pharmacy/dashboard, GET /tax/options, GET /pharmacy/tax-check",
  "pharmacy:write": "POST /pharmacy/patient-orders/:id, POST /medicines, PATCH /medicines/:id, POST /pharmacy/receipts, POST /pharmacy/adjustments, POST /medicines/import, POST /pharmacy/tax-check",
  "pharmacy:pos": "POST /pharmacy/dispense, GET /pos/shift, GET /pos/held, POST /pos/held, DELETE /pos/held/:id, POST /pos/shifts/open, POST /pos/shifts/:id/close, POST /pos/sales, GET /pos/sales, GET /pos/sales/:id/receipt.pdf, GET /pos/sales/:id, GET /pharmacy/receivables, GET /pharmacy/receivables/:patientId, POST /pharmacy/receivables/:patientId/collect, POST /pos/safety-check, GET /pos/patients/:id/packages",
  "pharmacy:returns": "POST /pos/returns, GET /pos/returns, GET /pos/returns/:id/credit-note.pdf",
  "pharmacy:transfer": "POST /pharmacy/transfers",
  "pharmacy:reports": "GET /pos/shifts, GET /pharmacy/reports/sales, GET /pharmacy/reports/stock-value, GET /pharmacy/reports/expiry, GET /pharmacy/registers",
  "pharmacy:purchase": "GET /suppliers, POST /suppliers, PATCH /suppliers/:id, GET /suppliers/:id/ledger, POST /suppliers/:id/payments, GET /purchase-orders, GET /purchase-orders/:id, GET /purchase-orders/:id/pdf, POST /purchase-orders, POST /purchase-orders/:id/order, POST /purchase-orders/:id/cancel, POST /purchase-orders/:id/close, GET /pharmacy/reorder-suggestions, GET /goods-receipts, POST /goods-receipts",
  "packages:manage": "POST /packages, PATCH /packages/:id",
  "insurance:read": "GET /insurance/payers/:id/packages, GET /insurance/claims/:id/scheme, GET /insurance/claims/:id/file.pdf, GET /insurance/scheme-claims.csv, GET /insurance/payers, GET /patients/:id/policies, GET /insurance/claims, GET /insurance/summary, GET /insurance/claims/:id, GET /insurance/claims/:id/summary.pdf, GET /insurance/claims/:id/preauth.pdf, GET /insurance/remittances, GET /insurance/remittances/:id, GET /companies, GET /companies/:id, GET /companies/:id/members, GET /companies/:id/charges, GET /companies/:id/statements, GET /companies/:id/statement-preview, GET /companies/:id/receipts, GET /companies/statements/:id, GET /companies/statements/:id/pdf, GET /companies/statements/:id/csv, GET /companies/ageing.csv",
  "insurance:write": "POST /insurance/claims/:id/packages, POST /insurance/claims/:id/packages/:rowId/remove, GET /insurance/policies/:id/beneficiary, POST /patients/:id/policies, POST /insurance/claims, POST /insurance/claims/:id/act, PATCH /insurance/policies/:id, POST /insurance/policies/:id/checks, PATCH /insurance/claims/:id, POST /insurance/claims/:id/documents, POST /insurance/claims/:id/documents/:linkId/remove, POST /insurance/claims/:id/deductions/:deductionId/decide, POST /insurance/remittances, POST /insurance/remittances/:id/lines, POST /companies/:id/members, PATCH /companies/:id/members/:memberId, POST /companies/charges/:id/cancel, POST /companies/charges/:id/short, POST /companies/:id/statements, POST /companies/:id/receipts, POST /companies/receipts/:id/match",
  "insurance:manage": "POST /insurance/payers/:id/packages/import, POST /insurance/claims/:id/patient-charges, POST /insurance/payers, PATCH /insurance/payers/:id, POST /companies, PATCH /companies/:id, PUT /companies/:id/rates, POST /companies/statements/:id/cancel",
  "messages:read": "GET /messages, GET /messages/usage, GET /settings/messaging",
  "messages:write": "POST /feedback/requests, POST /messages, POST /messages/:id/retry",
  "roster:read": "GET /roster, GET /attendance",
  "roster:manage": "POST /roster/shifts, DELETE /roster/shifts/:id, POST /leave/:id/decide",
  "payouts:read": "GET /payouts/shares, GET /payouts/statement, GET /payouts/statement.pdf",
  "payouts:manage": "PUT /payouts/shares, POST /payouts/approve, POST /payouts/:id/pay",
  "settings:write": "PUT /settings/day-summary, PUT /settings/logo, PUT /settings/messaging, PUT /settings/profile, PUT /settings/charging, PATCH /lab/settings, PUT /abdm/facility-config, PUT /settings/waiting-room, GET /waiting-displays, POST /waiting-displays, PATCH /waiting-displays/:id, DELETE /waiting-displays/:id, PATCH /radiology/settings, PUT /radiology/pacs, POST /radiology/worklist-key, POST /radiology/pacs/test, POST /abdm/connection/check, POST /abdm/connection/callback",
  "abdm:read": "GET /abdm/facility-config, GET /abdm/counter-qr, GET /abdm/consents",
  "team:manage": "GET /permissions, GET /roles, GET /team/:id/access, GET /team, POST /team, PUT /team/:id/roles, DELETE /team/:id, PUT /team/:id/branches, POST /team/:id/reset-password, PATCH /team/:id, GET /team/stats, POST /team/invites/:id/renew, DELETE /team/invites/:id, PUT /team/:id/paused, GET /subscription, GET /subscription/notices, GET /subscription/invoices/:id/pdf, GET /analytics/organization",
  "roles:manage": "POST /roles, PATCH /roles/:id, DELETE /roles/:id, POST /team/:id/overrides, DELETE /team/:id/overrides/:oid",
  "policies:manage": "GET /policies, POST /policies, PUT /policies/:id, DELETE /policies/:id, POST /policies/simulate",
  "security:manage": "GET /security/policy, PUT /security/policy, POST /security/mfa/:identityId/reset",
  "subscription:manage": "POST /subscription/plan, POST /subscription/invoices/:id/pay-link",
  "branches:manage": "GET /branches/manage, POST /branches, PATCH /branches/:id",
  "tasks:manage": "GET /tasks/suggestions",
  "audit:read": "GET /audit",
  "reports:read": "GET /analytics/report",
  "executive:read": "GET /analytics/executive, GET /analytics/monthly.pdf",
  "feedback:read": "GET /feedback",
  "exports:read": "GET /exports/reports, GET /exports/:report",
  "exports:read & billing:read": "GET /exports/gst-summary",
  "exports:read & billing:read & branches:all": "GET /accounting/ledgers, GET /accounting/ledgers.xml, GET /accounting/check, POST /accounting/exports, GET /accounting/exports",
  "exports:read & billing:read & branches:all & settings:write": "PUT /accounting/ledgers",
  "executive:read & billing:read": "GET /analytics/day-summary, POST /analytics/day-summary/code, POST /analytics/day-summary/subscribe",
  "exports:read & branches:all": "GET /exports/schedules/list, POST /exports/schedules, DELETE /exports/schedules/:id, POST /exports/schedules/:id/run, GET /exports/runs, GET /exports/runs/:id/download",
  // optional modules
  "radiology:read": "GET /radiology/studies, GET /radiology/rooms, GET /radiology/settings, GET /radiology/orders, GET /radiology/orders/:id, GET /radiology/schedule, GET /radiology/orders/:id/report.pdf, GET /radiology/stats",
  "radiology:catalogue": "POST /radiology/studies, PATCH /radiology/studies/:id, POST /radiology/rooms, PATCH /radiology/rooms/:id",
  "radiology:order|radiology:schedule": "GET /radiology/check, POST /radiology/orders",
  "radiology:schedule|radiology:write": "POST /radiology/orders/:id/schedule, POST /radiology/orders/:id/arrive",
  "radiology:write": "POST /radiology/orders/:id/perform, POST /radiology/orders/:id/files, DELETE /radiology/files/:id, POST /radiology/orders/:id/pacs-import, POST /radiology/orders/:id/pacs-send",
  "radiology:order|radiology:schedule|radiology:write": "POST /radiology/orders/:id/cancel",
  "radiology:write|radiology:schedule": "PUT /radiology/orders/:id/form-f, GET /radiology/worklist",
  "radiology:report|radiology:verify": "POST /radiology/orders/:id/form-f/declare",
  "radiology:write|radiology:report|radiology:verify|radiology:schedule": "GET /radiology/orders/:id/form-f.pdf",
  "radiology:report": "PUT /radiology/orders/:id/report",
  "radiology:verify": "POST /radiology/orders/:id/release, POST /radiology/orders/:id/amend",
  "radiology:read & abdm:write": "GET /radiology/orders/:id/fhir",
  "clinical:read|radiology:write|radiology:report|radiology:verify": "GET /radiology/alerts, POST /radiology/alerts/:id/acknowledge, POST /radiology/alerts/:id/phone",
  "radiology:read & clinical:read|radiology:write|radiology:report|radiology:verify": "GET /radiology/files/:id/content, GET /radiology/orders/:id/pacs",
  "clinical:read|records:read|records:code": "GET /codes/search, GET /codes/mine, POST /codes/favourites, DELETE /codes/favourites/:id, GET /codes/sets",
  "records:code": "POST /codes/sets",
  "clinical:write|records:code": "PUT /appointments/:id/diagnoses, PUT /ipd/admissions/:id/diagnoses, PUT /er/visits/:id/diagnoses, PUT /ipd/admissions/:id/procedures",
  "records:read|clinical:read": "GET /records/settings, GET /records/births, GET /records/births/:id, GET /records/deaths, GET /records/deaths/:id",
  "records:manage": "PATCH /records/settings, PUT /records/files/:id/items, POST /records/files/:id/deficiencies, POST /records/deficiencies/:id/remind, POST /records/deficiencies/:id/withdraw, POST /records/files/:id/move, POST /records/files/:id/lock, POST /records/files/:id/hold, POST /records/files/:id/unhold, PATCH /records/births/:id, PATCH /records/deaths/:id, POST /records/releases, POST /records/releases/:id/decide",
  "records:read": "GET /records/files, GET /records/files/:id, GET /records/deficiencies, GET /records/births/:id/extract.pdf, GET /records/deaths/:id/extract.pdf, GET /records/releases, GET /records/statistics, GET /records/statistics.csv",
  "records:manage|clinical:write": "POST /records/files/:id/amend, POST /records/births, POST /records/deaths",
  "records:mlc": "GET /records/mlc, GET /records/mlc/:id, POST /records/mlc, PATCH /records/mlc/:id, GET /records/mlc/:id/extract.pdf",
  "abdm:golive": "POST /abdm/live",
  "abdm:abha": "GET /abdm/abha/consent, POST /abdm/abha/sessions, GET /abdm/abha/sessions/:id, POST /abdm/abha/sessions/:id/code, POST /abdm/abha/sessions/:id/choose, POST /abdm/abha/sessions/:id/address, POST /abdm/abha/sessions/:id/link, GET /abdm/abha/sessions/:id/card, DELETE /abdm/abha/sessions/:id, POST /patients/:id/abdm/link, POST /patients/:id/abdm/stop, GET /abdm/shares, POST /abdm/shares/:id/link, POST /abdm/shares/:id/dismiss",
  "patients:read & appointments:read": "GET /patients/:id/visits",
  "patients:read & billing:read": "GET /patients/:id/bills",
  "abdm:external & clinical:read": "GET /abdm/consent-requests, POST /patients/:id/consent-requests, POST /abdm/consent-requests/:id/refresh, POST /abdm/consents/:id/fetch",
  "blood:read": "GET /blood/setup, GET /blood/summary, GET /blood/units, GET /blood/units/:id, GET /blood/requests, GET /blood/requests/:id, GET /blood/issues, GET /blood/issues/:id/slip.pdf, GET /blood/reactions",
  "blood:manage": "PUT /blood/setup",
  "blood:bank": "POST /blood/units, POST /blood/units/:id/discard, GET /blood/donors, POST /blood/donors, PATCH /blood/donors/:id, GET /blood/donors/:id, POST /blood/donors/:id/deferrals, POST /blood/donors/:id/donations, GET /blood/donations, POST /blood/donations/:id/components, POST /blood/requests/:id/grouping, POST /blood/requests/:id/crossmatch, POST /blood/requests/:id/issue, POST /blood/issues/:id/return, GET /blood/registers/:name",
  "blood:release": "POST /blood/units/:id/release, POST /blood/reactions/:id/review",
  "blood:results": "POST /blood/donations/:id/tests",
  "blood:request": "POST /blood/requests, POST /blood/requests/:id/allow",
  "blood:request|blood:bank": "POST /blood/requests/:id/cancel",
  "blood:transfuse": "POST /blood/issues/:id/check, POST /blood/issues/:id/start, POST /blood/issues/:id/finish, POST /blood/issues/:id/reactions",
  "diet:read|diet:serve": "GET /diet/setup",
  "diet:write": "PUT /diet/meals, POST /diet/types, PATCH /diet/types/:id, POST /diet/admissions/:id/orders, POST /diet/orders/:id/stop, POST /diet/admissions/:id/notes",
  "diet:read": "GET /diet/admissions/:id",
  "diet:serve|diet:read": "GET /diet/round",
  "diet:serve": "POST /diet/admissions/:id/servings",
  "diet:read|ipd:read": "GET /diet/nbm",
  "ambulance:read": "GET /ambulance/setup, GET /ambulance/trips, GET /ambulance/trips/:id",
  "ambulance:manage": "POST /ambulance/vehicles, PATCH /ambulance/vehicles/:id, POST /ambulance/vehicles/:id/documents, POST /ambulance/drivers, PATCH /ambulance/drivers/:id, PUT /ambulance/charges",
  "ambulance:write": "POST /ambulance/trips, PATCH /ambulance/trips/:id, POST /ambulance/trips/:id/assign, POST /ambulance/trips/:id/step, POST /ambulance/trips/:id/cancel, POST /ambulance/trips/:id/alert, POST /ambulance/trips/:id/bill, POST /ambulance/trips/:id/no-charge",
  "ambulance:read|er:read": "GET /ambulance/incoming",
  "payroll:read": "GET /payroll/rules, GET /payroll/people, GET /payroll/people/:id, GET /payroll/runs, GET /payroll/runs/:id, GET /payroll/runs/:id/statutory.csv, GET /payroll/runs/:id/register.csv, GET /payroll/slips/:id/pdf",
  "payroll:write": "POST /payroll/rules, PUT /payroll/people/:id, POST /payroll/people/:id/salary, POST /payroll/runs, POST /payroll/people/:id/final, POST /payroll/runs/:id/recalculate, PUT /payroll/slips/:id/days, POST /payroll/slips/:id/lines, DELETE /payroll/slips/:id/lines/:lineId, POST /payroll/runs/:id/check, POST /payroll/runs/:id/lock, POST /payroll/runs/:id/cancel, GET /payroll/runs/:id/bank.csv",
  "payroll:write|payroll:approve": "POST /payroll/runs/:id/send-back",
  "payroll:approve": "POST /payroll/runs/:id/approve",
};
/** Not hospital staff work: signing in, the patient's own app, the operator's console, printed links and the payment gateway. Each checks its own caller. */
const NOT_STAFF = /^(GET \/(health|ready)|(POST|DELETE) \/push-tokens|(GET|POST) \/(auth|public|patient|platform|webhooks|dl)\/.*|(PUT|PATCH|DELETE) \/(platform|patient|auth)\/.*|POST \/signup|POST \/abdm\/(api\/v3|push)\/.*)$/;

const table = Object.entries(ROUTES).flatMap(([needs, list]) => list.split(", ").map((route) => ({ route, needs })));
/** The roles that meet "a|b & c". */
const allowed = (needs: string) => (needs === "signed-in" ? EVERYONE : [...EVERYONE].filter((r) => needs.split(" & ").every((any) => any.split("|").some((p) => (HAS[p] ?? "").includes(r)))).join(""));

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture;
const tokens: Record<string, string> = {};
const phone = newPhone();
before(async () => {
  app = await makeApp();
  T = await makeTenant("matrix");
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  await admin.tenantFeatureOverride.createMany({ data: OPTIONAL_FEATURES.map((feature) => ({ tenantId: T.tenantId, feature, enabled: true, setBy: T.doctor.id })) });
  for (const [letter, role] of Object.entries(ROLE)) tokens[letter] = await staffToken(app, (await addStaff(T, role, `Test ${role}`)).phone);
});
after(async () => { await cleanupTenant(T); await cleanupIdentities([phone]); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

const url = (path: string) => path.replace(":type", "ER").replace(":kind", "payment").replace(":set", "patients").replace(":report", "COLLECTIONS").replace(":sheet", "register").replace(/:\w+/g, () => randomUUID());
/** A request that cannot succeed: an empty form about records that do not exist. Only the door is being tested. */
const knock = async (route: string, token?: string) => {
  const [method, path] = route.split(" ") as ["GET" | "POST", string];
  const res = await app.inject({ method, url: url(path), headers: token ? auth(token) : {}, ...(method === "GET" ? {} : { payload: {} }) });
  return { status: res.statusCode, body: String(res.headers["content-type"]).includes("json") ? res.json() : {} };
};

describe("who may call what", () => {
  it("lists every staff route, and each guard asks for what the table says", () => {
    const real = app.routeCare.filter((r) => !NOT_STAFF.test(`${r.method} ${r.url}`));
    const said = new Map(table.map((t) => [t.route, t.needs]));
    assert.equal(said.size, table.length, "no route is listed twice");
    assert.deepEqual(real.map((r) => `${r.method} ${r.url}`).filter((r) => !said.has(r)), [], "add these routes to the table, under the permission they need");
    assert.deepEqual([...said.keys()].filter((r) => !real.some((x) => `${x.method} ${x.url}` === r)), [], "these routes no longer exist");
    for (const r of real) assert.equal(r.needs.length ? r.needs.map((n) => n.join("|") || "signed-in").join(" & ") : "no guard", said.get(`${r.method} ${r.url}`), `${r.method} ${r.url}`);
  });

  it("the built-in roles hold exactly what the table says", () => {
    assert.deepEqual(Object.keys(HAS).sort(), PERMISSION_CATALOG.map((p) => p.key).sort());
    const real = (p: string) => Object.entries(ROLE).filter(([, key]) => { const g = DEFAULT_ROLES.find((r) => r.key === key)!.permissions; return g.includes("*") || g.includes(p); }).map(([l]) => l).join("");
    assert.deepEqual(Object.fromEntries(Object.keys(HAS).map((p) => [p, real(p)])), HAS);
  });

  it("opens every route for the roles that need it, and for nobody else", async () => {
    const wrong: string[] = [];
    for (const { route, needs } of table) {
      const may = allowed(needs);
      for (const letter of EVERYONE) {
        const r = await knock(route, tokens[letter]);
        if (may.includes(letter) ? [401, 402, 403].includes(r.status) || (r.status >= 500 && r.status !== 503) /* 503: no payment gateway in this test */ : r.status !== 403 || r.body.code !== "PERMISSION") wrong.push(`${ROLE[letter]} on ${route}: ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
      }
    }
    assert.deepEqual(wrong, []);
  });

  it("turns away strangers and patients from every one of them", async () => {
    const patient = await patientToken(app, phone);
    const wrong: string[] = [];
    for (const { route } of table) {
      if ((await knock(route)).status !== 401) wrong.push(`no sign-in: ${route}`);
      if ((await knock(route, patient)).status !== 403) wrong.push(`a patient: ${route}`);
    }
    for (const r of app.routeCare.filter((x) => /^\/(platform|patient)\//.test(x.url) && !/otp/.test(x.url) && `${x.method} ${x.url}` !== "POST /patient/google")) {
      const got = await knock(`${r.method} ${r.url}`, tokens["O"]);
      if (got.status !== 403) wrong.push(`hospital staff: ${r.method} ${r.url} ${got.status}`);
    }
    assert.deepEqual(wrong, []);
  });

  it("says what was missing and who can help", async () => {
    const r = await knock("POST /invoices/:id/refunds", tokens["R"]);
    assert.equal(r.status, 403);
    assert.match(r.body.error, /Your role does not include this: Refund money\. Test ADMIN and Test OWNER can do this/);
    assert.equal(r.body.permission, "billing:refund");
  });
});
