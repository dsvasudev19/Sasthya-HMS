import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BLOOD_ABO, bloodFits, bloodOrder, donationOutcome, donorProblems, longestExpiry, type Abo, type BloodComponent, type Rh } from "./blood";

const RH: Rh[] = ["POS", "NEG"];
/** Written out by hand from the two guidelines named in blood.ts, not derived from the code: patient's group -> groups of bag that suit. */
const RED: Record<Abo, Abo[]> = { O: ["O"], A: ["A", "O"], B: ["B", "O"], AB: ["AB", "A", "B", "O"] };
const PLASMA: Record<Abo, Abo[]> = { O: ["O", "A", "B", "AB"], A: ["A", "AB"], B: ["B", "AB"], AB: ["AB"] };

describe("which bag may go to which patient", () => {
  it("red cells: all 64 pairings of ABO and Rh", () => {
    let n = 0;
    for (const p of BLOOD_ABO) for (const prh of RH) for (const u of BLOOD_ABO) for (const urh of RH) {
      const r = bloodFits("RED_CELLS", { abo: u, rh: urh }, { abo: p, rh: prh, antibodyScreen: "NEGATIVE" }); n++;
      const want = !RED[p].includes(u) ? "NO" : prh === "NEG" && urh === "POS" ? "DOCTOR" : "YES";
      assert.equal(r.verdict, want, `${u}${urh} to ${p}${prh}`);
      if (want === "DOCTOR") assert.equal(r.needs, "RH_POSITIVE");
    }
    assert.equal(n, 64);
  });
  it("whole blood: own ABO group only, O is no universal donor", () => {
    for (const p of BLOOD_ABO) for (const prh of RH) for (const u of BLOOD_ABO) for (const urh of RH)
      assert.equal(bloodFits("WHOLE_BLOOD", { abo: u, rh: urh }, { abo: p, rh: prh }).verdict, p !== u ? "NO" : prh === "NEG" && urh === "POS" ? "DOCTOR" : "YES", `${u}${urh} to ${p}${prh}`);
  });
  it("plasma: the other way round, and Rh does not matter", () => {
    for (const p of BLOOD_ABO) for (const prh of RH) for (const u of BLOOD_ABO) for (const urh of RH)
      assert.equal(bloodFits("PLASMA", { abo: u, rh: urh }, { abo: p, rh: prh }).verdict, PLASMA[p].includes(u) ? "YES" : "NO", `${u} plasma to ${p}`);
  });
  it("platelets: same group freely, any other only with a doctor's reason, never refused outright", () => {
    for (const p of BLOOD_ABO) for (const prh of RH) for (const u of BLOOD_ABO) for (const urh of RH) {
      const r = bloodFits("PLATELETS", { abo: u, rh: urh }, { abo: p, rh: prh });
      assert.equal(r.verdict, u === p && !(prh === "NEG" && urh === "POS") ? "YES" : "DOCTOR", `${u}${urh} to ${p}${prh}`);
    }
  });
  it("cryoprecipitate needs no match", () => { for (const u of BLOOD_ABO) for (const rh of RH) assert.equal(bloodFits("CRYO", { abo: u, rh }, { abo: null, rh: null }).verdict, "YES"); });
  it("a patient whose group is not known gets O red cells or AB plasma, and no whole blood", () => {
    const to = { abo: null, rh: null };
    for (const abo of BLOOD_ABO) for (const rh of RH) {
      assert.equal(bloodFits("RED_CELLS", { abo, rh }, to).verdict, abo !== "O" ? "NO" : rh === "NEG" ? "YES" : "DOCTOR");
      assert.equal(bloodFits("PLASMA", { abo, rh }, to).verdict, abo === "AB" ? "YES" : "NO");
      assert.equal(bloodFits("WHOLE_BLOOD", { abo, rh }, to).verdict, "NO");
      assert.equal(bloodFits("PLATELETS", { abo, rh }, to).verdict, "DOCTOR");
    }
    assert.equal(bloodFits("RED_CELLS", { abo: "A", rh: "NEG" }, { abo: "A", rh: null }).verdict, "NO", "half a group is not a group");
  });
  it("never Rh-positive for an Rh-negative patient with antibodies, whatever the doctor writes", () => {
    for (const c of ["RED_CELLS", "WHOLE_BLOOD"] as BloodComponent[]) assert.equal(bloodFits(c, { abo: "A", rh: "POS" }, { abo: "A", rh: "NEG", antibodyScreen: "POSITIVE" }).verdict, "NO");
    assert.match(bloodFits("RED_CELLS", { abo: "A", rh: "POS" }, { abo: "A", rh: "NEG", antibodyScreen: "NOT_DONE" }).why, /screen is not done/);
  });
  it("offers the patient's own group first, then what expires first", () => {
    const u = (id: string, abo: string, rh: string, d: number) => ({ id, abo, rh, expiresAt: new Date(2026, 0, d) });
    assert.deepEqual(bloodOrder([u("o", "O", "NEG", 1), u("late", "A", "POS", 9), u("neg", "A", "NEG", 2), u("soon", "A", "POS", 4)], { abo: "A", rh: "POS" }).map((x) => x.id), ["soon", "late", "neg", "o"]);
    assert.deepEqual(bloodOrder([u("pos", "O", "POS", 1), u("neg", "O", "NEG", 9)], { abo: null, rh: null }).map((x) => x.id), ["neg", "pos"], "group not known: Rh-negative first");
  });
});

