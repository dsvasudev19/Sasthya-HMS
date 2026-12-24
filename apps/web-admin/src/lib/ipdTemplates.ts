/** Headings for a ward round. Findings are the doctor's own: no ready-made normal examination is offered, because it would be saved for patients nobody examined. */
export const DOCTOR_ROUND_HEADS = 'How the patient feels:\nOn examination:\nResults seen:\nAssessment:\nPlan:\n'

/** Orders that are not medicines. Medicines are ordered on the medicine chart, where allergies are checked. */
export const WARD_ORDER_PRESETS = ['Fluid chart, intake and output', 'Blood sugar before meals and at bedtime', 'Nil by mouth from midnight', 'Low-salt diet', 'Bed rest', 'Help to walk twice a day', 'Turn every 2 hours', 'Daily weight', 'Change the dressing daily', 'Physiotherapy']

/** Things done in emergency that are not medicines. Medicines are recorded with “Give a medicine”, which checks allergies. */
export const ER_ACTION_PRESETS = ['IV line placed', 'Oxygen started', '12-lead ECG done', 'Blood sent to the laboratory', 'Wound washed and dressed', 'Splint applied', 'Urinary catheter placed', 'Cardiac monitor on', 'Relatives informed', 'Specialist called']
