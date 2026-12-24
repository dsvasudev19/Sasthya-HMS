/**
 * Which bag may go to which patient. Pure functions with no database, so every pairing is tested.
 *
 * Sources, both of the Ministry of Health and Family Welfare, Government of India:
 *  [S] National Standards for Blood Centres and Blood Transfusion Services in India, 2nd edition, 2022 (DGHS), sections 8.12 to 8.14.
 *  [G] Good Blood Transfusion Practices: Guidance for Rational Use of Blood, 2022 (National Institute of Biologicals), pages 13, 18, 20, 21, 33 and 34.
 *
 *  Whole blood  the patient's own ABO group only; group O whole blood is no universal donor ([G] p. 18).
 *  Red cells    compatible with the patient's plasma: no A or B antigen the patient lacks ([S] 8.12.1, table in [G] pp. 20 to 21).
 *  Plasma       the same group, or compatible with the patient's red cells ([S] 8.12.3). Rh does not matter.
 *  Platelets    the same ABO and Rh where possible; any group when supply is short and no red cells can be seen in the bag ([S] 8.12.4).
 *  Cryo         no grouping needed ([S] 8.12.3); own group or AB preferred for newborns and small children ([G] p. 33).
 *  Rh           an Rh-negative patient gets Rh-negative red cells. Rh-positive ones only without Rh antibodies and with the treating doctor's consent ([S] 8.12.1).
 *  Not grouped  group O red cells in an emergency, Rh-negative preferred, above all for girls and women who can have children ([G] p. 13).
 */
export const BLOOD_ABO = ["A", "B", "AB", "O"] as const;
export type Abo = (typeof BLOOD_ABO)[number];
export type Rh = "POS" | "NEG";
export const BLOOD_COMPONENTS = { RED_CELLS: "Packed red cells", WHOLE_BLOOD: "Whole blood", PLATELETS: "Platelets", PLASMA: "Fresh frozen plasma", CRYO: "Cryoprecipitate" } as const;
export type BloodComponent = keyof typeof BLOOD_COMPONENTS;
export type BloodOverride = "UNCROSSMATCHED" | "RH_POSITIVE" | "PLATELET_GROUP";
/** Null means the group is not known, never "probably". */
export interface Recipient { abo: Abo | null; rh: Rh | null; antibodyScreen?: "NEGATIVE" | "POSITIVE" | "NOT_DONE" }
export interface BloodVerdict { /** DOCTOR: only with a doctor's written reason of the kind in `needs`. */ verdict: "YES" | "DOCTOR" | "NO"; needs?: BloodOverride; why: string }

const antigens = (g: Abo) => (g === "O" ? "" : g);
/** Every antigen of `a` is also on `b`. */
const within = (a: Abo, b: Abo) => [...antigens(a)].every((x) => antigens(b).includes(x));
export const groupText = (abo: string | null | undefined, rh: string | null | undefined) => (abo && rh ? `${abo}${rh === "POS" ? "+" : "-"}` : "not known");

export function bloodFits(component: BloodComponent, unit: { abo: Abo; rh: Rh }, to: Recipient): BloodVerdict {
  const yes = (why: string): BloodVerdict => ({ verdict: "YES", why }), no = (why: string): BloodVerdict => ({ verdict: "NO", why });
  const doctor = (needs: BloodOverride, why: string): BloodVerdict => ({ verdict: "DOCTOR", needs, why });
  const bag = groupText(unit.abo, unit.rh), patient = groupText(to.abo, to.rh);
  switch (component) {
    case "CRYO": return yes("Cryoprecipitate needs no group match");
    case "PLASMA":
      if (!to.abo) return unit.abo === "AB" ? yes("Group AB plasma, because the patient's group is not known") : no("The patient's group is not known, so only group AB plasma can be given");
      return within(to.abo, unit.abo) ? yes("The plasma has no antibody against the patient's red cells") : no(`Group ${unit.abo} plasma has antibodies against the red cells of a group ${to.abo} patient`);
    case "PLATELETS":
      if (to.abo && to.rh && unit.abo === to.abo && (unit.rh === to.rh || unit.rh === "NEG")) return yes("Same group");
      return doctor("PLATELET_GROUP", to.abo ? `${bag} platelets for a ${patient} patient: only when the same group cannot be had and no red cells can be seen in the bag` : "The patient's group is not known");
    case "WHOLE_BLOOD":
      if (!to.abo || !to.rh) return no("Whole blood is given only when the patient's group is known. Use group O red cells in an emergency");
      if (unit.abo !== to.abo) return no(`Whole blood must be the patient's own group. The bag is ${bag}, the patient ${patient}`);
      break;
    case "RED_CELLS":
      if (!to.abo || !to.rh) {
        if (unit.abo !== "O") return no("The patient's group is not known, so only group O red cells can be given");
        return unit.rh === "NEG" ? yes("Group O Rh-negative red cells, because the patient's group is not known") : doctor("UNCROSSMATCHED", "Group O Rh-positive for a patient whose group is not known. Use Rh-negative if there is any, above all for a girl or a woman who can have children");
      }
      if (!within(unit.abo, to.abo)) return no(`${bag} red cells must never be given to a ${patient} patient`);
      break;
  }
  if (to.rh === "NEG" && unit.rh === "POS") {
    if (to.antibodyScreen === "POSITIVE") return no("The patient is Rh-negative and has red cell antibodies. Rh-positive blood cannot be given");
    return doctor("RH_POSITIVE", `Rh-positive blood for an Rh-negative patient${to.antibodyScreen === "NEGATIVE" ? "" : ", and the antibody screen is not done"}: only to save life when no Rh-negative blood can be had`);
  }
  return yes(unit.abo === to.abo && unit.rh === to.rh ? "Same group" : `${bag} suits a ${patient} patient`);
}