describe("donors, tests and expiry", () => {
  const fit = { age: 30, firstTime: false, gender: "MALE", weightKg: 60, hbTenths: 140, systolic: 120, diastolic: 80, pulse: 72, volumeMl: 450, daysSinceLast: 90 };
  it("takes a fit donor, at the edges too", () => {
    for (const d of [{}, { age: 18 }, { age: 65 }, { weightKg: 55 }, { volumeMl: 350, weightKg: 45 }, { hbTenths: 125 }, { systolic: 100, diastolic: 60 }, { systolic: 140, diastolic: 90 }, { gender: "FEMALE", daysSinceLast: 120 }, { daysSinceLast: null, firstTime: true, age: 60 }]) assert.deepEqual(donorProblems({ ...fit, ...d }), [], JSON.stringify(d));
  });
  it("turns away one step past each edge", () => {
    for (const d of [{ age: 17 }, { age: 66 }, { age: 61, firstTime: true }, { weightKg: 54 }, { volumeMl: 350, weightKg: 44 }, { hbTenths: 124 }, { systolic: 141 }, { diastolic: 91 }, { systolic: 99 }, { diastolic: 59 }, { pulse: 101 }, { pulse: 59 }, { daysSinceLast: 89 }, { gender: "FEMALE", daysSinceLast: 119 }, { gender: "OTHER", daysSinceLast: 100 }]) assert.equal(donorProblems({ ...fit, ...d }).length, 1, JSON.stringify(d));
  });
  it("clears a donation only when all five tests are non-reactive, and one reactive result stays", () => {
    const all = ["HIV", "HBSAG", "HCV", "SYPHILIS", "MALARIA"].map((test) => ({ test, result: "NON_REACTIVE" }));
    assert.equal(donationOutcome(all), "CLEARED");
    for (let i = 0; i < 5; i++) {
      assert.equal(donationOutcome(all.filter((_, n) => n !== i)), "COLLECTED");
      assert.equal(donationOutcome([...all, { test: all[i]!.test, result: "REACTIVE" }, all[i]!]), "REACTIVE");
      assert.equal(donationOutcome([...all, { test: all[i]!.test, result: "INDETERMINATE" }]), "COLLECTED");
    }
  });
  it("knows how long a component keeps where a rule says so, and says nothing where it does not", () => {
    const day = (d: Date | null) => d && new Date(d.getTime() + 19_800_000).toISOString().slice(0, 10);
    assert.equal(day(longestExpiry("PLATELETS", "2026-12-24")), "2026-12-29");
    assert.equal(day(longestExpiry("RED_CELLS", "2026-12-24", "CPDA-1")), "2027-01-28");
    assert.equal(day(longestExpiry("PLASMA", "2026-12-24")), "2027-12-24");
    assert.equal(longestExpiry("RED_CELLS", "2026-12-24", "SAGM"), null);
  });
});
