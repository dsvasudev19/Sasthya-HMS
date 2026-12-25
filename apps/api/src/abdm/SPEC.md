# ABDM: what this code is written from

Everything here follows a published document. Where no public document settles a point, it is listed under "Not confirmed", kept in one place in the code, and the safe
choice is the default. Written on 24 December 2026.

## Sources

| Key | Document | Version | Used for |
|---|---|---|---|
| DOCS | National Health Authority developer documentation and API specifications, `github.com/nha-in/docs` (source of docs.abdm.gov.in) | commit `a421dbd`, 14 Dec 2026; specifications `catalogue/hiecm/openapi/v3/hiecm-{gateway,m1,m2,m3,scan-and-register}.yaml` | Every V3 address, header, field and error code; the Aadhaar consent text; ABHA address rules; steps to go live |
| WRAP | ABDM Wrapper, the reference implementation of the NHA-ABDM organisation, `github.com/NHA-ABDM/ABDM-wrapper` | commit `bcc6951`, 21 Feb 2025 | Cross-check of the V3 addresses (`application-v3.properties`, `GatewayURL.java`), one record a page, a key for each page, answers to a failed search |
| V05 | Gateway specification 0.5, `mock-gateway/src/main/resources/abdm-gateway.yaml` in WRAP | 0.5 | How long a code and a transfer may take; that a consent signature is base64 |
| FID | Fidelius CLI, `github.com/mgrmtech/fidelius-cli`, the encryption tool ABDM's own documents point to | README | Published encryption vectors (`tests/stand-in/crypto-vectors.json`) |
| IG | "FHIR Implementation Guide for ABDM", National Resource Centre for EHR Standards, package `ndhm.in` | 6.5.0, 8 May 2025, FHIR 4.0.1, CC0; from registry.npmjs.org; confirmed as the current release at nrces.in/ndhm/fhir/r4 on 24 Dec 2026 | Profiles, document types, section codes |
| R4 | HL7 FHIR R4, hl7.org/fhir/R4 | 4.0.1 | Data types, code lists, document rules |
| GUIDE | "Guidelines for Health Information Providers, Health Repository Providers, Health Information Users and PHR Apps", abdm.gov.in | 24 Oct 2022 | Registration in the facility registry, sandbox before production, certification |

sandbox.abdm.gov.in, docs.abdm.gov.in and nrces.in could not be opened from where this was written, apart from the pages named above. DOCS links its organisation to
nha.gov.in, but GitHub shows no verified domain for it; that is why each address was compared with WRAP.

## Addresses and headers (`config.ts`, `client.ts`)

Gateway: sandbox `https://dev.abdm.gov.in`, production `https://apis.abdm.gov.in`. ABHA service: sandbox `https://abhasbx.abdm.gov.in/abha/api`. [DOCS hiecm-gateway, hiecm-m1; WRAP]

Every call: `REQUEST-ID` (a new UUID), `TIMESTAMP` (ISO 8601, milliseconds, UTC), `Authorization: Bearer`. Gateway calls also `X-CM-ID` (`sbx` or `abdm`). `X-HIP-ID`, `X-HIU-ID`,
`X-LINK-TOKEN`, `X-token`, `T-token` and `TRANSACTION_ID` where the table says so.

| Step | Call | Answer | Source |
|---|---|---|---|
| Access token | `POST /api/hiecm/gateway/v3/sessions` {clientId, clientSecret, grantType} | accessToken, expiresIn 1200 | DOCS gateway |
| Facilities of the account | `GET /api/hiecm/gateway/v3/bridge-services` | bridge.url, services[{id, types}] | DOCS gateway |
| Callback address | `PATCH /api/hiecm/gateway/v3/bridge/url` {url} | 202 | DOCS gateway |
| Link token | `POST /api/hiecm/v3/token/generate-token` | callback `/api/v3/hip/token/on-generate-token` | DOCS m2; WRAP |
| Link visits | `POST /api/hiecm/hip/v3/link/carecontext` | callback `/api/v3/link/on_carecontext` | DOCS m2; WRAP |
| A linked record changed | `POST /api/hiecm/hip/v3/link/context/notify` | callback `/api/v3/links/context/on-notify` | DOCS m2 |
| Patient searches | callback `/api/v3/hip/patient/care-context/discover` | `POST …/user-initiated-linking/v3/patient/care-context/on-discover` within 10 s | DOCS m2; WRAP |
| Patient links | callbacks `/api/v3/hip/link/care-context/{init,confirm}` | `…/v3/link/care-context/{on-init,on-confirm}` | DOCS m2; WRAP |
| Consent for our records | callback `/api/v3/consent/request/hip/notify` | `POST /api/hiecm/consent/v3/request/hip/on-notify` | DOCS m2; WRAP |
| Request for our records | callback `/api/v3/hip/health-information/request` | `…/data-flow/v3/health-information/hip/on-request`, records to `dataPushUrl`, then `…/health-information/notify` | DOCS m2; WRAP |
| Scan and share | callback `/api/v3/hip/patient/share` | `POST /api/hiecm/patient-share/v3/on-share` within 30 s | DOCS scan-and-register |
| Ask for records | `POST /api/hiecm/consent/v3/request/init`, `…/request/status`, `…/fetch`, `…/request/hiu/on-notify` | callbacks `/api/v3/hiu/consent/request/{on-init,on-status,notify}`, `/api/v3/hiu/consent/on-fetch` | DOCS m3; WRAP |
| Receive records | `POST /api/hiecm/data-flow/v3/health-information/request` | callback `/api/v3/hiu/health-information/on-request`; pages to our own address | DOCS m3; WRAP |
| ABHA | `/v3/enrollment/*`, `/v3/profile/*`, `/v3/phr/web/login/*` as listed in `ABHA_PATH` | in the same call | DOCS m1 |

