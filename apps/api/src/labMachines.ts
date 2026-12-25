import { createHash } from "node:crypto";
import type { LabMessage, LabReading } from "@hms/device-messages/lab";
import type { LabMachine, LabMachineResult, TenantTx } from "@hms/db";
import { getLabSettings } from "@hms/db/lab";
import { expired, recordControl } from "./labQc";
import { hasResult, limitsOf, type LockedOrder } from "./lab";
import { httpError } from "./util";

/** Why a value stands in the list of exceptions, in the words of the screen. */
export const WHY = {
  NO_LABEL: "The machine sent no sample label", UNKNOWN_LABEL: "No order here has this label", NOT_COLLECTED: "The sample has not been marked as taken", RELEASED: "The report of this order is already released", CANCELLED: "The order was cancelled",
  AMBIGUOUS: "More than one order has this label", NOT_ORDERED: "This test was not ordered for the sample", CODE: "Nobody has said yet which test this code is", UNIT: "The unit is not the one of the test, and no factor is entered", VALUE: "The value cannot be read as a result of this test",
  NOT_FINAL: "The machine did not mark it as a final result", CONTROL_UNKNOWN: "The machine says it is a control, but no control material in use has this label", NO_TARGET: "This control has no mean and SD for the test on this machine", CONTROL_EXPIRED: "The control material has expired",
} as const;
export type Why = keyof typeof WHY;

/** The same unit written another way: "10*3/ul" and "×10³/µL", "mg/dl" and "mg/dL". A capital M stays apart from a small one: mega is not milli. */
export const unitKey = (u: string) => u.replace(/\s+/g, "").replace(/[µμ]/g, "u").replace(/10([³⁶⁹])/g, (_, n: string) => `10^${{ "³": 3, "⁶": 6, "⁹": 9 }[n]}`).replace(/\*/g, "^").replace(/^[x×](?=10)/i, "").replace(/l(?![a-zA-Z])/g, "L");

type Test = { unit: string | null; numeric: boolean };
type Code = { unit: string | null; factor: unknown };
const BEYOND = /^([<>≤≥]=?)\s*(\d+(?:\.\d+)?)$/, NUMBER = /^[+-]?\d+(\.\d+)?$/;
/**
 * The machine's value in the unit of the hospital's test. The units have to be the same, or the hospital has entered the machine's unit and a factor for it.
 * Where the machine sends no unit, the one the hospital entered for the code is taken; with neither, a number for a test that has a unit is not accepted.
 */
export function convert(r: { value: string; unit: string }, code: Code, test: Test, decimals = 3): { value: number | null; text: string | null } | "UNIT" | "VALUE" {
  const raw = r.value.trim(), beyond = BEYOND.exec(raw), number = NUMBER.test(raw) ? raw : beyond?.[2];
  if (!raw || raw.length > 200) return "VALUE";
  if (number === undefined) return test.numeric ? "VALUE" : { value: null, text: raw };
  const sent = r.unit.trim() || code.unit?.trim() || "", own = code.unit?.trim() ?? "", factor = code.factor === null || code.factor === undefined ? null : Number(code.factor);
  const k = factor !== null && unitKey(sent) === unitKey(own) ? factor : unitKey(sent) === unitKey(test.unit ?? "") ? 1 : null;
  if (k === null) return "UNIT";
  // Twelve digits are more than any machine measures, and take away what a computer adds to a product.
  const v = Number((Number(Number(number) * k).toPrecision(12))), fixed = Number(v.toFixed(decimals));
  if (Math.abs(fixed) > 999_999_999 || (v !== 0 && fixed === 0)) return "VALUE";
  return beyond ? { value: null, text: `${beyond[1]} ${fixed}` } : { value: fixed, text: null };
}

const numericTest = (t: { unit: string | null } & Parameters<typeof limitsOf>[0]) => !!t.unit || Object.values(limitsOf(t)).some((v) => v !== null);
const FINAL = new Set(["F", "C", "R", ""]);
type Placed = Pick<LabMachineResult, "status"> & { why?: Why | null; orderId?: string | null; itemId?: string | null; resultValue?: number | null; resultText?: string | null; controlResultId?: string | null };
const no = (why: Why, orderId: string | null = null): Placed => ({ status: "EXCEPTION", why, orderId, itemId: null, resultValue: null, resultText: null, controlResultId: null });
type Reading = Pick<LabReading, "label" | "control" | "code" | "value" | "unit" | "status" | "at">;

