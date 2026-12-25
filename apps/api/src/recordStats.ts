import type { TenantTx } from "@hms/db";

const DAY = 86_400_000, IST = 19_800_000;
const round = (n: number) => Math.round(n * 10) / 10;
/** A whole-day number in India, so that a stay is counted in nights as the ward counts it. */
const dayNo = (d: Date) => Math.floor((d.getTime() + IST) / DAY);

/**
 * Hospital statistics by month, for the branches asked for. How each is worked out, shown on the screen too:
 *  - patient days: patients in the hospital at midnight, added up over the month; someone admitted and discharged on one day counts as one day;
 *  - average length of stay: days stayed by those discharged in the month (or who died), divided by their number; at least one day each;
 *  - bed turnover: discharges and deaths divided by beds; occupancy: patient days divided by beds times days.
 * Beds are the beds in use today: the system does not keep how many there were in an earlier month.
 */
export async function recordStatistics(tx: TenantTx, branchIds: string[], from: string, to: string) {
  const start = new Date(`${from}-01T00:00:00+05:30`), months: { month: string; a: Date; z: Date }[] = [];
  for (let [y, m] = [Number(from.slice(0, 4)), Number(from.slice(5))]; `${y}-${String(m).padStart(2, "0")}` <= to; m === 12 ? (y++, m = 1) : m++) {
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
    months.push({ month: `${y}-${String(m).padStart(2, "0")}`, a: new Date(`${y}-${String(m).padStart(2, "0")}-01T00:00:00+05:30`), z: new Date(`${next}-01T00:00:00+05:30`) });
  }
  const end = months.at(-1)!.z, now = new Date(), scope = { branchId: { in: branchIds } };
  const beds = await tx.bed.count({ where: { active: true, ward: scope } });
  const stays = await tx.admission.findMany({ where: { ...scope, admittedAt: { lt: end }, OR: [{ dischargedAt: null }, { dischargedAt: { gte: start } }] }, select: { admittedAt: true, dischargedAt: true, dischargeType: true } });
  const births = await tx.birthEntry.findMany({ where: { ...scope, bornAt: { gte: start, lt: end } }, select: { bornAt: true, outcome: true } });

  const rows = months.map(({ month, a, z }) => {
    const until = z < now ? z : now, first = dayNo(a), last = Math.max(first, dayNo(new Date(until.getTime() - 1))) + 1; // midnights that have passed, today's stay counted so far
    const inside = (d: Date | null, x: Date, y: Date) => !!d && d >= x && d < y;
    const out = stays.filter((s) => inside(s.dischargedAt, a, z)), dead = out.filter((s) => s.dischargeType === "DEATH");
    const patientDays = stays.reduce((n, s) => { const i = dayNo(s.admittedAt), o = s.dischargedAt ? Math.max(dayNo(s.dischargedAt), i + 1) : dayNo(now) + 1; return n + Math.max(0, Math.min(o, last) - Math.max(i, first)); }, 0);
    const stayed = out.reduce((n, s) => n + Math.max(1, dayNo(s.dischargedAt!) - dayNo(s.admittedAt)), 0), days = last - first, b = births.filter((x) => inside(x.bornAt, a, z));
    return {
      month, beds, atStart: stays.filter((s) => s.admittedAt < a && (!s.dischargedAt || s.dischargedAt >= a)).length, admissions: stays.filter((s) => inside(s.admittedAt, a, z)).length, discharges: out.length, deaths: dead.length, deathsWithin48h: dead.filter((s) => s.dischargedAt!.getTime() - s.admittedAt.getTime() < 2 * DAY).length,
      atEnd: stays.filter((s) => s.admittedAt < until && (!s.dischargedAt || s.dischargedAt >= until)).length, patientDays, stayed, occupancyPct: beds && a < now ? round((patientDays / (beds * days)) * 100) : null, averageStay: out.length ? round(stayed / out.length) : null, turnover: beds ? Math.round((out.length / beds) * 100) / 100 : null, births: b.filter((x) => x.outcome === "LIVE").length, stillBirths: b.filter((x) => x.outcome === "STILL").length,
    };
  });
  const sum = (k: "admissions" | "discharges" | "deaths" | "patientDays" | "stayed" | "births" | "stillBirths") => rows.reduce((n, r) => n + r[k], 0);

  // What patients were treated for: the coded principal diagnosis of finished stays, and every coded diagnosis that was not ruled out at a visit.
  const morbidity = await tx.$queryRaw<{ system: string; version: string; code: string; title: string; stays: number; deaths: number; visits: number; er: number }[]>`
    SELECT d.system, max(d.version) AS version, d.code, (array_agg(d.text ORDER BY d.recorded_at DESC))[1] AS title,
           count(DISTINCT d.admission_id)::int AS stays, count(DISTINCT d.admission_id) FILTER (WHERE a.discharge_type = 'DEATH')::int AS deaths, count(DISTINCT d.consultation_id)::int AS visits, count(DISTINCT d.er_visit_id)::int AS er
      FROM hms.diagnoses d LEFT JOIN hms.admissions a ON a.tenant_id = d.tenant_id AND a.id = d.admission_id LEFT JOIN hms.er_visits e ON e.tenant_id = d.tenant_id AND e.id = d.er_visit_id
      LEFT JOIN hms.consultations c ON c.tenant_id = d.tenant_id AND c.id = d.consultation_id
     WHERE d.ended_at IS NULL AND d.code IS NOT NULL AND d.certainty <> 'RULED_OUT' AND d.branch_id = ANY(${branchIds}::uuid[])
       AND ((d.admission_id IS NOT NULL AND d.stage = 'FINAL' AND d.role = 'PRINCIPAL' AND a.discharged_at >= ${start} AND a.discharged_at < ${end})
         OR (d.consultation_id IS NOT NULL AND c.completed_at >= ${start} AND c.completed_at < ${end}) OR (d.er_visit_id IS NOT NULL AND e.arrived_at >= ${start} AND e.arrived_at < ${end}))
     GROUP BY d.system, d.code ORDER BY stays DESC, visits DESC, er DESC, d.code LIMIT 500`;
  const uncoded = await tx.admission.count({ where: { ...scope, dischargedAt: { gte: start, lt: end }, diagnoses: { none: { endedAt: null, stage: "FINAL", role: "PRINCIPAL", code: { not: null } } } } });
  return {
    from, to, beds, months: rows.map(({ stayed: _s, ...r }) => r), morbidity, uncodedStays: uncoded,
    total: { admissions: sum("admissions"), discharges: sum("discharges"), deaths: sum("deaths"), patientDays: sum("patientDays"), births: sum("births"), stillBirths: sum("stillBirths"), averageStay: sum("discharges") ? round(sum("stayed") / sum("discharges")) : null, turnover: beds ? Math.round((sum("discharges") / beds) * 100) / 100 : null, deathRatePct: sum("discharges") ? round((sum("deaths") / sum("discharges")) * 100) : null },
  };
}
