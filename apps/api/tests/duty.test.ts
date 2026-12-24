import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { dutyAt, endOf, type Mark } from "../src/duty";
import { addStaff, staffToken } from "./helpers";
import { hospital, type Hospital } from "./moneyKit";

const D = (s: string) => new Date(`${s}T00:00:00Z`), T = (s: string) => new Date(`${s}:00+05:30`);
const mark = (day: string, inAt: string, outAt?: string): Mark => ({ id: day, date: D(day), checkInAt: T(inAt), checkOutAt: outAt ? T(outAt) : null });
const night = { date: D("2026-03-10"), startTime: "20:00", endTime: "08:00" }, daytime = { date: D("2026-03-10"), startTime: "08:00", endTime: "14:00" };
const says = (r: ReturnType<typeof dutyAt>) => [r.running?.id ?? null, r.day.toISOString().slice(0, 10)];

describe("which duty somebody is on", () => {
  it("a night that began yesterday runs until its end and a little longer, with or without a roster", () => {
    const m = [mark("2026-03-10", "2026-03-10T19:50")];
    assert.equal(endOf(night), T("2026-03-11T08:00").getTime());
    for (const planned of [[night], []]) for (const t of ["2026-03-10T23:59", "2026-03-11T00:01", "2026-03-11T08:10"]) assert.deepEqual(says(dutyAt(T(t), m, planned)), ["2026-03-10", "2026-03-10"], t);
    assert.deepEqual(says(dutyAt(T("2026-03-11T19:55"), m, [night])), [null, "2026-03-11"], "the next night is a new duty, even if last night was never signed out");
  });
  it("whoever forgot to sign out yesterday starts afresh this morning", () => {
    const m = [mark("2026-03-10", "2026-03-10T08:00")];
    assert.deepEqual(says(dutyAt(T("2026-03-11T08:00"), m, [daytime])), [null, "2026-03-11"]);
    assert.deepEqual(says(dutyAt(T("2026-03-11T08:00"), m, [])), [null, "2026-03-11"]);
    assert.deepEqual(says(dutyAt(T("2026-03-11T06:00"), [mark("2026-03-10", "2026-03-10T15:00")], [{ ...daytime, startTime: "15:00", endTime: "22:00" }])), [null, "2026-03-11"], "15 hours, but the roster says it ended at ten");
  });
  it("arriving after midnight for a night that began before it counts for that night, so the next one stays free", () => {
    assert.deepEqual(says(dutyAt(T("2026-03-11T00:20"), [], [night])), [null, "2026-03-10"]);
    assert.deepEqual(says(dutyAt(T("2026-03-11T08:30"), [], [night])), [null, "2026-03-11"]);
  });
});

describe("signing in and out for duty", () => {
  let h: Hospital, nurse: { id: string }, token: string;
  before(async () => { h = await hospital("duty"); const n = await addStaff(h.T, "NURSE", "Night Nurse"); nurse = n; token = await staffToken(h.app, n.phone); });
  after(async () => { await h.done(); });
  const punch = (body?: object) => h.call(token, "POST", "/attendance/punch", body ?? {}), me = async () => (await h.call(token, "GET", "/attendance/me")).body;
  const day = (n: number) => D(new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10));
  const marks = () => h.raw((tx) => tx.attendance.findMany({ where: { identityId: nurse.id }, orderBy: { date: "asc" } }));

  it("the night nurse signs out of last night in the morning, and in again for tonight", async () => {
    const branchId = (await h.raw((tx) => tx.branch.findFirstOrThrow({}))).id, began = new Date(Date.now() - 9 * 3_600_000);
    await h.raw((tx) => tx.attendance.create({ data: { tenantId: h.T.tenantId, branchId, identityId: nurse.id, date: day(-1), checkInAt: began } }));
    // Planned to end an hour from now, whatever the time is while this runs.
    const end = new Date(Date.now() + 6.5 * 3_600_000).toISOString().slice(11, 16), crosses = new Date(Date.now() + 6.5 * 3_600_000).getUTCDate() === new Date(Date.now() + 5.5 * 3_600_000).getUTCDate();
    await h.raw((tx) => tx.shift.create({ data: { tenantId: h.T.tenantId, branchId, identityId: nurse.id, date: day(-1), startTime: "23:59", endTime: crosses ? end : "23:58", kind: "NIGHT", createdBy: h.users.adm } }));
    assert.equal((await me()).checkedIn, true);
    assert.equal((await h.call(token, "GET", "/roster/me")).body.shifts.length, 1, "last night's shift is shown until it is over");
    assert.equal((await punch({ action: "IN" })).status, 409);
    const out = await h.ok(punch({ action: "OUT" }), 200); assert.equal(out.checkedIn, false);
    const [last, ...none] = await marks(); assert.ok(last!.checkOutAt); assert.equal(last!.date.getTime(), day(-1).getTime()); assert.equal(none.length, 0);
    assert.equal((await punch({ action: "OUT" })).status, 409, "sent twice, it does not start a new duty");
    assert.equal((await h.ok(punch(), 200)).checkedIn, true); assert.equal((await marks()).at(-1)!.date.getTime(), day(0).getTime());
  });
  it("one press sent twice at the same moment signs in once", async () => {
    const other = await staffToken(h.app, (await addStaff(h.T, "NURSE", "Two Taps")).phone), press = () => h.call(other, "POST", "/attendance/punch", { action: "IN" });
    assert.deepEqual((await Promise.all([press(), press()])).map((r) => r.status).sort(), [200, 409]);
  });
});