/** Finds where one value belongs, by the label on the tube and nothing else. A name or number of a patient in the message is not looked at. */
export async function place(tx: TenantTx, m: LabMachine, r: Reading, now = new Date()): Promise<Placed> {
  if (!r.label) return no("NO_LABEL");
  const code = await tx.labMachineCode.findUnique({ where: { tenantId_machineId_code: { tenantId: m.tenantId, machineId: m.id, code: r.code } }, include: { test: true } });
  const control = await tx.labControl.findFirst({ where: { branchId: m.branchId, endedAt: null, label: { equals: r.label, mode: "insensitive" } } });
  const orders = await tx.$queryRaw<{ id: string; status: string }[]>`SELECT id, status::text AS status FROM hms.lab_orders WHERE tenant_id = ${m.tenantId}::uuid AND branch_id = ${m.branchId}::uuid AND (order_no = upper(${r.label}) OR upper(sample_barcode) = upper(${r.label})) ORDER BY id`;
  const open = orders.filter((o) => o.status === "COLLECTED" || o.status === "RESULTED");
  if (control && open.length) return no("AMBIGUOUS");
  if (control || r.control) {
    if (!control) return no("CONTROL_UNKNOWN");
    if (expired(control.expiresOn)) return no("CONTROL_EXPIRED");
    if (!code?.test) return no("CODE");
    if (!FINAL.has(r.status.toUpperCase())) return no("NOT_FINAL");
    const target = await tx.labControlTarget.findFirst({ where: { controlId: control.id, testId: code.test.id, endedAt: null, OR: [{ machineId: m.id }, { machineId: null }] }, orderBy: { machineId: { sort: "asc", nulls: "last" } } });
    if (!target) return no("NO_TARGET");
    const v = convert(r, code, { unit: code.test.unit, numeric: true }, 4);
    if (typeof v === "string") return no(v);
    if (v.value === null) return no("VALUE");
    const measuredAt = r.at && r.at <= now ? r.at : now;
    const kept = await recordControl(tx, { target, branchId: m.branchId, value: v.value, measuredAt, by: null, runMinutes: (await getLabSettings(tx, m.tenantId)).qcRunMinutes });
    return { ...no("CODE"), status: "CONTROL", why: null, controlResultId: kept.id };
  }
  if (!orders.length) return no("UNKNOWN_LABEL");
  if (!open.length) { const o = orders.at(-1)!; return no(orders.some((x) => x.status === "ORDERED") ? "NOT_COLLECTED" : o.status === "RELEASED" ? "RELEASED" : "CANCELLED", o.id); }
  const only = open.length === 1 ? open[0]!.id : null;
  if (!code?.test) return no("CODE", only);
  if (!FINAL.has(r.status.toUpperCase())) return no("NOT_FINAL", only);
  // The order is held, so that it cannot be released in the moment between this look and the value beside it.
  await tx.$queryRaw`SELECT id FROM hms.lab_orders WHERE id = ANY (${open.map((o) => o.id)}::uuid[]) ORDER BY id FOR UPDATE`;
  const items = await tx.labOrderItem.findMany({ where: { orderId: { in: open.map((o) => o.id) }, testId: code.test.id, order: { status: { in: ["COLLECTED", "RESULTED"] } } } });
  if (!items.length) return no((await tx.labOrder.count({ where: { id: { in: open.map((o) => o.id) }, status: "RELEASED" } })) ? "RELEASED" : "NOT_ORDERED", only);
  if (items.length > 1) return no("AMBIGUOUS");
  const item = items[0]!, v = convert(r, code, { unit: item.unit, numeric: numericTest(item) });
  if (typeof v === "string") return no(v, item.orderId);
  return { status: "WAITING", why: null, orderId: item.orderId, itemId: item.id, resultValue: v.value, resultText: v.text, controlResultId: null };
}

const cut = (s: string, n: number) => s.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
export interface Taken { kept: number; already: number; waiting: number; controls: number; exceptions: number; ignored: number }

/** Takes one message. Whatever it holds is written down once: beside an order, as a control, or in the list of exceptions. */
export async function takeMessage(tx: TenantTx, m: LabMachine, message: LabMessage, text: string, now = new Date()): Promise<Taken> {
  const { tenantId, id: machineId } = m, out: Taken = { kept: 0, already: 0, waiting: 0, controls: 0, exceptions: 0, ignored: 0 }, print = createHash("sha256").update(text).digest("hex");
  // One message of a machine after the other: the same one sent twice at once must not count twice.
  await tx.$queryRaw`SELECT id FROM hms.lab_machines WHERE id = ${machineId}::uuid FOR NO KEY UPDATE`;
  const readings = message.readings.map((r) => ({ ...r, label: cut(r.label, 80), code: cut(r.code, 80), value: cut(r.value, 200), unit: cut(r.unit, 40), status: cut(r.status, 10) }));
  for (const r of readings) if (r.code) {
    const seen = { seenName: cut(r.name, 80) || null, seenUnit: r.unit || null, seenAt: now };
    await tx.labMachineCode.upsert({ where: { tenantId_machineId_code: { tenantId, machineId, code: r.code } }, update: seen, create: { tenantId, machineId, code: r.code, ...seen } });
  }
  const ignored = new Set((await tx.labMachineCode.findMany({ where: { machineId, ignored: true }, select: { code: true } })).map((c) => c.code));
  // Orders are held one by one while the message is worked through, always in the same order.
  for (const r of readings.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))) {
    if (!r.code || ignored.has(r.code)) { out.ignored++; continue; }
    const fingerprint = createHash("sha256").update(JSON.stringify([r.label, r.code, r.value, r.unit, r.status, r.control, r.at?.toISOString() ?? print])).digest("hex");
    if (await tx.labMachineResult.count({ where: { machineId, fingerprint } })) { out.already++; continue; }
    const p = await place(tx, m, r, now);
    await tx.labMachineResult.create({ data: { tenantId, machineId, branchId: m.branchId, label: r.label, control: r.control, code: r.code, rawValue: r.value, rawUnit: r.unit || null, rawFlags: cut(r.flags, 60) || null, note: cut(r.note, 200) || null, observedAt: r.at, receivedAt: now, fingerprint, ...p } });
    out.kept++; if (p.status === "WAITING") out.waiting++; else if (p.status === "CONTROL") out.controls++; else out.exceptions++;
  }
  return out;
}

