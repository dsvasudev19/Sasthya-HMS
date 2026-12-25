import { SHORT_LIST } from '@hms/contracts'

/** What people call a diagnosis on the short list (packages/contracts/src/diagnosisCodes.ts says where that list comes from), only to find it. */
const ALSO: Record<string, string> = {
  'R53.83': 'weakness tiredness', 'B34.9': 'viral fever', 'Z00.00': 'check-up healthy', A09: 'loose motions diarrhoea diarrhea', 'A01.00': 'enteric',
  'J06.9': 'urti cold cough', 'J02.9': 'sore throat', 'J20.9': 'cough', 'J45.909': 'wheeze', 'J44.9': 'copd', 'J30.9': 'sneezing',
  I10: 'bp high blood pressure htn', 'I25.10': 'ihd cad', 'I20.9': 'chest pain', 'I50.9': 'ccf', 'E11.9': 'sugar dm t2dm',
  'E11.65': 'sugar dm uncontrolled hyperglycaemia', 'E10.9': 'sugar dm', 'E03.9': 'thyroid', 'E78.5': 'cholesterol hyperlipidaemia',
  'K29.70': 'acidity', 'K21.9': 'gerd acidity heartburn', K30: 'indigestion gas', 'K58.9': 'ibs', 'K76.0': 'nafld', R42: 'vertigo',
  'M54.50': 'backache lumbago', 'M54.2': 'neck pain', 'M79.10': 'body ache', 'N39.0': 'uti urine infection', 'N20.0': 'kidney stone', 'N20.1': 'stone',
  'N18.9': 'ckd', 'L30.9': 'eczema', 'L50.9': 'hives rash', 'B35.9': 'ringworm tinea fungal', 'L70.0': 'pimples', 'D50.9': 'anaemia',
  'H10.9': 'red eye', 'H66.90': 'ear infection',
}
const DIAGNOSES = SHORT_LIST.map((d) => ({ code: d.code, title: d.title, also: ALSO[d.code] }))
export const findDiagnoses = (q: string, take = 7) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length ? DIAGNOSES.filter((d) => { const t = `${d.code} ${d.code.replace('.', '')} ${d.title} ${d.also ?? ''}`.toLowerCase(); return words.every((w) => t.includes(w)) }).slice(0, take) : []
}
/** How a listed diagnosis is written into the note. */
export const diagnosisText = (d: { code: string; title: string }) => `${d.title} (${d.code})`

/** What is still to be filled in. A template asks; it never answers for the patient. */
export const BLANK = '__'
export interface NoteTemplate { name: string; complaints?: string; findings?: string; diagnosis?: string; advice?: string; followUpDays?: number }
/**
 * Offered until a doctor has made their own. They hold questions with blanks and ordinary advice: no symptom, finding, diagnosis or treatment is
 * stated, because at the moment a template is chosen nobody has recorded one.
 */
