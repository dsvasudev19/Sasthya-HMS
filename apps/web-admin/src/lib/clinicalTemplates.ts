import { SHORT_LIST, SHORT_LIST_VERSION } from '@hms/contracts'

/** A code goes in with its official title from the short list. A hospital that has loaded a full list of another year picks the code itself. */
const coded = (code: string) => ({ system: 'ICD10CM', version: SHORT_LIST_VERSION, code, text: SHORT_LIST.find((c) => c.code === code)!.title })

export interface ClinicalTemplate {
  name: string;
  complaints: string;
  diagnosis: string;
  code: ReturnType<typeof coded>;
  advice: string;
}

export const CLINICAL_TEMPLATES: ClinicalTemplate[] = [
  {
    name: 'Acute Febrile Illness',
    complaints: 'High grade fever with chills and rigors x 3 days. Generalized bodyache, headache, and loss of appetite.',
    diagnosis: 'Acute febrile illness (evaluating viral/bacterial etiology)',
    code: coded('R50.9'),
    advice: '1. Adequate oral fluid intake (water, ORS, soups).\n2. Light, non-spicy diet.\n3. Cold sponging if temperature > 101°F.\n4. Complete bed rest.\n5. Review SOS or in 48 hours with CBC & Dengue/Malaria screen if fever persists.',
  },
  {
    name: 'Common Cold / URTI',
    complaints: 'Nasal congestion, rhinorrhea, throat irritation, frequent sneezing, dry cough x 2 days.',
    diagnosis: 'Acute upper respiratory tract infection (URTI)',
    code: coded('J06.9'),
    advice: '1. Steam inhalation 2-3 times daily.\n2. Warm saline gargles.\n3. Hydration with warm liquids.\n4. Avoid chilled items and dust exposure.\n5. Review in 5 days if symptoms do not resolve.',
  },
  {
    name: 'Acute Dyspepsia / Acidity',
    complaints: 'Epigastric burning, retrosternal heartburn, acid reflux, postprandial bloating and mild nausea x 4 days.',
    diagnosis: 'Gastro-esophageal reflux disease / Dyspepsia',
    code: coded('K21.9'),
    advice: '1. Take frequent small meals, avoid heavy oily or spicy food.\n2. Do not lie down immediately after meals (wait 2 hours).\n3. Elevate head end of bed.\n4. Avoid tea, coffee, carbonated drinks, and smoking.\n5. Review in 2 weeks.',
  },
  {
    name: 'Hypertension Follow-Up',
    complaints: 'Regular follow-up visit for known hypertension. Asymptomatic today; denies headache, chest pain, palpitations, or visual changes.',
    diagnosis: 'Essential (primary) hypertension on medical management',
    code: coded('I10'),
    advice: '1. Continue prescribed anti-hypertensive medication without missing doses.\n2. Low salt diet (< 5g/day), reduce dietary saturated fat.\n3. Daily 30-40 min moderate aerobic exercise (brisk walk).\n4. Maintain home BP log (weekly twice).\n5. Review in 1 month with Serum Creatinine and Lipid Profile.',
  },
  {
    name: 'Type 2 Diabetes Review',
    complaints: 'Follow-up for glycemic monitoring in Type 2 Diabetes Mellitus. No polyuria, polydipsia, foot ulcers, or tingling/numbness.',
    diagnosis: 'Type 2 diabetes mellitus under regular surveillance',
    code: coded('E11.9'),
    advice: '1. Strict diabetic diet (avoid refined sugars, sweets, fruit juices; emphasize fiber).\n2. Regular foot inspection and comfortable footwear.\n3. 30 minutes daily physical activity.\n4. Self-monitor blood glucose (FBS / PPBS alternate days).\n5. Check HbA1c, urine microalbumin every 3-6 months.',
  },
  {
    name: 'Acute Gastroenteritis',
    complaints: 'Multiple episodes of watery loose stools, abdominal cramping, and nausea x 1 day. Mild dehydration.',
    diagnosis: 'Acute infectious gastroenteritis',
    code: coded('A09'),
    advice: '1. Drink ORS (Oral Rehydration Solution) 1 glass after every loose stool.\n2. Coconut water, buttermilk, light rice gruel (khichdi/curd rice).\n3. Strict hand hygiene before eating.\n4. Avoid milk products and spicy foods.\n5. Report immediately if blood in stool, persistent vomiting, or extreme lethargy.',
  },
  {
    name: 'Low Back Pain',
    complaints: 'Dull aching lower back pain aggravated by prolonged sitting and forward bending x 1 week. No radiating pain to lower limbs.',
    diagnosis: 'Mechanical low back strain',
    code: coded('M54.50'),
    advice: '1. Avoid heavy lifting and forward stooping.\n2. Hot fomentation to lower back for 15 mins twice daily.\n3. Ergonomic chair support; take walking breaks every 45 mins.\n4. Back-strengthening (core) physiotherapy once acute pain subsides.\n5. Review in 10 days.',
  },
];

export const QUICK_DOSES = ['1 tab', '1 cap', '5 ml', '10 ml', '1 puff', '1 sachet', 'Apply thin layer'];
export const QUICK_INSTRUCTIONS = ['After food', 'Before food', 'At bedtime', 'With warm water', 'Empty stomach (morning)', 'SOS (when needed)'];
