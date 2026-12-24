import { FIELD, GCS_CREDIT, lineDay, limitsFor, LINES, meanFromCuff, outsideOf, VENTILATION, WARD_FIELDS, type Limit, type LineKind, type VentKind } from "@hms/clinical-safety/icu";
import type { Admission, IcuLine, IcuVentilation, TenantTx } from "@hms/db";
import { getWardSettings } from "@hms/db/ward";
import { doseOf, infusionsOf, mixOf, hourly, type Run } from "./fluids";
import { patientLimits } from "./limits";
import { getIcuSettings } from "./settings";

const HOUR = 3_600_000, DAY = 86_400_000, IST = 19_800_000;
/** The chart's own day, which begins at the hour the hospital chose for its fluid charts. */
export const dayOf = (at: Date, startsAt: number) => new Date(at.getTime() + IST - startsAt * HOUR).toISOString().slice(0, 10);
export const dayFrom = (day: string, startsAt: number) => new Date(`${day}T${String(startsAt).padStart(2, "0")}:00:00+05:30`);

export interface Cell {
  id: string; source: "ICU" | "WARD"; field: string; value: number | null; choice: string | null; at: Date;
  /** Written down long after its time; both times are shown. */ writtenAt: Date | null; by: string; /** The device it came from, if a nurse accepted it. */ device: string | null;
  corrected: { was: string; by: string; reason: string } | null; limit: "LOW" | "HIGH" | null;
}
/** Every value in force between two times: the hourly chart's own, and those kept with the ward's observations. Each says who wrote it and what it replaced. */
export async function cellsIn(tx: TenantTx, admissionId: string, from: Date, to: Date, o: { limits: Limit[]; lateMinutes: number }): Promise<Cell[]> {
  const out: Cell[] = [], when = { gte: from, lt: to }, limit = new Map(o.limits.map((l) => [l.field, l]));
  const late = (at: Date, written: Date) => (written.getTime() - at.getTime() > o.lateMinutes * 60_000 ? written : null);
  const put = (c: Omit<Cell, "limit">) => { const l = limit.get(c.field); out.push({ ...c, limit: l && c.value !== null ? outsideOf(l, c.value) : null }); };
  const mine = await tx.icuReading.findMany({ where: { admissionId, at: when }, include: { fromDevice: { select: { device: { select: { name: true } } } } }, orderBy: { createdAt: "asc" } });
  const byId = new Map(mine.map((r) => [r.id, r])), replaced = new Set(mine.map((r) => r.correctsId));
  const say = (field: string, value: unknown, choice: string | null) => (choice ? FIELD.get(field)?.choices?.find((c) => c.value === choice)?.label ?? choice : value === null || value === undefined ? "taken out" : String(Number(value)));
  for (const r of mine) {
    if (replaced.has(r.id) || r.withdrawn) continue;
    let first = r; while (first.correctsId && byId.has(first.correctsId)) first = byId.get(first.correctsId)!;
    const was = r.correctsId ? byId.get(r.correctsId) : undefined;
    put({ id: r.id, source: "ICU", field: r.field, value: r.value === null ? null : Number(r.value), choice: r.choice, at: r.at, writtenAt: late(r.at, first.createdAt), by: r.recordedBy, device: r.fromDevice[0]?.device.name ?? null, corrected: was ? { was: say(r.field, was.value, was.choice), by: was.recordedBy, reason: r.reason! } : null });
  }
  // A set of ward observations is corrected as a whole. Read back along the corrections, so that each value keeps the person who wrote it.
  const notes = await tx.admissionNote.findMany({ where: { admissionId, kind: "VITALS", OR: [{ recordedAt: when }, { recordedAt: null, createdAt: when }] }, include: { fromDevice: { select: { field: true, device: { select: { name: true } } } } }, orderBy: { createdAt: "asc" } });
  const note = new Map(notes.map((n) => [n.id, n])), gone = new Set(notes.map((n) => n.correctsId));
  for (const n of notes) {
    if (gone.has(n.id) || n.withdrawn) continue;
    const chain = [n]; while (chain[0]!.correctsId && note.has(chain[0]!.correctsId)) chain.unshift(note.get(chain[0]!.correctsId)!);
    const at = n.recordedAt ?? n.createdAt, vitals = n.vitals as Record<string, unknown>;
    for (const field of WARD_FIELDS) {
      if (vitals[field] === undefined) continue;
      let by = chain[0]!, was: Cell["corrected"] = null, had: unknown;
      for (const c of chain) { const v = ((c.vitals ?? {}) as Record<string, unknown>)[field]; if (v !== had) { if (had !== undefined) was = { was: say(field, typeof had === "number" ? had : null, typeof had === "string" ? had : null), by: by.authorId, reason: c.reason ?? "" }; by = c; } had = v; }
      const v = vitals[field];
      put({ id: n.id, source: "WARD", field, value: typeof v === "number" ? v : null, choice: typeof v === "string" ? v : null, at, writtenAt: was ? null : late(at, by.createdAt), by: by.authorId, device: chain.flatMap((c) => c.fromDevice).find((d) => d.field === field)?.device.name ?? null, corrected: was });
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

export const liveFluid = { correctedBy: { is: null }, OR: [{ ml: { gt: 0 } }, { measuredZero: true }] };
/** In, out and balance for each hour of a day, and the running balance since the patient first came into intensive care. */
export async function balance(tx: TenantTx, admissionId: string, from: Date, since: Date, runs: Run[], hours = 24) {
  const to = new Date(from.getTime() + hours * HOUR);
  const rows = await tx.fluidEntry.findMany({ where: { admissionId, at: { gte: from, lt: to }, ...liveFluid }, include: { corrects: { select: { ml: true, recordedBy: true } } }, orderBy: { at: "asc" } });
  const before = await tx.fluidEntry.groupBy({ by: ["direction"], where: { admissionId, at: { gte: since, lt: from }, ...liveFluid }, _sum: { ml: true } });
  const sum = (d: string) => before.find((b) => b.direction === d)?._sum.ml ?? 0;
  const start = since < from ? Math.round(sum("IN") + runs.reduce((n, r) => n + hourly(r.steps, since, from), 0) - sum("OUT")) : 0;
  let running = 0, stay = start;
  const perHour = Array.from({ length: hours }, (_, h) => {
    const a = new Date(from.getTime() + h * HOUR), b = new Date(a.getTime() + HOUR), mine = rows.filter((r) => r.at >= a && r.at < b), add = (d: string) => mine.filter((r) => r.direction === d).reduce((n, r) => n + r.ml, 0);
    const pumpMl = runs.reduce((n, r) => n + hourly(r.steps, a, b), 0), inMl = add("IN") + pumpMl, outMl = add("OUT");
    running += inMl - outMl; stay += inMl - outMl;
    return { inMl: Math.round(inMl), pumpMl: Math.round(pumpMl), outMl, balanceMl: Math.round(running), stayMl: Math.round(stay) };
  });
  const total = (k: "inMl" | "outMl") => rows.filter((r) => r.direction === (k === "inMl" ? "IN" : "OUT")).reduce((n, r) => n + r.ml, 0);
  const pumped = runs.reduce((n, r) => n + hourly(r.steps, from, to), 0), inMl = Math.round(total("inMl") + pumped);
  return { rows, perHour, inMl, pumpedMl: Math.round(pumped), outMl: total("outMl"), balanceMl: inMl - total("outMl"), stayMl: Math.round(stay) };
}

/** The time in intensive care: one for each unbroken run of such beds, with where the patient came from and went to. */
export function icuTimes(stays: { wardName: string; bedCode: string; intensive: boolean; fromAt: Date; toAt: Date | null }[]) {
  const out: { from: Date; to: Date | null; beds: string[]; cameFrom: string | null; wentTo: string | null }[] = [];
  stays.forEach((s, i) => {
    if (!s.intensive) return;
    const name = `${s.wardName}, bed ${s.bedCode}`, before = stays[i - 1];
    if (before?.intensive) { const run = out.at(-1)!; run.to = s.toAt; run.beds.push(name); } else out.push({ from: s.fromAt, to: s.toAt, beds: [name], cameFrom: before ? `${before.wardName}, bed ${before.bedCode}` : null, wentTo: null });
    const next = stays[i + 1];
    if (next && !next.intensive) out.at(-1)!.wentTo = `${next.wardName}, bed ${next.bedCode}`;
  });
  return out;
}

/** How a dose is written: three digits, no more. */
export const dose3 = (x: number) => Number(x.toPrecision(3));
export const runView = (r: Run, now = new Date()) => {
  const last = r.rates.at(-1), rate = r.ended ? 0 : Number(last?.rateMlH ?? 0), d = doseOf(r.i, rate);
  return { id: r.i.id, name: r.i.name, orderId: r.i.orderId, orderDose: r.i.order.dose, instructions: r.i.order.instructions, orderStopped: r.i.order.stoppedAt && !r.ended ? { at: r.i.order.stoppedAt, reason: r.i.order.stopReason } : null, ...mixOf(r.i), agent: r.i.agent, startedAt: r.rates[0]?.at ?? r.i.createdAt, ended: r.ended, rateMlH: rate, dose: d ? dose3(d.dose) : null, formula: d?.formula ?? null, givenMl: Math.round(hourly(r.steps, new Date(0), now)) };
};
export const lineView = (l: IcuLine, on: Date) => ({ id: l.id, kind: l.kind as LineKind, label: LINES[l.kind as LineKind] ?? l.kind, site: l.site, detail: l.detail, insertedAt: l.insertedAt, elsewhere: l.elsewhere, removedAt: l.removedAt, removedWhy: l.removedWhy, day: lineDay(l.insertedAt, l.removedAt ?? on) });
export const ventView = (v: IcuVentilation, on: Date) => ({ id: v.id, kind: v.kind as VentKind, label: VENTILATION[v.kind as VentKind], startedAt: v.startedAt, endedAt: v.endedAt, endNote: v.endNote, day: lineDay(v.startedAt, v.endedAt ?? on) });

/** One day of the chart, as the screen and the paper show it. */
export async function flowsheet(tx: TenantTx, a: Admission & { stays: Parameters<typeof icuTimes>[0] }, day?: string, now = new Date()) {
  const settings = await getIcuSettings(tx, a.tenantId), startsAt = (await getWardSettings(tx, a.tenantId)).fluidDayStartsAt, end = a.dischargedAt ?? now, times = icuTimes(a.stays);
  const today = dayOf(end, startsAt), on = day ?? today, from = dayFrom(on, startsAt), to = new Date(from.getTime() + DAY);
  const own = await patientLimits(tx, a.id), limits = limitsFor(settings.limits, (own?.limits as Limit[] | undefined) ?? []);
  const cells = await cellsIn(tx, a.id, from, to, { limits, lateMinutes: settings.lateMinutes });
  // A mean pressure nobody typed is worked out from the cuff, and says so.
  const cuff = cells.filter((c) => c.field === "systolic" && c.value !== null).flatMap((up) => { const low = cells.find((c) => c.id === up.id && c.field === "diastolic"); return low?.value != null ? [{ at: up.at, map: meanFromCuff(up.value!, low.value) }] : []; });
  const runs = await infusionsOf(tx, [a.id]), icuFrom = times[0]?.from ?? a.admittedAt, b = await balance(tx, a.id, from, icuFrom, runs);
  const seen = to < end ? to : end;
  const lines = (await tx.icuLine.findMany({ where: { admissionId: a.id, withdrawnBy: null, insertedAt: { lt: to }, OR: [{ removedAt: null }, { removedAt: { gte: from } }] }, orderBy: { insertedAt: "asc" } })).map((l) => lineView(l, seen));
  const vent = (await tx.icuVentilation.findMany({ where: { admissionId: a.id, withdrawnBy: null, startedAt: { lt: to }, OR: [{ endedAt: null }, { endedAt: { gte: from } }] }, orderBy: { startedAt: "asc" } })).map((v) => ventView(v, seen));
  const inWindow = runs.filter((r) => (r.rates[0]?.at ?? now) < to && !(r.ended && r.ended < from)).map((r) => ({ ...runView(r, seen), rates: r.rates.map((x) => ({ id: x.id, at: x.at, rateMlH: Number(x.rateMlH), dose: x.dose === null ? null : dose3(Number(x.dose)), ended: x.ended, note: x.note, by: x.recordedBy, writtenAt: x.createdAt.getTime() - x.at.getTime() > settings.lateMinutes * 60_000 && !x.was ? x.createdAt : null, corrected: x.was ? { was: `${Number(x.was.rateMlH)} ml/h`, by: x.was.recordedBy, reason: x.reason! } : null })), perHour: b.perHour.map((_, h) => Math.round(hourly(r.steps, new Date(from.getTime() + h * HOUR), new Date(from.getTime() + (h + 1) * HOUR)) * 10) / 10) }));
  return {
    day: on, today, from, to, startsAt, now, icuFrom, cells, cuff, limits, limitsBy: own ? { by: own.setBy, at: own.createdAt, reason: own.reason } : null, infusions: inWindow, lines, vent,
    fluids: b.rows.map((r) => ({ id: r.id, direction: r.direction, kind: r.kind, ml: r.ml, at: r.at, note: r.note, by: r.recordedBy, writtenAt: r.createdAt.getTime() - r.at.getTime() > settings.lateMinutes * 60_000 && !r.correctsId ? r.createdAt : null, corrected: r.corrects ? { was: `${r.corrects.ml} ml`, by: r.corrects.recordedBy, reason: r.correctionReason! } : null })),
    perHour: b.perHour, totals: { inMl: b.inMl, pumpedMl: b.pumpedMl, outMl: b.outMl, balanceMl: b.balanceMl, stayMl: b.stayMl },
    settings: { everyMinutes: settings.everyMinutes, lateMinutes: settings.lateMinutes, sedation: settings.sedation }, credit: GCS_CREDIT,
  };
}
export type Flowsheet = Awaited<ReturnType<typeof flowsheet>>;
