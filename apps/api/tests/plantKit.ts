import type { TenantTx } from "@hms/db";
import { addStaff, admin, auth, makeApp, makeTenant, noKnownAllergies, staffToken, switchOn, type Fixture } from "./helpers";

/** One hospital with the three modules switched on, and a person for each part of the work. */
export async function plantHospital(name: string) {
  const app = await makeApp(), T: Fixture = await makeTenant(name);
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  await switchOn(T, "equipment", "cssd", "waste");
  const who = async (role: string, full: string) => { const p = await addStaff(T, role, full); return { ...p, token: await staffToken(app, p.phone) }; };
  const owner = await who("OWNER", "Owner"), boss = await who("ADMIN", "Manager"), eng = await who("BIOMEDICAL", "Engineer"), cssd = await who("CSSD", "Steriliser"), nurse = await who("NURSE", "Sister");
  const doctor = await staffToken(app, T.doctor.phone), desk = await staffToken(app, T.receptionist.phone);
  const call = async (token: string, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.inject({ method: method as "GET", url, headers: { ...auth(token), ...headers }, payload: payload as object | undefined });
    return { status: res.statusCode, body: String(res.headers["content-type"]).includes("json") ? res.json() : res.body, raw: res.rawPayload };
  };
  const raw = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
  const ok = async (token: string, method: string, url: string, payload?: unknown) => { const r = await call(token, method, url, payload); if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  /** A theatre with an operation in it that has been booked and not started. */
  let slot = 0;
  const theatre = async (label: string) => (await ok(boss.token, "POST", "/ot/theatres", { name: label })).id as string;
  const surgery = async (theatreId: string, patientName = "Asha Rao") => {
    const patient = await noKnownAllergies(T, await ok(desk, "POST", "/patients", { fullName: `${patientName} ${++slot}`, notDuplicate: true }));
    const start = Date.now() + slot * 3_600_000;
    return { patient, ...(await ok(doctor, "POST", "/ot/surgeries", { theatreId, patientId: patient.id, procedure: "Plate fixation", surgeonId: T.doctor.id, start: new Date(start).toISOString(), end: new Date(start + 1_800_000).toISOString() })) } as { id: string; patient: { id: string; fullName: string; patientNo: string } };
  };
  return { app, T, owner, boss, eng, cssd, nurse, doctor, desk, call, ok, raw, theatre, surgery };
}
export const day = (n: number) => new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
