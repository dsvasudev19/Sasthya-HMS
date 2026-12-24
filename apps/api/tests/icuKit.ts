import assert from "node:assert/strict";
import type { TenantTx } from "@hms/db";
import { clearTenantCache } from "../src/gates";
import { addStaff, admin, auth, makeTenant, noKnownAllergies, staffToken, type Fixture, type makeApp } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
/** A hospital with intensive care switched on: an ICU of four beds, a general ward, a nurse, a second nurse, a doctor and an owner. */
export async function icuHospital(app: App, name: string) {
  const T: Fixture = await makeTenant(name);
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  await admin.tenantFeatureOverride.create({ data: { tenantId: T.tenantId, feature: "icu", enabled: true, setBy: T.doctor.id } }); clearTenantCache(T.tenantId);
  const people = { owner: await addStaff(T, "OWNER", "Icu Owner"), nurse: await addStaff(T, "NURSE", "Nurse Nisha"), nurse2: await addStaff(T, "NURSE", "Nurse Ravi") };
  const tokens = { owner: await staffToken(app, people.owner.phone), nurse: await staffToken(app, people.nurse.phone), nurse2: await staffToken(app, people.nurse2.phone), doctor: await staffToken(app, T.doctor.phone), desk: await staffToken(app, T.receptionist.phone) };
  type Who = keyof typeof tokens;
  const ask = async (who: Who, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object, headers: Record<string, string> = {}) => { const r = await app.inject({ method, url, headers: { ...auth(tokens[who]), ...headers }, payload }); return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.body, raw: r }; };
  const ok = async (...a: Parameters<typeof ask>) => { const r = await ask(...a); assert.ok(r.status < 300, `${a[1]} ${a[2]}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const inTenant = <R,>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
  const icu = await ok("owner", "POST", "/ipd/wards", { name: "ICU", kind: "ICU", dailyRatePaise: 800_000, bedCount: 4, bedPrefix: "ICU" }), general = await ok("owner", "POST", "/ipd/wards", { name: "General", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 3, bedPrefix: "GEN" });
  const beds = await inTenant((tx) => tx.bed.findMany({ orderBy: { code: "asc" } })), bed = (code: string) => beds.find((b) => b.code === code)!.id;
  void icu; void general;
  /** Admits somebody, and lets the stay have begun some hours ago. */
  const admit = async (fullName: string, code: string, o: { hoursAgo?: number; dateOfBirth?: string; gender?: string } = {}) => {
    const p = await noKnownAllergies(T, await ok("owner", "POST", "/patients", { fullName, dateOfBirth: o.dateOfBirth ?? "1965-03-10", gender: o.gender ?? "MALE" }) as { id: string; patientNo: string });
    const a = await ok("owner", "POST", "/ipd/admissions", { patientId: p.id, bedId: bed(code), doctorId: T.doctor.id, reason: "Septic shock" });
    if (o.hoursAgo) await inTenant(async (tx) => { const at = new Date(Date.now() - o.hoursAgo! * 3_600_000); await tx.admission.update({ where: { id: a.id }, data: { admittedAt: at } }); await tx.bedStay.updateMany({ where: { admissionId: a.id }, data: { fromAt: at } }); });
    return { id: a.id as string, patientId: p.id, patientNo: (p as { patientNo: string }).patientNo };
  };
  const chart = (id: string, values: object, more: object = {}, who: Who = "nurse") => ask(who, "POST", `/icu/admissions/${id}/readings`, { values, ...more });
  const sheet = (id: string, day?: string) => ok("nurse", "GET", `/icu/admissions/${id}/flowsheet${day ? `?day=${day}` : ""}`);
  const order = (id: string, name: string, dose: string, more: object = {}) => ok("doctor", "POST", `/ipd/admissions/${id}/medicines`, { name, dose, route: "IV", kind: "INFUSION", ...more });
  return { T, people, tokens, ask, ok, inTenant, bed, admit, chart, sheet, order };
}
/** An instant some minutes ago, on the minute. */
export const ago = (minutes: number) => new Date(Math.floor(Date.now() / 60_000 - minutes) * 60_000).toISOString();
