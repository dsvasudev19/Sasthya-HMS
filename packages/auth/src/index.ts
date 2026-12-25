import { createHash, createHmac, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { COMMON_PASSWORDS } from "./common-passwords";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

/** Format: scrypt$<salt hex>$<hash hex> */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(actual, expected);
}

/** Takes as long as checking a real password, so "no such account" cannot be told from "wrong password" by timing. */
const NOBODY = ["scrypt", "00".repeat(16), "00".repeat(64)].join("$");
export const verifyNobody = async (password: string): Promise<false> => { await verifyPassword(password, NOBODY); return false; };

/** A role key. Built-in keys (OWNER, ADMIN, ...) exist in every hospital; hospitals can define more. */
export type Role = string;

export const ROLE_ORDER: string[] = ["OWNER", "ADMIN", "DOCTOR", "NURSE", "PHARMACIST", "PATHOLOGIST", "LAB_TECH", "RADIOLOGIST", "RADIOGRAPHER", "RECEPTIONIST", "INSURANCE_DESK", "MRD", "ACCOUNTANT", "DIETITIAN", "KITCHEN", "BIOMEDICAL", "CSSD"];
export const primaryRole = (roles: Role[]): Role => ROLE_ORDER.find((r) => roles.includes(r)) ?? roles[0]!;

/** Hospital staff token: tied to one hospital. A person can hold several roles there (for example owner and doctor). */
export interface StaffClaims {
  kind: "staff";
  sub: string; // identity id
  tid: string; // tenant id
  role: Role; // primary role, for display
  roles: Role[];
  sid?: string; // the session this token belongs to; every token the API issues has one
}

/** Patient app token: only the phone-verified identity. Hospital access is decided per request from patient links. */
export interface PatientClaims {
  kind: "patient";
  sub: string; // identity id
  sid?: string;
}

/** Our own staff (platform operators). */
export interface PlatformClaims {
  kind: "platform";
  sub: string;
  sid?: string;
}

export type AccessClaims = StaffClaims | PatientClaims | PlatformClaims;

export const PASSWORD_MIN = 8;
/**
 * Long enough, and not one a guesser tries first: at least 8 characters, not on the common list, not the person's own number, email or name,
 * and not one character repeated. No rule about which kinds of characters to use. NIST SP 800-63B, section 5.1.1.2, sets the same length,
 * asks for the comparison with commonly used and context-specific values, and advises against composition rules.
 */