/** Tries again to place values that belonged nowhere, after a code was mapped, a sample was marked as taken or a control was entered. */
export async function placeAgain(tx: TenantTx, m: LabMachine, rows: LabMachineResult[]): Promise<number> {
  let n = 0;
  for (const r of rows) {
    const code = await tx.labMachineCode.findUnique({ where: { tenantId_machineId_code: { tenantId: m.tenantId, machineId: m.id, code: r.code } }, select: { ignored: true } });
    if (code?.ignored) continue;
    // What did not count as final then does not now; that is the machine's word and cannot change.
    if (r.why === "NOT_FINAL") continue;
    const p = await place(tx, m, { label: r.label, control: r.control, code: r.code, value: r.rawValue, unit: r.rawUnit ?? "", status: "F", at: r.observedAt });
    if (p.status !== "EXCEPTION") n++;
    const done = await tx.labMachineResult.updateMany({ where: { id: r.id, status: "EXCEPTION" }, data: p });
    if (!done.count) throw httpError(409, "Somebody else dealt with this value just now");
  }
  return n;
}

/** After results were saved: the machine's values they came from are accepted, or replaced where the person typed something else. The order must be held. */
export async function settleWaiting(tx: TenantTx, o: { order: LockedOrder; rows: { itemId: string; machineResultId?: string }[]; by: string }) {
  const used = o.rows.filter((r) => r.machineResultId);
  if (!used.length) return;
  const waiting = await tx.labMachineResult.findMany({ where: { orderId: o.order.id, status: "WAITING" } }), items = await tx.labOrderItem.findMany({ where: { orderId: o.order.id } }), decided = { decidedBy: o.by, decidedAt: new Date() };
  for (const r of used) {
    const w = waiting.find((x) => x.id === r.machineResultId && x.itemId === r.itemId), i = items.find((x) => x.id === r.itemId)!;
    if (!w) throw httpError(409, "The value from the machine was dealt with after you opened this order. Open it again.", { code: "RESULT_CHANGED" });
    const same = hasResult(i) && String(i.resultValue ?? "") === String(w.resultValue ?? "") && (i.resultText ?? "") === (w.resultText ?? "");
    const done = await tx.labMachineResult.updateMany({ where: { id: w.id, status: "WAITING" }, data: same ? { status: "ACCEPTED", revision: i.revision, ...decided } : { status: "REPLACED", ...decided } });
    if (!done.count) throw httpError(409, "Somebody changed what this code of the machine means just now. Open the order again.", { code: "RESULT_CHANGED" });
    // Runs that came before the one the person looked at. One that arrived since stays and is asked about.
    await tx.labMachineResult.updateMany({ where: { itemId: r.itemId, status: "WAITING", receivedAt: { lte: w.receivedAt } }, data: { status: "REPLACED", ...decided } });
  }
}
/** The sample is gone, and with it what a machine read from it. */
export const dropWaiting = (tx: TenantTx, orderId: string, by: string, reason: string) => tx.labMachineResult.updateMany({ where: { orderId, status: "WAITING" }, data: { status: "DISMISSED", reason, decidedBy: by, decidedAt: new Date() } });

/** Which tests a machine should run for a tube: ordered, not done, not sent out, and mapped on this machine. */
export async function wanted(tx: TenantTx, m: LabMachine, label: string): Promise<string[]> {
  const orders = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.lab_orders WHERE tenant_id = ${m.tenantId}::uuid AND branch_id = ${m.branchId}::uuid AND status IN ('COLLECTED', 'RESULTED') AND (order_no = upper(${label}) OR upper(sample_barcode) = upper(${label}))`;
  if (!orders.length) return [];
  const items = await tx.labOrderItem.findMany({ where: { orderId: { in: orders.map((o) => o.id) }, resultedAt: null, outsideLab: null }, select: { testId: true } });
  return (await tx.labMachineCode.findMany({ where: { machineId: m.id, testId: { in: items.map((i) => i.testId) } }, select: { code: true }, orderBy: { code: "asc" } })).map((c) => c.code);
}
