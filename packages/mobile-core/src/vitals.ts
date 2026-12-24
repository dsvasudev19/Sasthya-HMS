/** One reading: what it is called, its unit, and what the server accepts. The limits only catch typing mistakes; they say nothing about what is healthy. */
export interface VitalField { key: string; label: string; unit: string; min: number; max: number; whole?: boolean }

/** An outpatient visit (contracts: vitalsSchema). */
export const VISIT_VITALS: VitalField[] = [
  { key: 'bpSystolic', label: 'BP upper', unit: 'mmHg', min: 40, max: 300, whole: true }, { key: 'bpDiastolic', label: 'BP lower', unit: 'mmHg', min: 20, max: 200, whole: true },
  { key: 'pulse', label: 'Pulse', unit: '/min', min: 20, max: 250, whole: true }, { key: 'spo2', label: 'SpO₂', unit: '%', min: 30, max: 100, whole: true },
  { key: 'tempC', label: 'Temperature', unit: '°C', min: 30, max: 45 }, { key: 'weightKg', label: 'Weight', unit: 'kg', min: 0.3, max: 400 }, { key: 'heightCm', label: 'Height', unit: 'cm', min: 20, max: 260 },
]
/** A bedside round (routes/ipd.ts). */
export const WARD_VITALS: VitalField[] = [
  { key: 'systolic', label: 'BP upper', unit: 'mmHg', min: 40, max: 300, whole: true }, { key: 'diastolic', label: 'BP lower', unit: 'mmHg', min: 20, max: 200, whole: true },
  { key: 'pulse', label: 'Pulse', unit: '/min', min: 20, max: 250, whole: true }, { key: 'spo2', label: 'SpO₂', unit: '%', min: 50, max: 100, whole: true },
  { key: 'temperatureC', label: 'Temperature', unit: '°C', min: 30, max: 45 }, { key: 'respRate', label: 'Breathing', unit: '/min', min: 4, max: 80, whole: true }, { key: 'painScore', label: 'Pain, 0 to 10', unit: '', min: 0, max: 10, whole: true },
]
/** Emergency triage (routes/er.ts): zero is a possible reading there. */
export const TRIAGE_VITALS: VitalField[] = [
  { key: 'systolic', label: 'BP upper', unit: 'mmHg', min: 0, max: 320, whole: true }, { key: 'diastolic', label: 'BP lower', unit: 'mmHg', min: 0, max: 220, whole: true },
  { key: 'pulse', label: 'Pulse', unit: '/min', min: 0, max: 300, whole: true }, { key: 'spo2', label: 'SpO₂', unit: '%', min: 0, max: 100, whole: true },
  { key: 'temperatureC', label: 'Temperature', unit: '°C', min: 30, max: 45 }, { key: 'respRate', label: 'Breathing', unit: '/min', min: 0, max: 90, whole: true }, { key: 'gcs', label: 'GCS', unit: '', min: 3, max: 15, whole: true },
]

/** Accepts a comma as the decimal point, as many keyboards offer. */
export const readNumber = (s: string): number | null => { const t = s.trim().replace(',', '.'); return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null }
/** A thermometer in Fahrenheit is common on Indian wards. The app never converts silently: it offers the converted number. */
export const fromFahrenheit = (n: number): number | null => (n >= 86 && n <= 113 ? Math.round(((n - 32) * 5) / 9 * 10) / 10 : null)

export interface ReadVitals { values: Record<string, number>; errors: Record<string, string>; /** Typed in Fahrenheit, it seems: the same in Celsius. */ celsius: { key: string; value: number } | null }
export function readVitals(fields: VitalField[], typed: Record<string, string>): ReadVitals {
  const values: Record<string, number> = {}, errors: Record<string, string> = {}
  let celsius: ReadVitals['celsius'] = null
  for (const f of fields) {
    const s = typed[f.key]?.trim()
    if (!s) continue
    const n = readNumber(s)
    if (n === null) { errors[f.key] = 'Enter a number'; continue }
    if (/^temp/.test(f.key) && n > f.max) { const c = fromFahrenheit(n); if (c !== null) celsius = { key: f.key, value: c }; errors[f.key] = c !== null ? `That looks like °F. ${n} °F is ${c} °C.` : `Must be between ${f.min} and ${f.max}`; continue }
    if (n < f.min || n > f.max) { errors[f.key] = `Must be between ${f.min} and ${f.max}`; continue }
    if (f.whole && !Number.isInteger(n)) { errors[f.key] = 'Use a whole number'; continue }
    values[f.key] = n
  }
  const [hi, lo] = 'bpSystolic' in typed || 'bpDiastolic' in typed ? ['bpSystolic', 'bpDiastolic'] : ['systolic', 'diastolic']
  // 0 over 0 is what is written for a patient without a recordable pressure, and an upper number alone is a pressure taken by touch.
  if (values[hi!] !== undefined && values[lo!] !== undefined && values[hi!]! <= values[lo!]! && values[hi!] !== 0) errors[hi!] = 'The upper number must be higher than the lower one'
  // A visit has one set of readings that is added to: half a new pressure would stand beside half an old one and read as a pressure nobody measured.
  if (fields === VISIT_VITALS) for (const [a, b] of [['bpSystolic', 'bpDiastolic'], ['bpDiastolic', 'bpSystolic']] as const) if (values[a] !== undefined && !typed[b]?.trim()) errors[b] = 'Enter both numbers'
  return { values, errors, celsius }
}