export function passwordProblem(pw: string, own: (string | null | undefined)[] = []): string | null {
  if (pw.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters`;
  if (pw.length > 128) return "Use at most 128 characters";
  const p = pw.toLowerCase();
  if (COMMON_PASSWORDS.has(p) || new Set(p).size === 1) return "That password is too common and easy to guess. Choose another one";
  const mine = own.filter((x): x is string => !!x).map((x) => x.toLowerCase()).flatMap((x) => [x, x.split("@")[0]!, x.replace(/\s+/g, "")]);
  if (mine.some((x) => x.length >= 4 && [p, p.replace(/[^a-z]+$/, ""), p.replace(/[^0-9]/g, "")].includes(x))) return "Do not use your own name, number or email as the password";
  return null;
}

/** A random password for a new staff account, shown once. No look-alike characters. */
export function temporaryPassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 12; i++) out += chars[randomInt(0, chars.length)];
  return `${out}7`;
}

export function newRefreshToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

// ───────────── permissions (the catalogue hospitals build their roles from) ─────────────

export interface PermissionDef { key: string; group: string; label: string; /** Belongs to a module that few hospitals have; shown only where it is switched on. */ feature?: string }

export const PERMISSION_CATALOG: PermissionDef[] = [
  { key: "patients:read", group: "Patients", label: "View patients" },
  { key: "patients:write", group: "Patients", label: "Register and edit patients" },
  { key: "patients:merge", group: "Patients", label: "Join two records of the same patient" },
  { key: "appointments:read", group: "Appointments", label: "View appointments" },
  { key: "appointments:write", group: "Appointments", label: "Book and update appointments" },
  { key: "appointments:override_slot", group: "Appointments", label: "Book outside a doctor's schedule" },
  { key: "appointments:backdate", group: "Appointments", label: "Enter a visit that has already happened" },
  { key: "clinical:read", group: "Clinical", label: "Read consultations and notes" },
  { key: "clinical:write", group: "Clinical", label: "Write consultations, prescriptions, ward rounds and doctor's orders" },
  { key: "vitals:write", group: "Clinical", label: "Record vitals, allergies and nursing notes" },
  { key: "clinical:safety", group: "Clinical", label: "Enter and review medicine interaction rules" },
  { key: "documents:read", group: "Documents", label: "View patient documents (clinical papers also need clinical, laboratory or insurance access)" },
  { key: "documents:write", group: "Documents", label: "Upload, scan and hide documents" },
  { key: "tele:conduct", group: "Clinical", label: "Run video consultations" },
  { key: "doctors:manage", group: "Clinical", label: "Manage doctor profiles and schedules" },
  { key: "cards:read", group: "Health cards", label: "View health cards" },
  { key: "cards:write", group: "Health cards", label: "Issue and renew health cards" },
  { key: "billing:read", group: "Billing", label: "View bills and collections" },
  { key: "billing:write", group: "Billing", label: "Create bills and take payments" },
  { key: "billing:refund", group: "Billing", label: "Refund money" },
  { key: "billing:close", group: "Billing", label: "Void bills, waive charges, close the day, change prices, match online payments" },
  { key: "billing:reopen", group: "Billing", label: "Reopen a day that was closed" },
  { key: "billing:discount_approve", group: "Billing", label: "Approve someone else's discount above their ceiling" },
  { key: "billing:controls", group: "Billing", label: "Set the cash limit and the discount ceilings" },
  { key: "packages:manage", group: "Billing", label: "Set up procedure and health-check packages" },
  { key: "pharmacy:read", group: "Pharmacy", label: "View medicines and stock" },
  { key: "pharmacy:write", group: "Pharmacy", label: "Manage medicines and adjust stock" },
  { key: "pharmacy:pos", group: "Pharmacy", label: "Sell at the counter (POS)" },
  { key: "pharmacy:purchase", group: "Pharmacy", label: "Suppliers, purchase orders and goods receipts" },
  { key: "pharmacy:returns", group: "Pharmacy", label: "Take sale returns" },
  { key: "pharmacy:transfer", group: "Pharmacy", label: "Transfer stock between branches" },
  { key: "pharmacy:reports", group: "Pharmacy", label: "Pharmacy reports and stock value" },
  { key: "lab:read", group: "Laboratory", label: "View lab orders and results" },
  { key: "lab:order", group: "Laboratory", label: "Order tests" },
  { key: "lab:write", group: "Laboratory", label: "Order at the desk, collect samples and enter results" },
  { key: "lab:verify", group: "Laboratory", label: "Verify, release and amend lab reports; receives overdue critical results" },
  { key: "lab:catalogue", group: "Laboratory", label: "Set up tests, their prices and their normal and critical limits" },
  { key: "lab:policy", group: "Laboratory", label: "Decide whether one person may both enter and verify lab results" },
  { key: "lab:qc", group: "Laboratory", label: "Set up control materials and their targets, and take out a wrong control value" },
  { key: "lab:machines", group: "Laboratory", feature: "lab_machines", label: "Connect analysers and say which of their codes is which test" },
  { key: "lab:release_override", group: "Laboratory", label: "Release a report before the bill is paid" },
  { key: "messages:read", group: "Messages", label: "View messages" },
  { key: "messages:write", group: "Messages", label: "Send and retry messages" },
  { key: "settings:write", group: "Administration", label: "Hospital profile and message settings" },
  { key: "team:manage", group: "Administration", label: "Manage staff accounts" },
  { key: "roles:manage", group: "Administration", label: "Create and edit roles" },
  { key: "policies:manage", group: "Administration", label: "Create and edit access policies" },
  { key: "branches:manage", group: "Administration", label: "Create and edit branches" },
  { key: "branches:all", group: "Administration", label: "Work in every branch" },
  { key: "ipd:read", group: "Inpatient", label: "View wards, beds and admitted patients" },
  { key: "ipd:write", group: "Inpatient", label: "Admit, move and free beds" },
  { key: "ipd:medicines", group: "Inpatient", label: "Give medicines to patients and record each dose" },
  { key: "ipd:discharge", group: "Inpatient", label: "Discharge a patient (outcome and summary)" },
  { key: "ipd:manage", group: "Inpatient", label: "Set up wards and beds" },
  { key: "insurance:read", group: "Insurance", label: "View claims and payers" },
  { key: "insurance:write", group: "Insurance", label: "Raise claims, pre-authorisations and record settlements" },
  { key: "insurance:manage", group: "Insurance", label: "Set up payers and companies; approve going past a limit" },
  { key: "insurance:writeoff", group: "Insurance", label: "Write off what an insurer or company did not pay" },
  { key: "ot:read", group: "Operation theatre", label: "View the theatre schedule" },
  { key: "ot:write", group: "Operation theatre", label: "Book and record surgeries" },
  { key: "ot:manage", group: "Operation theatre", label: "Set up theatres" },
  { key: "er:read", group: "Emergency", label: "View the emergency board" },
  { key: "er:write", group: "Emergency", label: "Register emergency arrivals" },
  { key: "er:treat", group: "Emergency", label: "Triage, treat and observe emergency patients (discharge also needs doctor access)" },
  { key: "roster:read", group: "Staff", label: "View rosters, attendance and leave" },
  { key: "roster:manage", group: "Staff", label: "Plan rosters and decide leave" },
  { key: "payouts:read", group: "Staff", label: "View doctor revenue-share statements" },
  { key: "payouts:manage", group: "Staff", label: "Set doctor shares and approve payouts" },
  { key: "blood:read", group: "Blood bank", feature: "blood_bank", label: "View blood stock, requests and what happened to each bag" },
  { key: "blood:request", group: "Blood bank", feature: "blood_bank", label: "Ask for blood for a patient; a doctor can also allow an exception in writing" },
  { key: "blood:bank", group: "Blood bank", feature: "blood_bank", label: "Work in the blood bank: donors, bags, grouping, cross-match and issue" },
  { key: "blood:results", group: "Blood bank", feature: "blood_bank", label: "Enter and see donors' infection test results" },
  { key: "blood:release", group: "Blood bank", feature: "blood_bank", label: "Release bags from quarantine and review transfusion reactions" },
  { key: "blood:transfuse", group: "Blood bank", feature: "blood_bank", label: "Check and give blood at the bedside, and report a reaction" },
  { key: "blood:manage", group: "Blood bank", feature: "blood_bank", label: "Set up the blood bank: licence, supplier and charges" },
  { key: "diet:read", group: "Diet", feature: "diet", label: "View diet orders and notes" },
  { key: "diet:write", group: "Diet", feature: "diet", label: "Order diets and nil by mouth, and write diet notes" },
  { key: "diet:serve", group: "Diet", feature: "diet", label: "See the kitchen list and record meals given or refused" },
  { key: "ambulance:read", group: "Ambulance", feature: "ambulance", label: "View ambulance calls and patients on the way" },
  { key: "ambulance:write", group: "Ambulance", feature: "ambulance", label: "Take ambulance calls, send a vehicle and charge for it" },
  { key: "ambulance:manage", group: "Ambulance", feature: "ambulance", label: "Set up vehicles, their papers, drivers and charges" },
  { key: "payroll:read", group: "Payroll", feature: "payroll", label: "View everybody's salary and payslips" },
  { key: "payroll:write", group: "Payroll", feature: "payroll", label: "Enter salaries and rates, and prepare the payroll" },
  { key: "payroll:approve", group: "Payroll", feature: "payroll", label: "Approve a payroll that somebody else prepared" },
  { key: "feedback:read", group: "Administration", label: "View patient feedback" },
  { key: "icu:read", group: "Intensive care", feature: "icu", label: "View the intensive care board and charts (with clinical access)" },
  { key: "icu:chart", group: "Intensive care", feature: "icu", label: "Fill in the intensive care chart and accept device readings" },
  { key: "icu:manage", group: "Intensive care", feature: "icu", label: "Set up intensive care: beds, limits, checklists and devices" },
  { key: "abdm:read", group: "Health ID (ABDM)", label: "View the hospital's ABDM settings" },
  { key: "abdm:write", group: "Health ID (ABDM)", label: "Export a visit as a FHIR file (with clinical access)" },
  { key: "abdm:abha", group: "Health ID (ABDM)", label: "Create and check ABHA numbers, and link visits to them", feature: "abdm" },
  { key: "abdm:external", group: "Health ID (ABDM)", label: "Ask patients for their records from other hospitals (with clinical access)", feature: "abdm" },
  { key: "abdm:golive", group: "Health ID (ABDM)", label: "Switch the hospital's ABDM connection on and off", feature: "abdm" },
  { key: "exports:read", group: "Administration", label: "Download exports and manage scheduled reports" },
  { key: "patients:export", group: "Administration", label: "Download the hospital's complete patient records" },
  { key: "security:manage", group: "Administration", label: "Sign-in security for the organization" },
  { key: "executive:read", group: "Administration", label: "View the executive dashboard" },
  { key: "audit:read", group: "Administration", label: "Read the audit trail" },
  { key: "reports:read", group: "Administration", label: "View hospital reports and analytics" },
  { key: "tasks:manage", group: "Administration", label: "Create and assign tasks" },
  { key: "subscription:manage", group: "Administration", label: "Plan and Swasthya billing" },
  { key: "equipment:read", group: "Equipment", feature: "equipment", label: "View the equipment register, service history and costs" },
  { key: "equipment:write", group: "Equipment", feature: "equipment", label: "Register equipment, plan maintenance and do repairs" },
  { key: "equipment:approve", group: "Equipment", feature: "equipment", label: "Approve taking equipment out of use for good" },
  { key: "equipment:incidents", group: "Equipment", feature: "equipment", label: "Record harm or faults caused by a device" },
  { key: "cssd:read", group: "Sterile supply", feature: "cssd", label: "View instrument sets and sterilising cycles" },
  { key: "cssd:write", group: "Sterile supply", feature: "cssd", label: "Run sterilising cycles, issue and take back sets, recall a load" },
  { key: "cssd:use", group: "Sterile supply", feature: "cssd", label: "Record sets, consumables and implants used in an operation" },
  { key: "waste:read", group: "Biomedical waste", feature: "waste", label: "View the waste register and reports" },
  { key: "waste:write", group: "Biomedical waste", feature: "waste", label: "Weigh and hand over waste, record accidents" },
  { key: "radiology:read", group: "Radiology", feature: "radiology", label: "View scan orders and their status" },
  { key: "radiology:order", group: "Radiology", feature: "radiology", label: "Order scans" },
  { key: "radiology:schedule", group: "Radiology", feature: "radiology", label: "Order at the desk, give slots and mark arrivals" },
  { key: "radiology:write", group: "Radiology", feature: "radiology", label: "Perform scans, fill in Form F and add images" },
  { key: "radiology:report", group: "Radiology", feature: "radiology", label: "Write scan reports" },
  { key: "radiology:verify", group: "Radiology", feature: "radiology", label: "Verify, release and amend scan reports; receives overdue critical findings" },
  { key: "radiology:catalogue", group: "Radiology", feature: "radiology", label: "Set up scans, prices, rooms and machines" },
  { key: "radiology:policy", group: "Radiology", feature: "radiology", label: "Decide whether one person may both write and verify a scan report" },
  { key: "radiology:release_override", group: "Radiology", feature: "radiology", label: "Release a scan report before the bill is paid" },
  { key: "records:read", group: "Medical records", feature: "records", label: "View case files, registers of births and deaths, and record statistics" },
  { key: "records:manage", group: "Medical records", feature: "records", label: "Complete, lock and move case files, keep the registers and give out copies" },
  { key: "records:code", group: "Medical records", feature: "records", label: "Code diagnoses and procedures, and load code lists" },
  { key: "records:mlc", group: "Medical records", feature: "records", label: "Open the medico-legal register" },
  { key: "quality:read", group: "Quality", feature: "quality", label: "Read every incident report, the indicators, audits and committee notes" },
  { key: "quality:write", group: "Quality", feature: "quality", label: "Look into incidents, set actions, and write audits and committee notes" },
  { key: "quality:close", group: "Quality", feature: "quality", label: "Close an incident that somebody else reported and looked into" },
  { key: "quality:documents", group: "Quality", feature: "quality", label: "Publish policies and procedures and see who has read them" },
  { key: "offline:use", group: "Internet cuts", label: "Work on a computer that is kept ready for an internet cut" },
  { key: "offline:settle", group: "Internet cuts", label: "Decide about records from an internet cut that could not go in by themselves" },
  { key: "offline:manage", group: "Internet cuts", label: "Switch it on, and choose which computers are kept ready" },
];

export type Permission = string;
export const ALL_PERMISSIONS = PERMISSION_CATALOG.map((p) => p.key);
const OWNER_ONLY = ["subscription:manage", "roles:manage", "policies:manage", "security:manage", "patients:export", "lab:policy", "radiology:policy", "billing:controls", "abdm:golive"];

/** What an administrator does not get by default: who earns what, and what a donor tested positive for. The organization admin can give it. */
const CONFIDENTIAL = ["payroll:read", "payroll:write", "payroll:approve", "blood:results"];

export interface RoleDef { key: string; name: string; description: string; permissions: string[]; /** Only shown where this module is switched on. */ feature?: string }

/** Roles every hospital starts with. A hospital can edit them (except Owner) or add its own. */
export const DEFAULT_ROLES: RoleDef[] = [
  { key: "OWNER", name: "Organization admin", description: "Controls the whole organisation: roles, permissions, access policies, plan and every feature", permissions: ["*"] },
  { key: "ADMIN", name: "Admin", description: "Runs the hospital day to day", permissions: ALL_PERMISSIONS.filter((p) => !OWNER_ONLY.includes(p) && !CONFIDENTIAL.includes(p)) },
  { key: "DOCTOR", name: "Doctor", description: "Consults, prescribes and orders tests", permissions: ["er:read", "er:write", "er:treat", "ot:read", "ot:write", "ipd:read", "ipd:write", "ipd:medicines", "ipd:discharge", "icu:read", "icu:chart", "patients:read", "appointments:read", "appointments:write", "cards:read", "clinical:read", "clinical:write", "clinical:safety", "vitals:write", "pharmacy:read", "lab:read", "lab:order", "documents:read", "documents:write", "tele:conduct", "abdm:write", "blood:read", "blood:request", "blood:transfuse", "diet:read", "diet:write", "ambulance:read", "cssd:use", "equipment:incidents", "radiology:read", "radiology:order", "records:mlc", "abdm:external"] },
  { key: "NURSE", name: "Nurse", description: "Vitals, nursing notes, triage and the clinical record", permissions: ["er:read", "er:write", "er:treat", "ot:read", "ipd:read", "ipd:write", "ipd:medicines", "icu:read", "icu:chart", "patients:read", "appointments:read", "cards:read", "clinical:read", "vitals:write", "pharmacy:read", "lab:read", "documents:read", "documents:write", "blood:read", "blood:transfuse", "diet:read", "diet:write", "diet:serve", "ambulance:read", "cssd:use", "equipment:incidents", "waste:read", "waste:write", "radiology:read", "offline:use"] },
  { key: "RECEPTIONIST", name: "Reception", description: "Registration, appointments, health cards and bills", permissions: ["er:read", "er:write", "insurance:read", "insurance:write", "ipd:read", "ipd:write", "patients:read", "patients:write", "appointments:read", "appointments:write", "cards:read", "cards:write", "billing:read", "billing:write", "lab:read", "messages:read", "messages:write", "documents:read", "documents:write", "ambulance:read", "ambulance:write", "radiology:read", "radiology:schedule", "abdm:abha", "offline:use"] },
  { key: "INSURANCE_DESK", name: "Insurance desk", description: "Policies, claims, company bills and what payers owe", permissions: ["insurance:read", "insurance:write", "patients:read", "appointments:read", "ipd:read", "billing:read", "documents:read", "documents:write"] },
  { key: "PHARMACIST", name: "Pharmacist", description: "Runs the pharmacy and its counter", permissions: ["patients:read", "pharmacy:read", "pharmacy:write", "pharmacy:pos", "pharmacy:purchase", "pharmacy:returns", "pharmacy:transfer", "pharmacy:reports", "offline:use"] },
  { key: "CASHIER", name: "Pharmacy cashier", description: "Sells at the counter and takes returns, nothing else", permissions: ["patients:read", "pharmacy:read", "pharmacy:pos", "pharmacy:returns", "offline:use"] },
  { key: "PATHOLOGIST", name: "Pathologist", description: "Verifies and releases results", permissions: ["patients:read", "lab:read", "lab:verify", "lab:catalogue", "lab:qc", "lab:machines", "documents:read", "blood:read", "blood:bank", "blood:results", "blood:release"] },
  { key: "LAB_TECH", name: "Lab technician", description: "Collects samples and enters results", permissions: ["patients:read", "lab:read", "lab:write", "documents:read", "documents:write", "blood:read", "blood:bank"] },
  { key: "ACCOUNTANT", name: "Accountant", description: "Salaries, rates and the monthly payroll, which somebody else approves", permissions: ["payroll:read", "payroll:write"], feature: "payroll" },
  { key: "DIETITIAN", name: "Dietitian", description: "Diet orders, notes and the kitchen list", permissions: ["patients:read", "ipd:read", "diet:read", "diet:write", "diet:serve"], feature: "diet" },
  { key: "KITCHEN", name: "Kitchen", description: "What to cook and what was eaten, nothing else", permissions: ["diet:serve"], feature: "diet" },
  { key: "BIOMEDICAL", name: "Biomedical engineer", description: "Looks after the hospital's equipment: register, maintenance, calibration and repairs", permissions: ["equipment:read", "equipment:write", "equipment:incidents"], feature: "equipment" },
  { key: "CSSD", name: "Sterile supply", description: "Sterilises, issues and takes back instrument sets", permissions: ["cssd:read", "cssd:write", "ot:read"], feature: "cssd" },
  { key: "RADIOLOGIST", name: "Radiologist", description: "Reports, verifies and releases scans", permissions: ["patients:read", "radiology:read", "radiology:write", "radiology:report", "radiology:verify", "radiology:catalogue", "documents:read"], feature: "radiology" },
  { key: "RADIOGRAPHER", name: "Radiographer", description: "Schedules and performs scans and adds the images", permissions: ["patients:read", "radiology:read", "radiology:schedule", "radiology:write", "documents:read"], feature: "radiology" },
  { key: "QUALITY", name: "Quality officer", description: "Looks into incidents and keeps indicators, policies, audits and committee notes", permissions: ["patients:read", "quality:read", "quality:write", "quality:documents"], feature: "quality" },
  { key: "MRD", name: "Medical records", description: "Completes, codes and keeps case files and registers", permissions: ["patients:read", "clinical:read", "er:read", "ipd:read", "documents:read", "documents:write", "records:read", "records:manage", "records:code", "records:mlc"], feature: "records" },
];

const LABELS = new Map(PERMISSION_CATALOG.map((p) => [p.key, p.label]));
/** What a permission lets someone do, in the words of the roles screen. */
export const permissionLabel = (key: string): string => LABELS.get(key) ?? key;

const matches = (granted: string, wanted: string) => granted === "*" || granted === wanted || (granted.endsWith(":*") && wanted.startsWith(granted.slice(0, -1)));

/** True when any granted permission covers `wanted`. `*` grants everything and `group:*` a whole group. */
export function can(granted: string[] | Set<string>, wanted: Permission): boolean {
  for (const g of granted) if (matches(g, wanted)) return true;
  return false;
}

// ───────────── policies: attribute rules on top of roles ─────────────

export type Op = "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "in" | "notIn" | "containsAny" | "notContainsAny";
export interface Condition { attr: string; op: Op; value: unknown }
export interface Policy {
  id: string; name: string; enabled: boolean; permission: string; appliesToRoles: string[]; conditions: Condition[]; message: string;
  /** ALL (default): every condition must hold. ANY: one is enough. */
  match?: "ALL" | "ANY";
  exceptRoles?: string[];
  validFrom?: Date | null;
  validUntil?: Date | null;
}

/** What a policy can look at. `roles` is the caller's role keys; the rest comes from the request or the action. */
export interface PolicyContext { permission: string; roles: string[]; attrs: Record<string, unknown>; now?: Date }

export const POLICY_ATTRIBUTES: { attr: string; label: string; type: "number" | "list" | "text"; hint: string }[] = [
  { attr: "amountPaise", label: "Amount (paise)", type: "number", hint: "Refund, payment or sale value" },
  { attr: "discountPercent", label: "Discount (%)", type: "number", hint: "Discount on a bill or sale" },
  { attr: "quantity", label: "Quantity", type: "number", hint: "Units adjusted or written off" },
  { attr: "hour", label: "Hour of day (0-23, IST)", type: "number", hint: "Time of the request" },
  { attr: "weekday", label: "Weekday (0 = Sunday)", type: "number", hint: "Day of the request" },
  { attr: "roles", label: "Caller's roles", type: "list", hint: "Role keys such as OWNER" },
  { attr: "branchCode", label: "Branch code", type: "text", hint: "Branch the action happens in" },
  { attr: "userId", label: "Person", type: "text", hint: "The signed-in person's id" },
  { attr: "date", label: "Date (YYYY-MM-DD, IST)", type: "text", hint: "Today's date, for a named day or holiday" },
];

function compare(actual: unknown, op: Op, expected: unknown): boolean {
  const list = (v: unknown) => (Array.isArray(v) ? v : [v]);
  switch (op) {
    case "eq": return actual === expected;
    case "ne": return actual !== expected;
    case "gt": return typeof actual === "number" && typeof expected === "number" && actual > expected;
    case "gte": return typeof actual === "number" && typeof expected === "number" && actual >= expected;
    case "lt": return typeof actual === "number" && typeof expected === "number" && actual < expected;
    case "lte": return typeof actual === "number" && typeof expected === "number" && actual <= expected;
    case "in": return list(expected).includes(actual);
    case "notIn": return !list(expected).includes(actual);
    case "containsAny": return list(actual).some((a) => list(expected).includes(a));
    case "notContainsAny": return !list(actual).some((a) => list(expected).includes(a));
    default: return false;
  }
}

/**
 * Returns the first enabled policy that denies the action, or null. A condition on an attribute the action does not supply
 * is false, so a rule about amounts never fires on an action that has no amount. A malformed rule never grants access.
 */
export function deniedBy(policies: Policy[], ctx: PolicyContext): Policy | null {
  const now = ctx.now ?? new Date();
  for (const p of policies) {
    if (!p.enabled || !matches(p.permission, ctx.permission)) continue;
    if (p.validFrom && now < p.validFrom) continue;
    if (p.validUntil && now >= p.validUntil) continue;
    if (p.appliesToRoles.length > 0 && !ctx.roles.some((r) => p.appliesToRoles.includes(r))) continue;
    if (p.exceptRoles?.length && ctx.roles.some((r) => p.exceptRoles!.includes(r))) continue;
    const attrs: Record<string, unknown> = { ...ctx.attrs, roles: ctx.roles };
    const test = (c: Condition) => c.attr in attrs && compare(attrs[c.attr], c.op, c.value);
    if (p.conditions.length === 0) return p;
    if ((p.match === "ANY" ? p.conditions.some(test) : p.conditions.every(test))) return p;
  }
  return null;
}

// ───────────── per-person exceptions ─────────────

export interface AccessOverride { permission: string; effect: "GRANT" | "REVOKE"; expiresAt?: Date | null }

/** Turns wildcards into the concrete permissions they stand for, so single permissions can be added or taken away. */
export function expandPermissions(granted: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const g of granted) {
    if (g === "*") { for (const p of ALL_PERMISSIONS) out.add(p); continue; }
    if (g.endsWith(":*")) { for (const p of ALL_PERMISSIONS) if (p.startsWith(g.slice(0, -1))) out.add(p); continue; }
    out.add(g);
  }
  return out;
}

/** What a person can do: their roles, plus their unexpired grants, minus their unexpired revokes. A revoke wins over a grant. */
export function effectivePermissions(rolePermissions: Iterable<string>, overrides: AccessOverride[], now = new Date()): Set<string> {
  const set = expandPermissions(rolePermissions);
  const live = overrides.filter((o) => !o.expiresAt || o.expiresAt > now);
  for (const o of live) if (o.effect === "GRANT") for (const p of expandPermissions([o.permission])) set.add(p);
  for (const o of live) if (o.effect === "REVOKE") for (const p of expandPermissions([o.permission])) set.delete(p);
  return set;
}

/** 6-digit one-time code. */
export function generateOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashOtp(phone: string, code: string, secret: string): string {
  return createHmac("sha256", secret).update(`${phone}:${code}`).digest("hex");
}

export function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}
