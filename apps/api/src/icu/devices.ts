import { FIELD, FIELDS, whyNot } from "@hms/clinical-safety/icu";
import type { IcuDevice, TenantTx } from "@hms/db";
import { httpError } from "../util";

export const DEVICE_FIELDS = FIELDS.filter((f) => f.device);
/** Units a device may write for each of ours, and what turns the number into it. A unit that is not here is refused, never guessed at. */
const UNITS: Record<string, Record<string, number>> = {
  "/min": { "/min": 1, bpm: 1, "1/min": 1, "beats/min": 1, "breaths/min": 1, "{beats}/min": 1, "{breaths}/min": 1 }, mmHg: { mmhg: 1, "mm[hg]": 1, kpa: 7.50062 }, "°C": { "°c": 1, c: 1, cel: 1, degc: 1 }, "%": { "%": 1 },
  "cmH₂O": { cmh2o: 1, "cm[h2o]": 1, mbar: 1.01972, hpa: 1.01972 }, ml: { ml: 1, l: 1000 }, "L/min": { "l/min": 1, "ml/min": 0.001 },
};
export const unitsFor = (field: string) => Object.keys(UNITS[FIELD.get(field)?.unit ?? ""] ?? {});
export const factorOf = (field: string, unit: string): number | null => UNITS[FIELD.get(field)?.unit ?? ""]?.[unit.trim().toLowerCase().replace("₂", "2")] ?? null;

/** Which code of the device is which reading. `unit` stands in where the device sends none. */
export type Mapping = Record<string, { field: string; unit?: string }>;
export interface Incoming { messageId?: string; bed?: string | null; patientIds: string[]; readings: { code: string; value: string | number; unit: string; at: Date | null; status?: string }[] }
export interface Taken { kept: number; already: number; leftOut: { code: string; why: string }[] }

const AHEAD = 2 * 60_000, OLDEST = 24 * 3_600_000, REPEATS = /[^a-z0-9]/gi;
/** "ICU-01" and "icu 01" are the same bed. */
const bedKey = (s: string) => s.toLowerCase().replace(REPEATS, "");

/**
 * Takes one message of a device. Each reading goes to the patient who lay in the device's bed when it was measured, however late it arrives. If the
 * message names another bed or another patient than the hospital's own record does, nothing of it is kept. Nothing here is part of a chart yet.
 */
export async function receive(tx: TenantTx, d: IcuDevice, m: Incoming, now = new Date()): Promise<Taken> {
  const mapping = d.mapping as Mapping, out: Taken = { kept: 0, already: 0, leftOut: [] }, seen = new Set<string>(), drop = (code: string, why: string) => { const k = `${code}|${why}`; if (!seen.has(k)) { seen.add(k); out.leftOut.push({ code, why }); } };
  const places = await tx.icuDeviceBed.findMany({ where: { deviceId: d.id, OR: [{ toAt: null }, { toAt: { gte: new Date(now.getTime() - OLDEST) } }] }, include: { bed: { select: { id: true, code: true } } } });
  if (!places.length) throw httpError(409, "This device has not been put at a bed yet", { code: "NO_BED" });
  const stays = await tx.bedStay.findMany({ where: { bedId: { in: places.map((p) => p.bedId) }, OR: [{ toAt: null }, { toAt: { gte: new Date(now.getTime() - OLDEST) } }] }, include: { admission: { select: { id: true, patient: { select: { patientNo: true } } } } } });
  const slot = d.keepMinutes * 60_000, rows: { tenantId: string; deviceId: string; bedId: string; admissionId: string; field: string; value: number; observedAt: Date; slotAt: Date; messageId?: string }[] = [];
  for (const r of m.readings) {
    if (r.status && !["F", "R", "P", ""].includes(r.status)) { drop(r.code, `Status ${r.status}: not a reading that stands`); continue; }
    const to = mapping[r.code] ?? (FIELD.get(r.code)?.device ? { field: r.code, unit: undefined } : undefined);
    if (!to) { drop(r.code, "This code is not set up for the device"); continue; }
    if (!r.at) { drop(r.code, "No time of measurement"); continue; }
    if (r.at.getTime() > now.getTime() + AHEAD) { drop(r.code, "The time is in the future: check the clock of the device"); continue; }
    if (r.at.getTime() < now.getTime() - OLDEST) { drop(r.code, "Older than 24 hours"); continue; }
    const raw = typeof r.value === "number" ? r.value : /^\s*[+-]?\d+(\.\d+)?\s*$/.test(r.value) ? Number(r.value) : NaN;
    if (!Number.isFinite(raw)) { drop(r.code, "Not a number"); continue; }
    const unit = r.unit || to.unit || "", k = factorOf(to.field, unit);
    if (k === null) { drop(r.code, unit ? `Unit ${unit} is not known for this reading` : "No unit"); continue; }
    const f = FIELD.get(to.field)!, value = Number((raw * k).toFixed(f.decimals));
    if (whyNot(to.field, value)) { drop(r.code, `${raw} ${unit} is outside what the chart takes`); continue; }
    const at = r.at, place = places.find((p) => p.fromAt <= at && (!p.toAt || at < p.toAt));
    if (!place) { drop(r.code, "The device stood at no bed at that time"); continue; }
    if (m.bed && bedKey(m.bed) !== bedKey(place.bed.code)) throw httpError(409, `The message is for bed ${m.bed}, but this device is recorded at bed ${place.bed.code}. Nothing was kept. Correct the gateway, or move the device in Swasthya.`, { code: "WRONG_BED" });
    const stay = stays.find((s) => s.bedId === place.bedId && s.fromAt <= at && (!s.toAt || at < s.toAt));
    if (!stay) { drop(r.code, "Nobody was in the bed at that time"); continue; }
    if (m.patientIds.length && !m.patientIds.includes(stay.admission.patient.patientNo)) throw httpError(409, `The message names another patient than the one recorded in bed ${place.bed.code}. Nothing was kept. Check the name on the monitor.`, { code: "WRONG_PATIENT" });
    rows.push({ tenantId: d.tenantId, deviceId: d.id, bedId: place.bedId, admissionId: stay.admission.id, field: to.field, value, observedAt: at, slotAt: new Date(Math.floor(at.getTime() / slot) * slot), ...(m.messageId ? { messageId: m.messageId.slice(0, 100) } : {}) });
  }
  if (rows.length) out.kept = (await tx.icuDeviceReading.createMany({ data: rows, skipDuplicates: true })).count;
  out.already = rows.length - out.kept;
  return out;
}
