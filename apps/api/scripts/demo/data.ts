// Everything the demonstration hospital is made of. All of it is invented: surnames are words for "sample" and "example", and no figure comes from a real person.
export type Role = "OWNER" | "ADMIN" | "DEV" | "DIYA" | "SUREN" | "ANIKA" | "NISHA" | "NAVEEN" | "RAVI" | "ISHA" | "PRIYA" | "PADMA" | "LATA";
export const STAFF: { key: Role; name: string; role: string; login: string; shows: string }[] = [
  { key: "OWNER", name: "Omkar Demo", role: "OWNER", login: "owner", shows: "everything" },
  { key: "ADMIN", name: "Aditi Demo", role: "ADMIN", login: "admin", shows: "running the hospital day to day, approvals, closing the day" },
  { key: "RAVI", name: "Ravi Demo", role: "RECEPTIONIST", login: "desk", shows: "front desk, booking, bills" },
  { key: "DEV", name: "Dr Anita Rao", role: "DOCTOR", login: "doctor", shows: "general medicine: the doctor of the demonstration script" },
  { key: "DIYA", name: "Dr Diya Demo", role: "DOCTOR", login: "child.doctor", shows: "children" },
  { key: "SUREN", name: "Dr Suren Demo", role: "DOCTOR", login: "surgeon", shows: "surgery and the theatre list" },
  { key: "ANIKA", name: "Dr Mohit Demo", role: "DOCTOR", login: "anaesthetist", shows: "anaesthesia" },
  { key: "NISHA", name: "Nisha Demo", role: "NURSE", login: "nurse", shows: "ward, vitals, emergency board" },
  { key: "NAVEEN", name: "Naveen Demo", role: "NURSE", login: "night.nurse", shows: "ward at night" },
  { key: "PRIYA", name: "Priya Demo", role: "PHARMACIST", login: "pharmacy", shows: "counter, stock, purchases" },
  { key: "LATA", name: "Lata Demo", role: "LAB_TECH", login: "lab", shows: "samples and results" },
  { key: "PADMA", name: "Dr Padma Demo", role: "PATHOLOGIST", login: "pathologist", shows: "verifying and releasing reports" },
  { key: "ISHA", name: "Isha Demo", role: "INSURANCE_DESK", login: "insurance", shows: "claims and company bills" },
];

/**
 * Numbers that ring nobody, as far as that can be arranged. India sets no numbers aside for stories. The levels 64 to 67 pass the check for a mobile
 * number, and no operator is listed for them (https://en.wikipedia.org/wiki/Mobile_telephone_numbering_in_India, read December 2026). If one is given
 * out one day, change this line. Nothing is sent to them in any case: the hospital carries the demonstration mark (src/demo.ts).
 */
export const phoneOf = (n: number) => `65000${String(n).padStart(5, "0")}`;

const SURNAMES = ["Namuna", "Udaharan", "Kalpit", "Example", "Sample"];
const ADULTS: [string, "F" | "M", number][] = [
  ["Kamala", "F", 58], ["Harish", "M", 47], ["Sulekha", "F", 34], ["Raghav", "M", 61], ["Meera", "F", 29], ["Dinesh", "M", 52], ["Lalita", "F", 66], ["Imran", "M", 38], ["Geeta", "F", 44], ["Bharat", "M", 71],
  ["Pooja", "F", 26], ["Joseph", "M", 55], ["Savitri", "F", 73], ["Nikhil", "M", 31], ["Farida", "F", 49], ["Mohan", "M", 63], ["Anjali", "F", 24], ["Gurpreet", "M", 42], ["Shanta", "F", 68], ["Vikas", "M", 36],
  ["Rekha", "F", 51], ["Tariq", "M", 45], ["Usha", "F", 60], ["Kiran", "M", 28], ["Mary", "F", 39], ["Suresh", "M", 57], ["Bhavna", "F", 33], ["Ashok", "M", 69], ["Nirmala", "F", 54], ["Yusuf", "M", 41],
  ["Chitra", "F", 48], ["Pradeep", "M", 50], ["Jaya", "F", 37], ["Rajendra", "M", 65], ["Tara", "F", 30], ["Lokesh", "M", 46], ["Parvati", "F", 76], ["Deepak", "M", 27], ["Zeenat", "F", 43], ["Umesh", "M", 59],
  ["Sharda", "F", 62], ["Anil", "M", 35], ["Vimala", "F", 56], ["Govind", "M", 74], ["Kavita", "F", 32], ["Balram", "M", 53],
];
const CHILDREN: [string, "F" | "M", number][] = [["Aarav", "M", 4], ["Ira", "F", 2], ["Kabir", "M", 7], ["Myra", "F", 9], ["Rohan", "M", 11], ["Sara", "F", 1], ["Vihaan", "M", 5], ["Diya", "F", 13], ["Arjun", "M", 8], ["Naina", "F", 3], ["Zoya", "F", 6], ["Om", "M", 10], ["Tanvi", "F", 12], ["Reyansh", "M", 2]];
export interface Person { n: number; name: string; gender: "FEMALE" | "MALE"; age: number; child: boolean }
export const PEOPLE: Person[] = [...ADULTS.map((a) => [...a, false] as const), ...CHILDREN.map((c) => [...c, true] as const)]
  .map(([first, g, age, child], i) => ({ n: i + 1, name: `${first} ${SURNAMES[i % SURNAMES.length]}`, gender: g === "F" ? "FEMALE" as const : "MALE" as const, age, child }));
