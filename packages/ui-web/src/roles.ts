/** The built-in roles as they are called on every screen. A role a hospital made itself reads as the words of its key. */
export const ROLE_NAME: Record<string, string> = {
  OWNER: 'Organization admin', ADMIN: 'Admin', DOCTOR: 'Doctor', NURSE: 'Nurse', RECEPTIONIST: 'Reception', INSURANCE_DESK: 'Insurance desk', PHARMACIST: 'Pharmacist', CASHIER: 'Pharmacy cashier', PATHOLOGIST: 'Pathologist', LAB_TECH: 'Lab technician',
  RADIOLOGIST: 'Radiologist', RADIOGRAPHER: 'Radiographer', MRD: 'Medical records', ACCOUNTANT: 'Accountant', DIETITIAN: 'Dietitian', KITCHEN: 'Kitchen', BIOMEDICAL: 'Biomedical engineer', CSSD: 'Sterile supply',
}
export const roleName = (key: string) => ROLE_NAME[key] ?? (key.charAt(0) + key.slice(1).toLowerCase()).replace(/_/g, ' ')
