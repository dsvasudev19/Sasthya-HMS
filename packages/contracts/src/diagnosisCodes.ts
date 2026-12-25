/** One entry of a classification, always with where it comes from. */
export interface CodeRef { system: string; version: string; code: string; title: string }

export const CODE_SYSTEMS = { ICD10CM: "ICD-10-CM", ICD10: "ICD-10 (WHO)", ICD11: "ICD-11 (WHO)", SNOMED: "SNOMED CT", LOCAL: "Hospital's own list" } as const;
export type CodeSystem = keyof typeof CODE_SYSTEMS;

/**
 * The common diagnoses the product offers before a hospital loads a full classification. ICD-10-CM is the United States' clinical modification, kept by CDC/NCHS
 * and published by CMS. Each code and title was read from the US National Library of Medicine's ICD-10-CM service (https://clinicaltables.nlm.nih.gov/apidoc/icd10cm/v3/doc.html)
 * on 24 Dec 2026. WHO's own ICD-10 is not here: WHO licenses it, and the hospital has to bring its own licensed file.
 */
export const SHORT_LIST_VERSION = "2027 (short list)";
export const SHORT_LIST: { code: string; title: string; group: string }[] = [
  { code: "R50.9", title: "Fever, unspecified", group: "General" },
  { code: "R53.83", title: "Other fatigue", group: "General" },
  { code: "B34.9", title: "Viral infection, unspecified", group: "General" },
  { code: "Z00.00", title: "Encounter for general adult medical examination without abnormal findings", group: "General" },
  { code: "A09", title: "Infectious gastroenteritis and colitis, unspecified", group: "Infectious" },
  { code: "A90", title: "Dengue fever [classical dengue]", group: "Infectious" },
  { code: "A01.00", title: "Typhoid fever, unspecified", group: "Infectious" },
  { code: "J06.9", title: "Acute upper respiratory infection, unspecified", group: "Respiratory" },
  { code: "J00", title: "Acute nasopharyngitis [common cold]", group: "Respiratory" },
  { code: "J02.9", title: "Acute pharyngitis, unspecified", group: "Respiratory" },
  { code: "J20.9", title: "Acute bronchitis, unspecified", group: "Respiratory" },
  { code: "J45.909", title: "Unspecified asthma, uncomplicated", group: "Respiratory" },
  { code: "J44.9", title: "Chronic obstructive pulmonary disease, unspecified", group: "Respiratory" },
  { code: "J18.9", title: "Pneumonia, unspecified organism", group: "Respiratory" },
  { code: "J30.9", title: "Allergic rhinitis, unspecified", group: "Respiratory" },
  { code: "I10", title: "Essential (primary) hypertension", group: "Heart and circulation" },
  { code: "I25.10", title: "Atherosclerotic heart disease of native coronary artery without angina pectoris", group: "Heart and circulation" },
  { code: "I20.9", title: "Angina pectoris, unspecified", group: "Heart and circulation" },
  { code: "I50.9", title: "Heart failure, unspecified", group: "Heart and circulation" },
  { code: "E11.9", title: "Type 2 diabetes mellitus without complications", group: "Endocrine" },
  { code: "E11.65", title: "Type 2 diabetes mellitus with hyperglycemia", group: "Endocrine" },
  { code: "E10.9", title: "Type 1 diabetes mellitus without complications", group: "Endocrine" },
  { code: "E03.9", title: "Hypothyroidism, unspecified", group: "Endocrine" },
  { code: "E78.5", title: "Hyperlipidemia, unspecified", group: "Endocrine" },
  { code: "E66.9", title: "Obesity, unspecified", group: "Endocrine" },
  { code: "K29.70", title: "Gastritis, unspecified, without bleeding", group: "Digestive" },
  { code: "K21.9", title: "Gastro-esophageal reflux disease without esophagitis", group: "Digestive" },
  { code: "K30", title: "Functional dyspepsia", group: "Digestive" },
  { code: "K58.9", title: "Irritable bowel syndrome, unspecified", group: "Digestive" },
  { code: "K59.00", title: "Constipation, unspecified", group: "Digestive" },
  { code: "K76.0", title: "Fatty (change of) liver, not elsewhere classified", group: "Digestive" },
  { code: "R51.9", title: "Headache, unspecified", group: "Nerves and head" },
  { code: "G43.909", title: "Migraine, unspecified, not intractable, without status migrainosus", group: "Nerves and head" },
  { code: "G44.209", title: "Tension-type headache, unspecified, not intractable", group: "Nerves and head" },
  { code: "R42", title: "Dizziness and giddiness", group: "Nerves and head" },
  { code: "M54.50", title: "Low back pain, unspecified", group: "Bones and muscles" },
  { code: "M54.2", title: "Cervicalgia", group: "Bones and muscles" },
  { code: "M79.10", title: "Myalgia, unspecified site", group: "Bones and muscles" },
  { code: "N39.0", title: "Urinary tract infection, site not specified", group: "Kidney and urinary" },
  { code: "N20.0", title: "Calculus of kidney", group: "Kidney and urinary" },
  { code: "N20.1", title: "Calculus of ureter", group: "Kidney and urinary" },
  { code: "N18.9", title: "Chronic kidney disease, unspecified", group: "Kidney and urinary" },
  { code: "L30.9", title: "Dermatitis, unspecified", group: "Skin" },
  { code: "L50.9", title: "Urticaria, unspecified", group: "Skin" },
  { code: "B35.9", title: "Dermatophytosis, unspecified", group: "Skin" },
  { code: "L70.0", title: "Acne vulgaris", group: "Skin" },
  { code: "D50.9", title: "Iron deficiency anemia, unspecified", group: "Blood" },
  { code: "H10.9", title: "Unspecified conjunctivitis", group: "Eye" },
  { code: "H66.90", title: "Otitis media, unspecified, unspecified ear", group: "Ear" },
];