/** Two people the demonstration script calls by name (docs/DEMO.md). As made up as the rest. Its third, Sunita Pawar, is registered in front of the audience: nobody here may be called that. */
export const RAMESH = 61, MEENA = 62;
PEOPLE.push({ n: RAMESH, name: "Ramesh Kale", gender: "MALE", age: 51, child: false }, { n: MEENA, name: "Meena Joshi", gender: "FEMALE", age: 36, child: false });

/** Prices are made up, per tablet or bottle, in paise. */
export const MEDICINES: { key: string; name: string; strength?: string; generic: string; form?: string; unit?: string; pack: number; packLabel?: string; price: number; h?: "H" | "H1"; qty: number; reorder: number; months: number; rack: string }[] = [
  { key: "para", name: "Paracetamol", strength: "500 mg", generic: "Paracetamol", pack: 10, price: 200, qty: 3000, reorder: 500, months: 22, rack: "A1" },
  { key: "parasyr", name: "Paracetamol syrup", strength: "250 mg/5 ml", generic: "Paracetamol", form: "SYRUP", unit: "bottle", pack: 1, packLabel: "bottle", price: 5_500, qty: 90, reorder: 20, months: 14, rack: "A2" },
  { key: "amox", name: "Amoxicillin", strength: "500 mg", generic: "Amoxicillin", form: "CAPSULE", unit: "capsule", pack: 10, price: 900, h: "H", qty: 1200, reorder: 200, months: 11, rack: "B1" },
  { key: "azith", name: "Azithromycin", strength: "500 mg", generic: "Azithromycin", pack: 3, price: 2_400, h: "H", qty: 400, reorder: 60, months: 16, rack: "B1" },
  { key: "cet", name: "Cetirizine", strength: "10 mg", generic: "Cetirizine", pack: 10, price: 250, qty: 1500, reorder: 200, months: 20, rack: "A3" },
  { key: "panto", name: "Pantoprazole", strength: "40 mg", generic: "Pantoprazole", pack: 15, price: 800, h: "H", qty: 1500, reorder: 250, months: 18, rack: "B2" },
  { key: "ors", name: "ORS", strength: "21 g", generic: "Oral rehydration salts", form: "OTHER", unit: "sachet", pack: 1, packLabel: "sachet", price: 2_200, qty: 260, reorder: 50, months: 24, rack: "A2" },
  { key: "metf", name: "Metformin", strength: "500 mg", generic: "Metformin", pack: 15, price: 300, h: "H", qty: 4000, reorder: 600, months: 15, rack: "C1" },
  { key: "glim", name: "Glimepiride", strength: "1 mg", generic: "Glimepiride", pack: 15, price: 500, h: "H", qty: 1500, reorder: 200, months: 13, rack: "C1" },
  { key: "amlo", name: "Amlodipine", strength: "5 mg", generic: "Amlodipine", pack: 15, price: 350, h: "H", qty: 2500, reorder: 400, months: 19, rack: "C2" },
  { key: "telmi", name: "Telmisartan", strength: "40 mg", generic: "Telmisartan", pack: 15, price: 700, h: "H", qty: 1800, reorder: 300, months: 17, rack: "C2" },
  { key: "ator", name: "Atorvastatin", strength: "10 mg", generic: "Atorvastatin", pack: 15, price: 650, h: "H", qty: 1500, reorder: 200, months: 12, rack: "C2" },
  { key: "ondan", name: "Ondansetron", strength: "4 mg", generic: "Ondansetron", pack: 10, price: 500, h: "H", qty: 500, reorder: 80, months: 21, rack: "B3" },
  { key: "zinc", name: "Zinc", strength: "20 mg", generic: "Zinc sulphate", pack: 10, price: 350, qty: 500, reorder: 100, months: 18, rack: "A3" },
  { key: "iron", name: "Iron and folic acid", strength: "100 mg", generic: "Ferrous ascorbate", pack: 10, price: 900, qty: 1200, reorder: 200, months: 16, rack: "A3" },
  { key: "salb", name: "Salbutamol inhaler", strength: "100 mcg", generic: "Salbutamol", form: "OTHER", unit: "inhaler", pack: 1, packLabel: "inhaler", price: 16_500, h: "H", qty: 40, reorder: 10, months: 10, rack: "B4" },
  { key: "calam", name: "Calamine lotion", generic: "Calamine", form: "OINTMENT", unit: "bottle", pack: 1, packLabel: "bottle", price: 9_000, qty: 45, reorder: 10, months: 20, rack: "A4" },
  // For the alerts: one nearly used up, one that expires in three weeks, one batch already past its date.
  { key: "cough", name: "Cough syrup (honey and tulsi)", generic: "Herbal cough syrup", form: "SYRUP", unit: "bottle", pack: 1, packLabel: "bottle", price: 8_500, qty: 14, reorder: 15, months: 15, rack: "A4" },
  { key: "vitd", name: "Vitamin D3", strength: "60000 IU", generic: "Cholecalciferol", form: "CAPSULE", unit: "capsule", pack: 4, price: 3_200, qty: 160, reorder: 20, months: 0, rack: "B4" },
  { key: "saline", name: "Saline nasal drops", generic: "Sodium chloride 0.65%", form: "DROPS", unit: "bottle", pack: 1, packLabel: "bottle", price: 4_800, qty: 30, reorder: 8, months: -1, rack: "A4" },
];