The gateway answers most calls with 202 and sends the real answer on another connection, naming our request id in `response.requestId`. The question is stored before it is sent.

**Errors.** Three shapes are published: `{error:{code,message}}`, `{code,message,description}` and plain text. ABDM's own words are shown, because one code has several published
meanings. Codes the flow depends on: `ABDM-1010` not found, `1026`/`1038` link token no longer good, `1022`/`1027`/`1092` asked too often (the hospital waits a day), `1035` wrong code,
`1056` already linked (counts as linked), `1062` no consent, `1063` dates outside the consent, `1112` consent not valid. [DOCS errors/m2; WRAP]

## Encryption (`crypto.ts`)

ECDH on Curve25519 in short Weierstrass form, keys as `04 | X | Y` or in X.509, a new pair and a 32-byte nonce for each page. The two nonces are combined with XOR: the first 20 bytes are the
HKDF-SHA256 salt, the last 12 the IV. The key is 32 bytes, `info` empty, the cipher AES-256-GCM with its 16-byte tag at the end. `checksum` is the MD5 of the plain record. [DOCS m2; WRAP; FID]
Tested against the vectors published with FID and against records encrypted with BouncyCastle 1.78.1.

Aadhaar numbers, mobile numbers and one-time codes: RSA with OAEP, SHA-1 and MGF1, to the key from `/v3/profile/public/certificate`. [DOCS m1]

## Aadhaar consent (`consentText.ts`)

The text is DOCS `site/docs/hiecm/v3/milestones/m1.mdx`, "Terms and Conditions", which must be shown exactly as written; code `abha-enrollment`, version `1.4`. The version, the text's
fingerprint and the time are kept with each session. No Aadhaar number or code is ever stored, logged or sent back.

## Documents (`documents.ts`, `validate.ts`)

`OPConsultRecord`, `PrescriptionRecord`, `DiagnosticReportRecord` (laboratory results, and released scan reports), `DischargeSummaryRecord`, `HealthDocumentRecord` and `WellnessRecord`, each in a `DocumentBundle`. [IG]
`ImmunizationRecord` is not made: this system has no vaccination record to make it from. It can be received.

What was checked, and with what:

- Before anything is sent, `validate.ts` checks the document against the profiles compiled from IG and R4: known fields, how many, types, fixed values, required code lists, slices, where
  references may point. A document that fails is not sent and claims nothing.
- During development the same documents passed `@medplum/core` 5.3.1, which also evaluates the FHIRPath rules, against the published profiles.
- **Not run:** the HL7 FHIR validator (its download was not reachable) and any check against a terminology server. NHA's functional test will do both.
- One published example (`Bundle-OPConsultNote-example-05`) breaks the section order its own profile sets. Ours keep it.

A scan report goes as a `DiagnosticReportRecord` whose section holds its words and the issued PDF (`DocumentReference`), which the profile allows. `DiagnosticReportImaging` also requires a
picture as `Media`; the images here are DICOM files that nothing converts, so that profile is not claimed and images do not travel. [IG]

Two things the profiles demand that hospitals here do not record are said in words, not made up: a laboratory conclusion, and the dosage of a medicine written without one.

## Not confirmed

| Point | What this code does | Where |
|---|---|---|
| Which keys, issuer and caller name the gateway's callbacks carry. DOCS says to ask when a system is taken on | Taken from the environment for each of the two environments. Until all three are set, every callback is refused and no hospital can go live | `config.ts` `createAbdm` |
| How a consent artefact is signed (algorithm, key, exact bytes) | RS256 over the artefact as sent, with the gateway's keys. A consent that does not check out is refused. `ABDM_CONSENT_SIGNATURE=record-only` accepts what the gateway itself delivered and marks it "not checked" | `gateway.ts` `isSignedConsent` |
| Production address of the ABHA service, and of the page a counter's QR code opens | The values other published software uses | `config.ts` `NHA.production` |
| Unit of `expiry` in the on-share answer | `1800`, read as seconds | `config.ts` `SHARE_TOKEN_EXPIRY` |
| Whether pages are counted from 0 or 1 | Sends from 0, as WRAP does; accepts both | `config.ts` `FIRST_PAGE` |
| Whether on-discover wants `X-HIP-ID` (WRAP) or `X-HIU-ID` (DOCS) | Both, with the same id | `hip.ts` `onDiscover` |
| What `frequency` in a consent limits | Not enforced; the dates, the kinds of record and the end of the consent are | `hip.ts` `onHiRequest` |

## Keeping and erasing

| What | How long | Then |
|---|---|---|
| Aadhaar numbers, one-time codes | Not kept | |
| ABHA session (profile, access token), sealed | 25 minutes, or until the desk closes it | Emptied |
| Profile shared at the counter, sealed | Until handled, a day at most | Emptied |
| Records from other hospitals, sealed | Until the consent ends or is withdrawn | Emptied at once on word from ABDM, within a minute of the date otherwise; the row stays to show what was held |
| Keys and addresses of a transfer | 20 minutes at most | Emptied when it ends |
| Consent artefacts and their signatures, and what was sent to whom | Kept, as proof of why data moved | |

The system log and ABDM's error texts are stored without names, numbers or addresses. Every opening of an outside record is in the audit trail.