/** Bags in the order they should be offered: own group first, then what runs out soonest. */
export const bloodOrder = <U extends { abo: string; rh: string; expiresAt: Date | string }>(units: U[], to: Recipient): U[] => {
  const far = (u: U) => (u.abo === to.abo && u.rh === to.rh ? 0 : u.abo === to.abo ? 1 : u.rh === "NEG" && !to.rh ? 2 : 3);
  return [...units].sort((a, b) => far(a) - far(b) || new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime());
};

const DAY = 86_400_000;
/**
 * The longest a component may be kept, where the source gives one. Drugs Rules 1945, Schedule F, Part XII-B, with [S] 8.10: CPDA-1 blood and its red cells
 * 35 days, platelets 5 days (day of collection = day 0), plasma and cryoprecipitate 1 year. For any other solution the expiry on the bag maker's label is typed in.
 */
export function longestExpiry(component: BloodComponent, collectedOn: string, anticoagulant?: string | null): Date | null {
  const end = (days: number) => new Date(Date.parse(`${collectedOn}T23:59:59+05:30`) + days * DAY);
  if (component === "PLATELETS") return end(5);
  if (component === "PLASMA" || component === "CRYO") return end(365);
  return anticoagulant === "CPDA-1" ? end(35) : null;
}

// ── donors ──

/**
 * Who may give blood today. Guidelines for Blood Donor Selection and Blood Donor Referral, 2017 (National Blood Transfusion Council), and the CDSCO Blood Centre
 * Division's questions and answers: 18 to 65 years (first time up to 60), 45 kg for 350 ml and 55 kg for 450 ml, haemoglobin 12.5 g/dL, blood pressure 100 to 140
 * over 60 to 90, pulse 60 to 100, 90 days between donations for men and 120 for women. For someone recorded as neither, the longer gap is used.
 */
export interface DonorCheck { age: number; firstTime: boolean; gender: string; weightKg: number; hbTenths: number; systolic: number; diastolic: number; pulse: number; volumeMl: number; daysSinceLast: number | null }
export const DONATION_GAP = { MALE: 90, FEMALE: 120, OTHER: 120 } as const;
export function donorProblems(d: DonorCheck): string[] {
  const out: string[] = [], gap = DONATION_GAP[d.gender as keyof typeof DONATION_GAP] ?? 120, oldest = d.firstTime ? 60 : 65;
  if (d.age < 18) out.push("The donor is under 18");
  if (d.age > oldest) out.push(d.firstTime ? "A first donation is taken up to the age of 60" : "The donor is over 65");
  const least = d.volumeMl > 350 ? 55 : 45;
  if (d.weightKg < least) out.push(`The donor must weigh at least ${least} kg for ${d.volumeMl} ml`);
  if (d.hbTenths < 125) out.push("Haemoglobin must be 12.5 g/dL or more");
  if (d.systolic < 100 || d.systolic > 140 || d.diastolic < 60 || d.diastolic > 90) out.push("Blood pressure must be between 100/60 and 140/90");
  if (d.pulse < 60 || d.pulse > 100) out.push("Pulse must be between 60 and 100");
  if (d.daysSinceLast !== null && d.daysSinceLast < gap) out.push(`The last donation was ${d.daysSinceLast} days ago. The gap is ${gap} days`);
  return out;
}

/** The common reasons to turn a donor away and for how long, from the same 2017 guidelines. `days: null` is for good; `days: 0` means the medical officer sets the date. */
export const DEFERRAL_REASONS = {
  LOW_HB: { label: "Low haemoglobin", days: 0 }, COLD_FEVER: { label: "Cold, cough or fever, until well", days: 0 }, MEDICINE: { label: "Taking a medicine", days: 0 },
  ANTIBIOTIC: { label: "Antibiotics, after the last dose", days: 14 }, VACCINE: { label: "Vaccine that is not live", days: 14 }, VACCINE_LIVE: { label: "Live vaccine", days: 28 }, RABIES_VACCINE: { label: "Rabies vaccine after a bite", days: 365 },
  MALARIA: { label: "Malaria, after recovery", days: 90 }, DENGUE: { label: "Dengue or chikungunya, after recovery", days: 180 }, TYPHOID: { label: "Typhoid, after recovery", days: 365 }, HEPATITIS_A_E: { label: "Hepatitis A or E", days: 365 },
  TATTOO: { label: "Tattoo, piercing or acupuncture", days: 365 }, TRANSFUSED: { label: "Received blood", days: 365 }, MAJOR_SURGERY: { label: "Major surgery, after recovery", days: 365 }, MINOR_SURGERY: { label: "Minor surgery, after recovery", days: 180 }, DENTAL: { label: "Tooth taken out", days: 180 },
  DELIVERY: { label: "Delivery", days: 365 }, ABORTION: { label: "Abortion or miscarriage", days: 180 }, BREASTFEEDING: { label: "Breastfeeding, until it ends", days: 0 },
  PERMANENT_ILLNESS: { label: "An illness that rules out donating", days: null }, OTHER: { label: "Another reason", days: 0 },
  /** Written by the system when an infection test is reactive. Its label is shown only to people who may see those results. */
  INFECTION_TEST: { label: "Infection test", days: null },
} as const satisfies Record<string, { label: string; days: number | null }>;
export type DeferralReason = keyof typeof DEFERRAL_REASONS;