export const STARTER_TEMPLATES: NoteTemplate[] = [
  { name: 'Fever', complaints: 'Fever for __ days, highest __.\nChills: __. Cough or cold: __. Vomiting or loose motions: __. Rash: __.', findings: 'Throat: __. Chest: __. Abdomen: __.', advice: 'Drink plenty of fluids.\nRest.\nCome back at once if the fever lasts beyond __ days, or for breathlessness, bleeding, drowsiness or being unable to drink.' },
  { name: 'Cough and cold', complaints: 'Cough for __ days, sputum: __.\nRunny nose: __. Fever: __. Breathlessness: __.', findings: 'Throat: __. Chest: __.', advice: 'Warm fluids and rest.\nCome back if breathing becomes difficult or fever does not settle in __ days.' },
  { name: 'Stomach upset', complaints: 'Loose motions: __ times a day for __ days. Blood: __. Vomiting: __. Urine passed: __.', findings: 'Hydration: __. Abdomen: __.', advice: 'Drink ORS after each loose motion.\nWash hands before eating.\nCome back at once for blood in the stool, repeated vomiting or very little urine.' },
  { name: 'Blood pressure follow-up', complaints: 'Medicines taken regularly: __. Readings at home: __.\nHeadache, chest pain, breathlessness or swelling: __.', findings: 'Chest and heart: __. Feet: __.', advice: 'Take the medicines every day.\nLess salt in food.\nWalk daily as you are able.\nWrite down blood pressure readings at home.' },
  { name: 'Diabetes follow-up', complaints: 'Medicines taken regularly: __. Sugar readings at home: __. Low sugar episodes: __.\nNumbness, wounds on the feet or change in vision: __.', findings: 'Feet: __.', advice: 'Avoid sugar and sweet drinks.\nWalk daily as you are able.\nLook at your feet every day and keep them clean and dry.\nBring your sugar readings next time.' },
  { name: 'Pain', complaints: 'Pain in __ for __ days. After an injury: __. Worse with: __. Spreads to: __. Numbness or weakness: __.', findings: 'Swelling: __. Tenderness: __. Movement: __.', advice: 'Avoid what brings the pain on.\nCome back at once for weakness, numbness or trouble passing urine.' },
]
/** Headings by speciality, for a doctor to copy and make their own. Questions and blanks only: nothing here is found, diagnosed or advised. */
export const SPECIALITY_TEMPLATES: Record<string, NoteTemplate[]> = {
  'General medicine': [
    { name: 'Medicine, first visit', complaints: 'Main complaint: __, for __.\nHow it began and went on: __.\nEarlier illnesses and operations: __.\nMedicines taken now: __.\nFamily history: __. Tobacco or alcohol: __.\nSleep, appetite, bowels, urine: __.', findings: 'General look: __. Pallor, icterus, oedema: __.\nHeart: __. Chest: __. Abdomen: __. Nervous system: __.' },
    { name: 'Medicine, follow-up', complaints: 'Since the last visit: __.\nMedicines taken as written: __. Trouble with them: __.\nReadings or tests brought: __.', findings: 'Changes on examination: __.' },
  ],
  Paediatrics: [
    { name: 'Child, first visit', complaints: 'Brought by: __. Complaint: __, for __.\nFeeding and appetite: __. Activity: __. Urine passed: __.\nBirth: term __, weight __, problems __.\nVaccinations up to date: __. Milestones: __.', findings: 'General look and activity: __. Hydration: __. Breathing: __.\nThroat: __. Ears: __. Chest: __. Abdomen: __. Skin: __.' },
  ],
  'Obstetrics, antenatal': [
    { name: 'Antenatal, first visit', complaints: 'Last period: __. Expected date: __. Weeks today: __.\nPregnancies: __. Births: __. Miscarriages: __. Living children: __.\nEarlier deliveries (how, year, problems): __.\nIllnesses, operations, medicines: __.\nComplaints now: __.', findings: 'General look: __. Pallor: __. Oedema: __.\nAbdomen, height of the uterus: __. Presentation: __. Heartbeat of the baby: __.\nTests and scans seen: __.' },
    { name: 'Antenatal, follow-up', complaints: 'Weeks today: __. Baby moving: __.\nBleeding: __. Leaking: __. Pain: __. Headache or blurred sight: __. Swelling: __.', findings: 'Oedema: __. Height of the uterus: __. Presentation: __. Heartbeat of the baby: __.\nReports seen: __.' },
  ],
  Gynaecology: [
    { name: 'Gynaecology, first visit', complaints: 'Complaint: __, for __.\nLast period: __. Cycle: __ days, bleeding __ days, amount: __. Pain: __.\nDischarge: __. Pregnancies and births: __.\nContraception: __. Last cervical screening: __.', findings: 'Abdomen: __.\nExamined with consent, in the presence of: __.\nSpeculum: __. Bimanual: __.' },
  ],
  Orthopaedics: [
    { name: 'Joint or bone pain', complaints: 'Where: __, side: __, for __.\nAfter an injury: __ (how and when).\nWorse with: __. Better with: __. Stiff in the morning: __.\nNumbness or weakness: __. Earlier treatment: __.', findings: 'Look: __. Tender at: __. Movement: __. Stability: __.\nPulse, feeling and power beyond it: __. X-ray seen: __.' },
  ],
  ENT: [
    { name: 'Ear, nose and throat', complaints: 'Complaint: __, side: __, for __.\nEar: pain __, discharge __, hearing __, ringing __, giddiness __.\nNose: blocked __, running __, bleeding __, smell __.\nThroat: pain __, swallowing __, voice __.', findings: 'Right ear: __. Left ear: __.\nNose: __. Throat: __. Neck: __.' },
  ],
  Ophthalmology: [
    { name: 'Eye examination', complaints: 'Complaint: __, eye: __, for __.\nSight: __. Pain: __. Redness: __. Watering or discharge: __. Injury: __.\nGlasses or lenses: __. Diabetes or blood pressure: __.', findings: 'Vision right: __, with glasses: __. Vision left: __, with glasses: __.\nLids and conjunctiva: __. Cornea: __. Pupils: __. Lens: __.\nPressure right: __, left: __. Fundus right: __, left: __.' },
  ],
  Dermatology: [
    { name: 'Skin complaint', complaints: 'Where: __, for __. How it began and spread: __.\nItching: __. Pain: __. Comes and goes: __.\nNew medicine, food, soap or work: __. Others at home: __.\nUsed so far: __.', findings: 'Site: __. Kind of lesion: __. Number and size: __. Edge and colour: __. Pattern: __.\nHair, nails and mouth: __.' },
  ],
  Dental: [
    { name: 'Dental visit', complaints: 'Complaint: __, tooth or area: __, for __.\nPain with hot, cold or biting: __. Swelling: __. Bleeding gums: __.\nEarlier dental work: __. Blood thinners or heart trouble: __.', findings: 'Teeth (number and what is seen): __.\nGums: __. Tongue, cheeks and floor of the mouth: __. X-ray seen: __.\nDone today: __. Planned next: __.' },
  ],
  Physiotherapy: [
    { name: 'Physiotherapy, first session', complaints: 'Sent by: __, for: __.\nWhat is hard to do: __. Since: __.\nPain at rest __ of 10, moving __ of 10.\nWhat the patient wants to be able to do: __.', findings: 'Posture and walking: __.\nMovement: __. Strength: __. Balance: __.\nDone today: __. Exercises for home: __. Sessions planned: __.' },
    { name: 'Physiotherapy, next session', complaints: 'Session no.: __. Since the last one: __.\nExercises done at home: __. Pain now __ of 10.', findings: 'Movement: __. Strength: __.\nDone today: __. How it was borne: __.' },
  ],
}
export const SPECIALITIES = Object.keys(SPECIALITY_TEMPLATES)
/** Joins template text under what is already written. Nothing typed is replaced. */
export const under = (had: string, more?: string) => (!more ? had : had.trim() ? `${had.replace(/\s+$/, '')}\n${more}` : more)

export const DOSES = ['1 tab', '½ tab', '2 tab', '1 cap', '5 ml', '10 ml', '2.5 ml', '1 sachet', '1 puff', '2 puffs', '1 drop', '2 drops', 'Apply thinly'].map((value) => ({ value }))
export const INSTRUCTIONS = ['After food', 'Before food', 'With food', 'At bedtime', 'On an empty stomach', 'With plenty of water', 'For fever', 'For pain', 'Apply on the affected area'].map((value) => ({ value }))
