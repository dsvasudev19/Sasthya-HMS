import { createHash } from "node:crypto";

/**
 * What a person agrees to before their Aadhaar number is used to create an ABHA. The National Health Authority requires these words exactly as written, so they are
 * kept here untouched and shown as they are. Source: developer documentation for ABDM milestone 1 (V3), github.com/nha-in/docs, commit a421dbd (14 Dec 2026),
 * site/docs/hiecm/v3/milestones/m1.mdx, "Terms and Conditions". The code and version go out with the request, and the fingerprint is kept with the session, so it
 * can be shown later which words were on the screen.
 */
export const AADHAAR_CONSENT = {
  code: "abha-enrollment", version: "1.4", title: "Terms and Conditions",
  text: "I, hereby declare that I am voluntarily sharing my Aadhaar number and demographic information issued by UIDAI, with National Health Authority (NHA) for the sole purpose of creation of ABHA number. I understand that my ABHA number can be used and shared for purposes as may be notified by ABDM from time to time including provision of healthcare services. Further, I am aware that my personal identifiable information (Name, Address, Age, Date of Birth, Gender and Photograph) may be made available to the entities working in the National Digital Health Ecosystem (NDHE) which inter alia includes stakeholders and entities such as healthcare professionals (e.g. doctors), facilities (e.g. hospitals, laboratories) and data fiduciaries (e.g. health programmes), which are registered with or linked to the Ayushman Bharat Digital Mission (ABDM), and various processes there under. I authorize NHA to use my Aadhaar number for performing Aadhaar based authentication with UIDAI as per the provisions of the Aadhaar (Targeted Delivery of Financial and other Subsidies, Benefits and Services) Act, 2016 for the aforesaid purpose. I understand that UIDAI will share my e-KYC details, or response of “Yes” with NHA upon successful authentication. I have been duly informed about the option of using other IDs apart from Aadhaar; however, I consciously choose to use Aadhaar number for the purpose of availing benefits across the NDHE. I am aware that my personal identifiable information excluding Aadhaar number / VID number can be used and shared for purposes as mentioned above. I reserve the right to revoke the given consent at any point of time as per provisions of Aadhaar Act and Regulations.",
} as const;
export const AADHAAR_CONSENT_SHA256 = createHash("sha256").update(AADHAAR_CONSENT.text).digest("hex");