/** The five tests every bag must pass before it can be used: Drugs Rules 1945, Schedule F, Part XII-B. */
export const INFECTION_TESTS = { HIV: "HIV I and II", HBSAG: "Hepatitis B (HBsAg)", HCV: "Hepatitis C", SYPHILIS: "Syphilis (VDRL or equivalent)", MALARIA: "Malaria" } as const;
export type InfectionTest = keyof typeof INFECTION_TESTS;
export type InfectionResult = "NON_REACTIVE" | "REACTIVE" | "INDETERMINATE";
/**
 * Where a donation stands. One reactive result decides, and a later non-reactive repeat does not take it back ([S] 8.9: reactive and initially reactive
 * units are discarded). It is clear only when the newest result of all five is non-reactive.
 */
export function donationOutcome(results: { test: string; result: string }[]): "COLLECTED" | "CLEARED" | "REACTIVE" {
  if (results.some((r) => r.result === "REACTIVE")) return "REACTIVE";
  const latest = new Map(results.map((r) => [r.test, r.result])); // in the order they were entered
  return Object.keys(INFECTION_TESTS).every((t) => latest.get(t) === "NON_REACTIVE") ? "CLEARED" : "COLLECTED";
}

// ── reactions ──

/** The lists of the Transfusion Reaction Reporting Form, version 2: Haemovigilance Programme of India, National Institute of Biologicals. */
export const REACTION_SYMPTOMS = {
  General: { CHILLS: "Chills", FEVER: "Fever", RIGORS: "Rigors", NAUSEA: "Nausea", VOMITING: "Vomiting", URTICARIA: "Urticaria", ITCHING: "Itching", ANXIETY: "Anxiety", RESTLESSNESS: "Restlessness", FLUSHING: "Flushing", OEDEMA: "Swelling at the site", JAUNDICE: "Jaundice" },
  Pain: { PAIN_ABDOMEN: "Abdominal pain", PAIN_CHEST: "Chest pain", PAIN_SITE: "Pain at the infusion site", PAIN_BACK: "Back or flank pain" },
  Breathing: { WHEEZE: "Wheeze", DYSPNOEA: "Breathlessness", HYPOXAEMIA: "Low oxygen", COUGH: "Cough", INFILTRATES: "Infiltrates on both sides of the chest X-ray" },
  Kidney: { HAEMOGLOBINURIA: "Haemoglobin in urine", HAEMATURIA: "Blood in urine", OLIGURIA: "Little urine" },
  Circulation: { HYPERTENSION: "High blood pressure", HYPOTENSION: "Low blood pressure", TACHYCARDIA: "Fast pulse", RAISED_JVP: "Raised JVP", ARRHYTHMIA: "Irregular heartbeat" },
} as const;
export const REACTION_NATURE = {
  FNHTR: "Febrile non-haemolytic reaction", ALLERGIC: "Allergic reaction", ANAPHYLAXIS: "Anaphylaxis", TAD: "Transfusion associated dyspnoea (TAD)", TACO: "Circulatory overload (TACO)", TRALI_DEFINITE: "Acute lung injury (TRALI), definite", TRALI_POSSIBLE: "Acute lung injury (TRALI), possible",
  BACTERIAL: "Bacterial infection from the transfusion", MALARIA: "Malaria from the transfusion", PTP: "Post transfusion purpura", TAGVHD: "Graft versus host disease (TAGvHD)", HAEMOLYSIS_ABO: "Immune haemolysis, ABO incompatibility", HAEMOLYSIS_OTHER: "Immune haemolysis, other antibodies",
  HAEMOLYSIS_NON_IMMUNE: "Non-immune haemolysis", HYPOTENSIVE: "Hypotensive reaction", OTHER: "Other reaction",
} as const;
export const REACTION_OUTCOME = { RECOVERED: "Recovered", SEQUELAE: "Recovered with sequelae", DEATH: "Death following the reaction", UNKNOWN: "Not known" } as const;
export const REACTION_IMPUTABILITY = { DEFINITE: "Definite (certain)", PROBABLE: "Probable (likely)", POSSIBLE: "Possible", UNLIKELY: "Unlikely (doubtful)", EXCLUDED: "Excluded", NOT_ASSESSED: "Not assessed" } as const;
