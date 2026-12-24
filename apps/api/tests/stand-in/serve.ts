import { createProvider } from "@hms/notifications";
import { createDb } from "@hms/db";
import { syncSystemRoles } from "@hms/db/access";
import { randomUUID } from "node:crypto";
import { PATH } from "../../src/abdm/config";
import { buildVisit } from "../../src/abdm/documents";
import { abdmWork } from "../../src/abdm/jobs";
import { buildApp } from "../../src/app";
import { StandIn } from "./gateway";

/**
 * DEVELOPMENT ONLY: this API with the ABDM stand-in behind it, to try the screens without the National Health Authority.
 *   pnpm --filter @hms/api exec tsx --env-file=.env tests/stand-in/serve.ts
 * In Settings, ABDM enter facility IN0000000001, client id STAND-IN and secret stand-in. Every one-time code is 123456, and a request for records is granted
 * after three seconds. Everything it confirms is shown as TEST. It uses the database in .env, so point that at one you can throw away.
 */
if (process.env["NODE_ENV"] === "production") throw new Error("The ABDM stand-in is for development only");
const gw = await new StandIn().start(), db = createDb();
gw.accounts.set("STAND-IN", { secret: "stand-in", facilities: [{ id: "IN0000000001", types: ["HIP", "HIU"] }], bridge: null });
gw.people.push(
  { aadhaar: "900000000001", number: "91000000000017", address: "asha.test@sbx", name: "Asha Test", gender: "F", dob: [4, 5, 1990], mobile: "9000000001" },
  { aadhaar: "900000000002", number: "91000000000025", address: "ravi.test@sbx", name: "Ravi Test", gender: "M", dob: [12, 11, 1968], mobile: "9000000001" },
);
await syncSystemRoles(db);
const port = Number(process.env["PORT"] ?? 4000);
const app = await buildApp(db, { jwtSecret: process.env["JWT_SECRET"]!, provider: createProvider(), abdm: gw.platform(), corsOrigins: process.env["CORS_ORIGINS"]?.split(","), devCodes: true, operatorSecondStep: false });
await app.listen({ port, host: "127.0.0.1" });
gw.hospitalUrl = `http://127.0.0.1:${port}`;

const seen = new Set<string>();
setInterval(() => {
  for (const [id, q] of gw.requests) {
    if (seen.has(id)) continue;
    seen.add(id);
    const p = gw.people.find((x) => x.address === q.consent.patient.id), at = new Date(Date.now() - 45 * 86_400_000);
    const doc = p && buildVisit({
      facility: { id: randomUUID(), name: "Test Hospital Elsewhere", hfrId: "IN0000000002" }, patient: { id: randomUUID(), patientNo: "ELSE-1", fullName: p.name, gender: p.gender === "F" ? "FEMALE" : "MALE", abhaNumber: p.number, abhaAddress: p.address }, doctor: { id: randomUUID(), name: "Dr Test Elsewhere", registrationNo: "TEST-2" },
      visit: { id: randomUUID(), channel: "IN_PERSON", startedAt: at, completedAt: new Date(at.getTime() + 900_000) }, complaints: "Made-up: headache for two days", diagnosis: "Made-up: tension headache", advice: "Made-up: rest and fluids", followUpOn: null, vitals: { bpSystolic: 128, bpDiastolic: 82, pulse: 74 },
      medicines: [{ id: randomUUID(), name: "Paracetamol 500", dose: "1 tab", frequency: "1-0-1", durationDays: 3, instructions: "After food" }], allergies: null, tests: [],
    });
    setTimeout(() => void gw.grant(id, [{ hip: "IN0000000002", docs: doc ? [{ ref: "V-1", doc }] : [] }]), 3000);
  }
}, 500);
let busy = false;
setInterval(() => { if (busy) return; busy = true; void (async () => { for (const t of await app.abdm!.db.tenant.findMany({ select: { id: true } })) await abdmWork(app.abdm!, t.id); })().catch(() => undefined).finally(() => { busy = false; }); }, 5000);
/** Someone scans the counter's code: GET /share on the stand-in's own port. */
gw.next.set("/share", Array.from({ length: 50 }, () => ({ get text() { const p = gw.people[1]!; void gw.tell("/hip/patient/share", { hip: "IN0000000001" }, { intent: "PROFILE_SHARE", metaData: { hipId: "IN0000000001", context: "1" }, profile: { patient: { abhaNumber: p.number, abhaAddress: p.address, name: p.name, gender: p.gender, dayOfBirth: "12", monthOfBirth: "11", yearOfBirth: "1968", phoneNumber: p.mobile, address: { line: "2 Test Lane", district: "PUNE", state: "MAHARASHTRA", pincode: "411001" } } } }); return "sent"; } })));
console.log(`API on ${port} with the ABDM STAND-IN at ${gw.url} (${PATH.session}). Not the National Health Authority.`);
