import { randomUUID } from "node:crypto";
import { withTenant } from "@hms/db";
import { addStaff, admin, auth, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, staffToken, switchOn, type Fixture } from "../helpers";
import { StandIn, type Person } from "./gateway";

/** One after the other, so a second visit does not raise a duplicate-medicine alert. */
const MEDICINES = ["Paracetamol 650mg", "Cetirizine 10mg", "Pantoprazole 40mg", "Amoxicillin 500mg"];

/** A hospital system and the stand-in gateway, each on its own port, talking to each other as the real ones would. */
export async function standUp(o: Parameters<typeof makeApp>[0] = {}) {
  const gw = await new StandIn().start();
  const app = await makeApp({ abdm: gw.platform(), ...o });
  gw.hospitalUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  const call = async (token: string | null, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) => {
    const r = await app.inject({ method, url, payload, headers: token ? auth(token) : {} });
    return { status: r.statusCode, body: (/json/.test(String(r.headers["content-type"])) ? r.json() : null) as any, raw: r.body, bytes: r.rawPayload, headers: r.headers };
  };
  /** Until neither side has anything more to say. */
  const settle = async () => { for (let quiet = 0, n = -1; quiet < 3; ) { await new Promise((ok) => setTimeout(ok, 12)); await app.abdm!.work.idle(); if (gw.busy === 0 && gw.seen.length === n) quiet++; else { quiet = 0; n = gw.seen.length; } } };
  const made: Fixture[] = [];
  let given = 0;
  let seq = Math.floor(Math.random() * 9_000_000) + 1_000_000;

  /** A hospital with its own credentials. `live` takes it through the same steps an owner would. */
  const hospital = async (name: string, live = true) => {
    const f = await makeTenant(name); made.push(f); await switchOn(f, "abdm");
    const hip = `IN${String(++seq).padStart(10, "0")}`, clientId = `CLIENT_${hip}`, secret = `secret-${randomUUID()}`;
    gw.accounts.set(clientId, { secret, facilities: [{ id: hip, types: ["HIP", "HIU"] }], bridge: null });
    await admin.tenantProfile.create({ data: { tenantId: f.tenantId, legalName: `Test ${name}`, addressLine1: "1 Test Road", city: "Pune", state: "Maharashtra", pincode: "411001", entityType: "TRUST", contactEmail: "desk@example.test", registrationNo: "REG-H", updatedBy: f.doctor.id } });
    await withTenant(admin, f.tenantId, (tx) => tx.doctorProfile.create({ data: { tenantId: f.tenantId, identityId: f.doctor.id, displayName: `Dr ${name}`, registrationNo: "TEST-REG-1" } }));
    const owner = await staffToken(app, (await addStaff(f, "OWNER", "Owner")).phone), desk = await staffToken(app, f.receptionist.phone), doc = await staffToken(app, f.doctor.phone);
    const must = async (r: Promise<{ status: number; raw: string; body: any }>) => { const x = await r; if (x.status >= 300) throw new Error(`${x.status} ${x.raw}`); return x.body; };
    await must(call(owner, "PUT", "/abdm/facility-config", { hfrFacilityId: hip, hipId: hip, facilityName: `Test ${name}`, clientId, clientSecret: secret, sandbox: true }));
    if (live) { await must(call(owner, "POST", "/abdm/connection/callback")); await must(call(owner, "POST", "/abdm/connection/check")); await must(call(owner, "POST", "/abdm/live", { on: true })); }
    const db = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(admin, f.tenantId, fn);
    /** Someone ABDM knows, registered here with the same details. */
    const patient = async (p: Person) => noKnownAllergies(f, await must(call(desk, "POST", "/patients", { fullName: p.name, gender: { M: "MALE", F: "FEMALE", O: "OTHER" }[p.gender], dateOfBirth: `${p.dob[2]}-${String(p.dob[1]).padStart(2, "0")}-${String(p.dob[0]).padStart(2, "0")}`, phone: p.mobile })) as { id: string; patientNo: string });
    /** A visit from check-in to signature. */
    const visit = async (patientId: string, notes: object = {}) => {
      const a = await must(call(desk, "POST", "/appointments", { patientId, scheduledAt: new Date().toISOString() }));
      await must(call(desk, "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" }));
      const c = await must(call(doc, "PUT", `/appointments/${a.id}/consultation`, { complaints: "Dry cough", diagnosis: "Acute bronchitis", advice: "Steam", vitals: { bpSystolic: 120, bpDiastolic: 80, pulse: 76 }, items: [{ name: MEDICINES[++given % MEDICINES.length]!, dose: "1 tab", frequency: "1-0-1", durationDays: 3, quantity: 6 }], ...notes }));
      await must(call(doc, "POST", `/appointments/${a.id}/consultation/complete`));
      return c.id as string;
    };
    /** Confirms the person's ABHA with a code to their mobile, as the desk does. */
    const confirm = async (patientId: string, p: Person, agreedToShare = true) => {
      const s = await must(call(desk, "POST", "/abdm/abha/sessions", { method: "ABHA_NUMBER_MOBILE", value: p.number, patientId }));
      await must(call(desk, "POST", `/abdm/abha/sessions/${s.id}/code`, { code: gw.code }));
      const out = await must(call(desk, "POST", `/abdm/abha/sessions/${s.id}/link`, { patientId, agreedToShare }));
      await must(call(desk, "DELETE", `/abdm/abha/sessions/${s.id}`));
      await settle();
      return out;
    };
    const audits = (action: string) => db((tx) => tx.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } }));
    return { f, hip, clientId, secret, owner, desk, doc, db, patient, visit, confirm, audits };
  };
  /** Someone with an ABHA at the stand-in. */
  const person = (name: string, o: Partial<Person> = {}): Person => { const n = String(++seq).padStart(8, "0"), p: Person = { number: `910000${n}`, address: `${name.toLowerCase().replace(/[^a-z]/g, ".")}.${n}@sbx`, aadhaar: `9000${n}`, name, gender: "M", dob: [4, 5, 1990], mobile: newPhone(), ...o }; gw.people.push(p); return p; };
  const down = async () => { await settle(); for (const f of made) await cleanupTenant(f); await app.close(); await gw.stop(); };
  return { gw, app, x: app.abdm!, call, settle, hospital, person, down };
}
export type Hospital = Awaited<ReturnType<Awaited<ReturnType<typeof standUp>>["hospital"]>>;
export type World = Awaited<ReturnType<typeof standUp>>;
