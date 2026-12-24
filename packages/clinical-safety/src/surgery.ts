/**
 * Based on the WHO Surgical Safety Checklist, © World Health Organization 2009. All rights reserved.
 *
 * WHO encourages adapting it to local practice (https://www.who.int/teams/integrated-health-services/patient-safety/research/safe-surgery/tool-and-resources).
 * An adapted version must not carry the WHO logo and has to say the sentence above, so the screen shows CHECKLIST_CREDIT and no logo. The items and their order
 * follow the 2009 checklist and its implementation manual; the wording is shortened.
 */
export const CHECKLIST_CREDIT = "Based on the WHO Surgical Safety Checklist, © World Health Organization 2009. All rights reserved.";
export type Phase = "SIGN_IN" | "TIME_OUT" | "SIGN_OUT";
export interface CheckItem { key: string; ask: string; /** The answers to choose from. Left out: it is simply done or not. */ options?: { value: string; label: string; /** Worth stopping for: shown in amber. */ care?: boolean }[] }
const yesNa = [{ value: "YES", label: "Yes" }, { value: "NA", label: "Not needed" }];
export const CHECKLIST: Record<Phase, { title: string; when: string; who: string; items: CheckItem[] }> = {
  SIGN_IN: { title: "Sign in", when: "Before anaesthesia", who: "Nurse and anaesthetist", items: [
    { key: "identity", ask: "The patient has confirmed name, site, operation and consent" },
    { key: "site", ask: "The site is marked", options: yesNa },
    { key: "machine", ask: "The anaesthesia machine and medicines are checked" },
    { key: "oximeter", ask: "The pulse oximeter is on the patient and working" },
    { key: "allergy", ask: "Known allergy", options: [{ value: "NO", label: "No" }, { value: "YES", label: "Yes", care: true }] },
    { key: "airway", ask: "Difficult airway or risk of aspiration", options: [{ value: "NO", label: "No" }, { value: "YES", label: "Yes, and help and equipment are here", care: true }] },
    { key: "blood", ask: "Risk of losing more than 500 ml of blood (7 ml/kg in a child)", options: [{ value: "NO", label: "No" }, { value: "YES", label: "Yes, and two IV lines or central access and fluids are planned", care: true }] },
  ] },
  TIME_OUT: { title: "Time out", when: "Before the first cut", who: "Nurse, anaesthetist and surgeon", items: [
    { key: "team", ask: "Everyone has said their name and role" },
    { key: "confirm", ask: "Patient's name, operation and site of the cut are confirmed aloud" },
    { key: "antibiotic", ask: "Antibiotic given within the last 60 minutes", options: yesNa },
    { key: "surgeon", ask: "Surgeon: critical steps, how long it will take, expected blood loss" },
    { key: "anaesthetist", ask: "Anaesthetist: any concern about this patient" },
    { key: "nursing", ask: "Nurses: sterility is confirmed, any equipment problem is said" },
    { key: "imaging", ask: "The scans needed are on display", options: yesNa },
  ] },
  SIGN_OUT: { title: "Sign out", when: "Before the patient leaves the theatre", who: "Nurse, anaesthetist and surgeon", items: [
    { key: "procedure", ask: "The nurse says aloud what operation was done" },
    { key: "counts", ask: "Instruments, sponges and needles are counted and complete", options: [{ value: "YES", label: "Complete" }, { value: "NA", label: "Not needed" }] },
    { key: "specimen", ask: "Specimens are labelled, with the patient's name read aloud", options: [{ value: "YES", label: "Yes" }, { value: "NA", label: "No specimen" }] },
    { key: "equipment", ask: "Equipment problems are noted, or there were none" },
    { key: "recovery", ask: "Surgeon, anaesthetist and nurse have said what matters for recovery" },
  ] },
};
/** The first item without a proper answer, or null when the stop is complete. */
export function unanswered(phase: Phase, answers: Record<string, unknown>): CheckItem | null {
  return CHECKLIST[phase].items.find((i) => (i.options ? !i.options.some((o) => o.value === answers[i.key]) : answers[i.key] !== "YES")) ?? null;
}
