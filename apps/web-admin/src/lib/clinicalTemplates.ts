/**
 * Common diagnoses offered while a diagnosis is typed. ICD-10-CM, the United States' clinical modification of ICD-10, kept by CDC/NCHS: each code and
 * title is as given by the US National Library of Medicine's service (https://clinicaltables.nlm.nih.gov/apidoc/icd10cm/v3/doc.html), read 24 Dec 2026.
 * WHO's own ICD-10 is licensed by WHO and is not here. A diagnosis can always be typed in the doctor's own words, without a code.
 */
export const DIAGNOSES: { code: string; title: string; /** What people call it, only to find it. */ also?: string }[] = [
  { code: 'R50.9', title: 'Fever, unspecified' }, { code: 'R53.83', title: 'Other fatigue', also: 'weakness tiredness' }, { code: 'B34.9', title: 'Viral infection, unspecified', also: 'viral fever' },
  { code: 'Z00.00', title: 'Encounter for general adult medical examination without abnormal findings', also: 'check-up healthy' }, { code: 'A09', title: 'Infectious gastroenteritis and colitis, unspecified', also: 'loose motions diarrhoea diarrhea' },
  { code: 'A90', title: 'Dengue fever [classical dengue]' }, { code: 'A01.00', title: 'Typhoid fever, unspecified', also: 'enteric' }, { code: 'J06.9', title: 'Acute upper respiratory infection, unspecified', also: 'urti cold cough' },
  { code: 'J00', title: 'Acute nasopharyngitis [common cold]' }, { code: 'J02.9', title: 'Acute pharyngitis, unspecified', also: 'sore throat' }, { code: 'J20.9', title: 'Acute bronchitis, unspecified', also: 'cough' },
  { code: 'J45.909', title: 'Unspecified asthma, uncomplicated', also: 'wheeze' }, { code: 'J44.9', title: 'Chronic obstructive pulmonary disease, unspecified', also: 'copd' }, { code: 'J18.9', title: 'Pneumonia, unspecified organism' },
  { code: 'J30.9', title: 'Allergic rhinitis, unspecified', also: 'sneezing' }, { code: 'I10', title: 'Essential (primary) hypertension', also: 'bp high blood pressure htn' },
  { code: 'I25.10', title: 'Atherosclerotic heart disease of native coronary artery without angina pectoris', also: 'ihd cad' }, { code: 'I20.9', title: 'Angina pectoris, unspecified', also: 'chest pain' }, { code: 'I50.9', title: 'Heart failure, unspecified', also: 'ccf' },
  { code: 'E11.9', title: 'Type 2 diabetes mellitus without complications', also: 'sugar dm t2dm' }, { code: 'E11.65', title: 'Type 2 diabetes mellitus with hyperglycemia', also: 'sugar dm uncontrolled hyperglycaemia' }, { code: 'E10.9', title: 'Type 1 diabetes mellitus without complications', also: 'sugar dm' },
  { code: 'E03.9', title: 'Hypothyroidism, unspecified', also: 'thyroid' }, { code: 'E78.5', title: 'Hyperlipidemia, unspecified', also: 'cholesterol hyperlipidaemia' }, { code: 'E66.9', title: 'Obesity, unspecified' },
  { code: 'K29.70', title: 'Gastritis, unspecified, without bleeding', also: 'acidity' }, { code: 'K21.9', title: 'Gastro-esophageal reflux disease without esophagitis', also: 'gerd acidity heartburn' }, { code: 'K30', title: 'Functional dyspepsia', also: 'indigestion gas' },
  { code: 'K58.9', title: 'Irritable bowel syndrome, unspecified', also: 'ibs' }, { code: 'K59.00', title: 'Constipation, unspecified' }, { code: 'K76.0', title: 'Fatty (change of) liver, not elsewhere classified', also: 'nafld' },
  { code: 'R51.9', title: 'Headache, unspecified' }, { code: 'G43.909', title: 'Migraine, unspecified, not intractable, without status migrainosus' }, { code: 'G44.209', title: 'Tension-type headache, unspecified, not intractable' }, { code: 'R42', title: 'Dizziness and giddiness', also: 'vertigo' },
  { code: 'M54.50', title: 'Low back pain, unspecified', also: 'backache lumbago' }, { code: 'M54.2', title: 'Cervicalgia', also: 'neck pain' }, { code: 'M79.10', title: 'Myalgia, unspecified site', also: 'body ache' },
  { code: 'N39.0', title: 'Urinary tract infection, site not specified', also: 'uti urine infection' }, { code: 'N20.0', title: 'Calculus of kidney', also: 'kidney stone' }, { code: 'N20.1', title: 'Calculus of ureter', also: 'stone' }, { code: 'N18.9', title: 'Chronic kidney disease, unspecified', also: 'ckd' },
  { code: 'L30.9', title: 'Dermatitis, unspecified', also: 'eczema' }, { code: 'L50.9', title: 'Urticaria, unspecified', also: 'hives rash' }, { code: 'B35.9', title: 'Dermatophytosis, unspecified', also: 'ringworm tinea fungal' }, { code: 'L70.0', title: 'Acne vulgaris', also: 'pimples' },
  { code: 'D50.9', title: 'Iron deficiency anemia, unspecified', also: 'anaemia' }, { code: 'H10.9', title: 'Unspecified conjunctivitis', also: 'red eye' }, { code: 'H66.90', title: 'Otitis media, unspecified, unspecified ear', also: 'ear infection' },
]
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
/** Joins template text under what is already written. Nothing typed is replaced. */
export const under = (had: string, more?: string) => (!more ? had : had.trim() ? `${had.replace(/\s+$/, '')}\n${more}` : more)

export const DOSES = ['1 tab', '½ tab', '2 tab', '1 cap', '5 ml', '10 ml', '2.5 ml', '1 sachet', '1 puff', '2 puffs', '1 drop', '2 drops', 'Apply thinly'].map((value) => ({ value }))
export const INSTRUCTIONS = ['After food', 'Before food', 'With food', 'At bedtime', 'On an empty stomach', 'With plenty of water', 'For fever', 'For pain', 'Apply on the affected area'].map((value) => ({ value }))