export type Item = [key: string, dose: string, frequency: string, days: number, qty: number];
export interface Picture { key: string; who: "adult" | "child" | "any"; doctor: Role; reason: string; complaints: string; diagnosis: string; advice: string; items: Item[]; tests?: string[]; follow?: number; vitals: { bp?: [number, number]; temp?: number; pulse?: number; spo2?: number } }
/** Everyday visits. The text is for show, not a guide to treatment. */
export const PICTURES: Picture[] = [
  { key: "fever", who: "adult", doctor: "DEV", reason: "Fever", complaints: "Fever and body ache for two days. No cough.", diagnosis: "Viral fever", advice: "Rest, plenty of fluids. Come back if the fever lasts beyond three days.", items: [["para", "1 tablet", "3 times a day", 3, 9]], tests: ["WBC", "MALARIA"], vitals: { temp: 38.4, pulse: 96, bp: [118, 76] } },
  { key: "cold", who: "adult", doctor: "DEV", reason: "Cough and cold", complaints: "Runny nose, sneezing and a dry cough for three days.", diagnosis: "Upper respiratory infection", advice: "Steam, warm fluids, rest.", items: [["cet", "1 tablet", "At night", 5, 5], ["para", "1 tablet", "If needed", 3, 6]], vitals: { temp: 37.1, pulse: 82, bp: [122, 78], spo2: 98 } },
  { key: "bp", who: "adult", doctor: "DEV", reason: "Blood pressure check", complaints: "Here for a check. Takes the tablets most days.", diagnosis: "Hypertension, under treatment", advice: "Less salt, a 30-minute walk each day, tablets at the same time every day.", items: [["amlo", "1 tablet", "In the morning", 30, 30], ["telmi", "1 tablet", "At night", 30, 30]], tests: ["CREAT", "CHOL"], follow: 30, vitals: { bp: [152, 94], pulse: 78 } },
  { key: "acid", who: "adult", doctor: "DEV", reason: "Acidity", complaints: "Burning in the upper stomach after meals for a week.", diagnosis: "Acid reflux", advice: "Small meals, no late dinner, less tea and spice.", items: [["panto", "1 tablet", "Before breakfast", 14, 14]], vitals: { bp: [124, 80], pulse: 76 } },
  { key: "tired", who: "adult", doctor: "DEV", reason: "Tiredness", complaints: "Tired for a month, short of breath on stairs.", diagnosis: "Iron deficiency suspected", advice: "Green vegetables, dal, jaggery. Tablets after food.", items: [["iron", "1 tablet", "After lunch", 30, 30]], tests: ["HB", "TSH"], follow: 21, vitals: { bp: [108, 70], pulse: 92 } },
  { key: "back", who: "adult", doctor: "SUREN", reason: "Back pain", complaints: "Low back pain after lifting a weight. No weakness.", diagnosis: "Muscle strain, lower back", advice: "Warm compress, light movement, no lifting for two weeks.", items: [["para", "1 tablet", "3 times a day", 5, 15]], vitals: { bp: [126, 82], pulse: 80 } },
  { key: "swelling", who: "adult", doctor: "SUREN", reason: "Swelling in the groin", complaints: "A swelling that comes on standing and goes on lying down.", diagnosis: "Inguinal hernia", advice: "Planned operation explained. Avoid heavy lifting.", items: [], tests: ["HB", "FBS", "CREAT"], follow: 10, vitals: { bp: [130, 84], pulse: 74 } },
  { key: "wound", who: "adult", doctor: "SUREN", reason: "Wound dressing", complaints: "Dressing change for a healing cut on the hand.", diagnosis: "Healing wound", advice: "Keep dry. Next dressing after two days.", items: [["para", "1 tablet", "If needed", 2, 4]], vitals: { bp: [120, 78], pulse: 78, temp: 36.8 } },
  { key: "childfever", who: "child", doctor: "DIYA", reason: "Fever", complaints: "Fever since last night, eating less, playing between spikes.", diagnosis: "Viral fever", advice: "Fluids often, sponge with plain water. Return at once if drowsy or not drinking.", items: [["parasyr", "As written on the slip", "If fever", 3, 1]], vitals: { temp: 38.7, pulse: 122 } },
  { key: "loose", who: "child", doctor: "DIYA", reason: "Loose motions", complaints: "Five loose motions since morning. Drinking well.", diagnosis: "Acute diarrhoea, no dehydration", advice: "ORS after every motion, normal food.", items: [["ors", "After each motion", "As needed", 3, 6], ["zinc", "Half tablet", "Once a day", 14, 10]], vitals: { temp: 37.2, pulse: 110 } },
  { key: "growth", who: "child", doctor: "DIYA", reason: "Growth check", complaints: "Routine check. No concerns.", diagnosis: "Healthy child", advice: "Mixed diet, outdoor play. Next check in six months.", items: [], vitals: { temp: 36.7, pulse: 98 } },
  { key: "wheeze", who: "child", doctor: "DIYA", reason: "Cough at night", complaints: "Night cough and wheeze after running.", diagnosis: "Wheeze, under observation", advice: "Keep away from dust and smoke. Inhaler technique shown.", items: [["salb", "2 puffs", "If wheezing", 30, 1]], follow: 14, vitals: { temp: 36.9, pulse: 104, spo2: 97 } },
];

/** Ordinary values, and the ones outside the range that a picture calls for. */
export const NORMAL: Record<string, [number, number, number]> = { HB: [12.4, 15.2, 1], WBC: [5200, 9800, 0], FBS: [78, 98, 0], PPBS: [100, 136, 0], HBA1C: [4.8, 5.5, 1], CHOL: [150, 196, 0], CREAT: [0.7, 1.2, 1], TSH: [0.9, 3.6, 1] };
export const OFF: Record<string, Record<string, [number, number, number]>> = { tired: { HB: [8.6, 10.8, 1] }, bp: { CHOL: [208, 246, 0] }, fever: { WBC: [3600, 5100, 0] } };
